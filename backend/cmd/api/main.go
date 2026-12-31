package main

import (
	"context"
	"errors"
	"log"
	"net/http"
	"os"
	"os/signal"
	"runtime/debug"
	"syscall"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/labstack/echo/v4"
	echomw "github.com/labstack/echo/v4/middleware"

	"englishapp/backend/internal/handler"
	"englishapp/backend/internal/middleware"
	"englishapp/backend/internal/repository"
	"englishapp/backend/internal/rubric"
	"englishapp/backend/internal/safego"
	"englishapp/backend/internal/service"
	"englishapp/backend/internal/storage"
	"englishapp/backend/pkg/config"
)

func main() {
	// One-off commands (api set-owner <email>) run and exit without starting the server.
	if handled, err := runCommand(os.Args[1:], os.Stdout); handled {
		if err != nil {
			log.Fatalf("%v", err)
		}
		return
	}
	// The k8s pod memory limit is 512Mi. A soft Go memory limit below it makes the GC work
	// harder before the kernel kills the pod. The GOMEMLIMIT env, when set, wins.
	if os.Getenv("GOMEMLIMIT") == "" {
		debug.SetMemoryLimit(defaultMemoryLimit)
	}
	cfg := config.Load()
	if cfg.CookieSecure {
		log.Printf("auth cookies: Secure on (sent over HTTPS only)")
	} else {
		log.Printf("auth cookies: Secure off (COOKIE_SECURE=false; plain http only, e.g. local dev)")
	}
	if w := cfg.CookieSecureWarning(); w != "" {
		log.Printf("WARNING: %s", w)
	}

	poolCfg, err := pgxpool.ParseConfig(cfg.DatabaseURL)
	if err != nil {
		log.Fatalf("parse DATABASE_URL: %v", err)
	}
	setPoolDefaults(poolCfg, cfg.DatabaseURL)
	pool, err := pgxpool.NewWithConfig(context.Background(), poolCfg)
	if err != nil {
		log.Fatalf("connect db: %v", err)
	}
	// The pool is closed at the end of the shutdown (see below).

	userRepo := repository.NewUserRepository(pool)
	refreshTokenRepo := repository.NewRefreshTokenRepository(pool)
	authService := service.NewAuthService(userRepo, refreshTokenRepo, cfg)
	authService.UseTransactions(repository.NewAuthTxRunner(pool))
	var mailer service.Mailer = service.LogMailer{}
	if cfg.SMTPHost != "" {
		from := cfg.SMTPFrom
		if from == "" {
			from = cfg.SMTPUsername
		}
		mailer = service.NewSMTPMailer(cfg.SMTPHost, cfg.SMTPPort, cfg.SMTPUsername, cfg.SMTPPassword, from)
		log.Printf("mail: SMTP %s:%d", cfg.SMTPHost, cfg.SMTPPort)
	} else {
		log.Printf("mail: SMTP_HOST not set; password reset links are written to this log")
	}
	authService.EnablePasswordReset(repository.NewPasswordResetRepository(pool), mailer)
	// SUB-001 P1: roles, invites and the admin console.
	adminRepo := repository.NewAdminRepository(pool)
	adminTx := repository.NewAdminTxRunner(pool)
	authService.EnableInvites(adminRepo, adminTx)
	adminHandler := handler.NewAdminHandler(service.NewAdminService(adminRepo, adminTx, cfg))
	authHandler := handler.NewAuthHandler(authService, cfg)
	jwtAuth := middleware.NewJWTAuth(cfg)
	jwtAuth.SetAccessLookup(repository.NewAccessRepository(pool))
	// SUB-001 P2: plans, limits and usage counters in Postgres (replace the in-memory AI quota
	// and TTS limit: CODE-29). AI_DAILY_LIMIT_PER_USER / TTS_DAILY_MISS_LIMIT stay as
	// emergency caps on every per-day plan limit (0 = none).
	billingDB := repository.NewBilling(pool)
	entitlements := service.NewEntitlementService(billingDB, cfg.AIDailyLimitPerUser, cfg.TTSDailyMissLimit)
	billingService := service.NewBillingService(billingDB, entitlements, bankConfig(cfg), costConfig(cfg))
	jwtAuth.SetMetering(entitlements)
	authHandler.SetSignupHook(func(ctx context.Context, id uuid.UUID) {
		if err := entitlements.StartTrial(ctx, id); err != nil {
			log.Printf("reverse trial: %v", err)
		}
	})
	if cfg.AIDailyLimitPerUser > 0 {
		log.Printf("ai quota: kill switch of %d AI calls per learner per day (all metrics together) on top of the plans", cfg.AIDailyLimitPerUser)
	}
	if bank := bankConfig(cfg); bank.Enabled() {
		log.Printf("payments: manual VietQR transfer on (bank %s)", cfg.BankBIN)
	} else {
		log.Printf("payments: manual VietQR off (%v)", bank.Validate())
	}
	// SUB-001 P3: payOS, polling-first (outbound calls only); the webhook works once the API
	// is public. Off = manual VietQR (or "not available yet" when BANK_* is empty too).
	provider, perr := paymentProvider(cfg)
	switch {
	case perr != nil:
		log.Printf("payments: payOS off: %v", perr)
	case provider == nil:
		log.Printf("payments: payOS off (PAYOS_CLIENT_ID / PAYOS_API_KEY / PAYOS_CHECKSUM_KEY not set)")
	default:
		billingService.UsePayments(provider, paymentOptions(cfg))
		if _, fake := provider.(*service.FakeProvider); fake {
			log.Printf("payments: WARNING payOS FAKE provider (PAYOS_FAKE=1): links are marked paid after 20 s; local development only")
		} else {
			log.Printf("payments: payOS on (polling-first; webhook POST /api/billing/payos/webhook)")
		}
	}
	if cfg.SignupAllowedEmails != "" {
		log.Printf("sign-up: limited by SIGNUP_ALLOWED_EMAILS")
	}

	audioStorage, err := storage.NewLocalDiskStorage(cfg.AudioStorageDir, cfg.AudioPublicURLPrefix)
	if err != nil {
		log.Fatalf("init audio storage: %v", err)
	}
	// Background jobs stop when bgCtx is cancelled (shutdown).
	bgCtx, stopBackground := context.WithCancel(context.Background())
	defer stopBackground()
	billingService.UseBackground(bgCtx) // background payOS cancels stop at shutdown (CODE-36)
	// Expired/revoked refresh tokens (7 days after) and used/expired reset links (1 day after)
	// are deleted every hour.
	tokenCleanup := service.NewTokenCleanup(repository.NewTokenCleanupRepository(pool))
	safego.Go(nil, "token clean-up", func() { tokenCleanup.Run(bgCtx, service.TokenCleanupEvery) })
	// Attempt recordings older than AUDIO_RETENTION_DAYS are deleted once a day (0 = keep).
	if cfg.AudioRetentionDays > 0 {
		retention := time.Duration(cfg.AudioRetentionDays) * 24 * time.Hour
		safego.Go(nil, "audio retention", func() { audioStorage.RunAudioRetention(bgCtx, retention) })
		log.Printf("audio retention: attempt recordings kept %d days", cfg.AudioRetentionDays)
	}
	pronunciationScorer := service.NewAzurePronunciationScorer(cfg.AzureSpeechKey, cfg.AzureSpeechRegion, cfg.AzureSpeechConcurrency)
	rubricCfg, err := rubric.Load()
	if err != nil {
		log.Fatalf("load speaking rubric: %v", err)
	}
	// Every LLM user (grader, sentence and question generators) gets the same provider chain,
	// tried in order (LLM_PROVIDERS): Claude Code through the host LLM bridge (your own
	// subscription), the Gemini API (free tier key), free OpenRouter models. A failing
	// provider falls back to the next.
	fallbacks := service.ParseModelList(cfg.OpenRouterFallbackModels)
	newLLM := func(openRouterModel string, temperature float64, timeout time.Duration) *service.ChainCompleter {
		chain := service.NewChainCompleter()
		for _, p := range service.ParseModelList(cfg.LLMProviders) {
			switch p {
			case "claude":
				if cfg.LLMBridgeToken == "" {
					log.Fatalf("LLM_PROVIDERS has claude but LLM_BRIDGE_TOKEN is empty (see tools/llm-bridge)")
				}
				chain.Add(p, service.NewBridgeCompleter(cfg.LLMBridgeURL, cfg.LLMBridgeToken, p, cfg.ClaudeModel, timeout))
			case "gemini":
				if cfg.GeminiAPIKey == "" {
					log.Printf("llm providers: skipping gemini, GEMINI_API_KEY is empty")
					continue
				}
				gem := service.NewGeminiCompleter(cfg.GeminiAPIKey, cfg.GeminiModel, temperature, timeout)
				gem.SetGeneration(cfg.GeminiMaxOutputTokens, cfg.GeminiThinkingLevel)
				chain.Add(p, gem)
			case "openrouter":
				if cfg.OpenRouterAPIKey == "" {
					continue
				}
				c, err := service.NewOpenRouterCompleter(cfg.OpenRouterAPIKey, append([]string{openRouterModel}, fallbacks...), temperature, cfg.AllowPaidModels, timeout)
				if err != nil {
					log.Fatalf("openrouter: %v", err)
				}
				chain.Add(p, c)
			default:
				log.Fatalf("unknown LLM provider %q in LLM_PROVIDERS (use claude, gemini, openrouter)", p)
			}
		}
		return chain
	}
	var graderLLM service.LLMCompleter
	graderModel := cfg.GraderModel
	if graderModel == "" {
		graderModel = cfg.OpenRouterModel
	}
	// temperature 0: grading should be as repeatable as possible. Free models answered the
	// rubric prompt in 13–50 s in testing, so allow up to 120 s.
	if chain := newLLM(graderModel, 0, 120*time.Second); chain.Len() > 0 {
		graderLLM = chain
		log.Printf("llm providers: %v", chain.Names())
	} else {
		log.Printf("llm providers: none; IELTS transcript criteria will not be assessed")
	}
	var pitchAnalyzer service.PitchAnalyzer
	if cfg.PitchPython != "" {
		pitchAnalyzer = service.NewScriptPitchAnalyzer(cfg.PitchPython, cfg.PitchScript, rubricCfg.Pronunciation)
	}
	speakingGrader := service.NewSpeakingGrader(rubricCfg, graderLLM, pitchAnalyzer)
	pronunciationRepo := repository.NewPronunciationRepository(pool)
	pronunciationService := service.NewPronunciationService(pronunciationScorer, speakingGrader, audioStorage, pronunciationRepo)
	switch {
	case cfg.Transcriber == "whisper" && cfg.LLMBridgeToken != "":
		pronunciationService.SetTranscriber(service.NewBridgeTranscriber(cfg.LLMBridgeURL, cfg.LLMBridgeToken))
		log.Printf("transcriber: whisper through the LLM bridge (falls back to Azure recognition)")
	case cfg.Transcriber == "whisper":
		log.Printf("transcriber: azure (TRANSCRIBER=whisper needs LLM_BRIDGE_TOKEN, see tools/llm-bridge)")
	default:
		log.Printf("transcriber: azure")
	}
	// IELTS question sets: seed bank on start, new sets written by the free LLM when a
	// learner is close to the end of the bank.
	questionSetRepo := repository.NewQuestionSetRepository(pool)
	var questionGen service.QuestionSetGenerator
	if graderLLM != nil {
		questionGen = service.NewLLMQuestionSetGenerator(newLLM(cfg.OpenRouterModel, 0.9, 90*time.Second))
	}
	ieltsQuestionService := service.NewIeltsQuestionService(questionSetRepo, questionGen)
	seedCtx, cancelSeed := context.WithTimeout(context.Background(), 30*time.Second)
	if added, err := ieltsQuestionService.Seed(seedCtx); err != nil {
		log.Fatalf("seed ielts questions: %v", err)
	} else if added > 0 {
		log.Printf("ielts questions: seeded %d sets", added)
	}
	cancelSeed()
	ieltsHandler := handler.NewIeltsHandler(ieltsQuestionService, service.NewExaminerService(graderLLM))
	progressHandler := handler.NewProgressHandler(
		service.NewProgressService(repository.NewProgressRepository(pool)),
		service.NewWeekCompareService(repository.NewWeekCompareRepository(pool)),
	)
	pronunciationHandler := handler.NewPronunciationHandler(pronunciationService, ieltsQuestionService)
	// Finish the background LLM step of attempts left pending by a restart.
	// CLS-002: class assignments and seats. Homework answers are checked and billed (class
	// pool first) in the meter; finished background grading copies the bands into results.
	homeworkService := service.NewHomeworkService(billingDB, entitlements, cfg)
	jwtAuth.SetHomework(homeworkService)
	pronunciationService.SetGradedHook(homeworkService.AttemptGraded)
	if n, err := pronunciationService.ResumePending(context.Background()); err != nil {
		log.Printf("speaking rubric: resume pending grading: %v", err)
	} else if n > 0 {
		log.Printf("speaking rubric: resumed grading of %d attempts", n)
	}

	sentenceGenerator := service.NewLLMSentenceGenerator(newLLM(cfg.OpenRouterModel, 0.9, 90*time.Second))
	practiceSentenceRepo := repository.NewPracticeSentenceRepository(pool)
	// Generated sentences have at least as many words as the Pronunciation criterion needs.
	practiceSentenceService := service.NewPracticeSentenceService(sentenceGenerator, practiceSentenceRepo, rubricCfg.Pronunciation.Thresholds.MinWords)
	// Each LLM batch counts under the per-user daily AI kill switch (ai_total), not a plan metric.
	practiceSentenceService.UseAIBudget(entitlements)
	practiceHandler := handler.NewPracticeHandler(practiceSentenceService)

	// Spaced-repetition review of the words said wrongly in attempts.
	reviewService := service.NewReviewService(repository.NewReviewRepository(pool), pronunciationScorer)
	reviewService.UseTransactions(repository.NewReviewTxRunner(pool))
	pronunciationService.SetReviews(reviewService)
	if n, err := reviewService.CleanupMisrecognised(context.Background()); err != nil {
		log.Printf("review: clean-up: %v", err)
	} else if n > 0 {
		log.Printf("review: removed %d misrecognised words", n)
	}
	// New words by band (NGSL/NAWL); the LLM writes each word's meaning and example once.
	var vocabEnricher service.VocabEnricher
	if graderLLM != nil {
		vocabEnricher = service.NewLLMVocabEnricher(newLLM(cfg.OpenRouterModel, 0.3, 120*time.Second))
	}
	vocabService := service.NewVocabService(repository.NewVocabRepository(pool), userRepo, vocabEnricher)
	vocabService.UseTransactions(repository.NewVocabTxRunner(pool))
	seedVocabCtx, cancelSeedVocab := context.WithTimeout(context.Background(), 30*time.Second)
	if err := vocabService.Seed(seedVocabCtx); err != nil {
		log.Fatalf("seed vocab words: %v", err)
	}
	cancelSeedVocab()
	reviewHandler := handler.NewReviewHandler(reviewService, vocabService)
	// Vocabulary games on the learner's own words; the meaning of every word is written in the
	// background (VOCAB_BACKFILL=off stops it) so any deck is ready.
	gameService := service.NewGameService(repository.NewGameRepository(pool), vocabService)
	gameHandler := handler.NewGameHandler(gameService)
	if cfg.VocabBackfill && vocabEnricher != nil {
		pause := time.Duration(cfg.VocabBackfillPause) * time.Second
		safego.Go(nil, "games backfill", func() { gameService.Backfill(bgCtx, pause) })
	}
	// Listening lessons, dictation and the word notebook (LISTEN-001). AI lessons need the LLM
	// and Azure text to speech (the same key as pronunciation scoring).
	var tts service.TTS
	var ttsCache *service.TTSCache
	if cfg.AzureSpeechKey != "" && cfg.AzureSpeechRegion != "" {
		azureTTS := service.NewAzureTTS(cfg.AzureSpeechKey, cfg.AzureSpeechRegion, 2)
		tts, ttsCache = azureTTS, service.NewTTSCache(azureTTS, cfg.AudioStorageDir)
	}
	var lessonLLM, notebookLLM service.LLMCompleter
	if graderLLM != nil {
		lessonLLM = newLLM(cfg.OpenRouterModel, 0.8, 180*time.Second)
		notebookLLM = newLLM(cfg.OpenRouterModel, 0.2, 90*time.Second)
	}
	lessonService := service.NewLessonService(repository.NewListeningRepository(pool), lessonLLM, tts, cfg.AudioStorageDir)
	if n, err := lessonService.ResumePending(context.Background()); err != nil {
		log.Printf("lessons: resume pending: %v", err)
	} else if n > 0 {
		log.Printf("lessons: resumed %d pending AI lessons", n)
	}
	notebookService := service.NewNotebookService(repository.NewNotebookRepository(pool), notebookLLM, pronunciationScorer)
	listeningHandler := handler.NewListeningHandler(lessonService, notebookService, ttsCache, cfg.AudioPublicURLPrefix)
	listeningHandler.LimitTTSMisses(entitlements) // tts_clips per plan (cache misses only)
	pronunciationHandler.UseEntitlements(entitlements)
	pronunciationHandler.UseHomework(homeworkService)
	ieltsHandler.UseMockSessions(entitlements)
	// Usage counters older than 90 days and usage events older than 180 days: once a day.
	safego.Go(nil, "usage clean-up", func() { entitlements.RunCleanup(bgCtx, time.Hour) })
	// Homework results of closed assignments past 180 days, old class pool counters: daily.
	safego.Go(nil, "homework clean-up", func() {
		t := time.NewTicker(24 * time.Hour)
		defer t.Stop()
		for {
			homeworkService.Cleanup(bgCtx)
			select {
			case <-bgCtx.Done():
				return
			case <-t.C:
			}
		}
	})
	// payOS: reconcile pending orders every 10 minutes (lost webhooks, closed tabs); bad
	// webhook calls are deleted after 30 days.
	if billingService.Provider() != nil {
		safego.Go(nil, "payos reconcile", func() { billingService.RunReconcile(bgCtx, service.ReconcileEvery) })
		safego.Go(nil, "payos webhook clean-up", func() {
			t := time.NewTicker(24 * time.Hour)
			defer t.Stop()
			for {
				billingService.CleanupWebhookEvents(bgCtx)
				select {
				case <-bgCtx.Done():
					return
				case <-t.C:
				}
			}
		})
	}
	// Renewal reminder e-mails (T-7, T-3, T-1, last day, last day of grace), hourly; log only
	// without SMTP.
	reminders := service.NewReminderService(billingDB, mailer, cfg.SMTPHost != "", cfg.FrontendOrigin)
	// Unsubscribe links are signed with a key derived from the JWT secret; the footer names
	// the sender (SMTP_FROM, else "SpeakUp").
	reminders.UseOptOut([]byte(cfg.JWTAccessSecret), cfg.SMTPFrom)
	safego.Go(nil, "renewal reminders", func() { reminders.Run(bgCtx, service.ReminderEvery) })
	// Model answers and improved answers at the learner's target band.
	coachHandler := handler.NewCoachHandler(service.NewCoachService(graderLLM, repository.NewCoachRepository(pool), pronunciationRepo, vocabService))

	e := echo.New()
	// The client IP for rate limits: the direct peer, or X-Forwarded-For when the peer is a
	// private proxy (Traefik, the Tailscale proxy, Compose). A public client cannot fake it.
	e.IPExtractor = echo.ExtractIPFromXFFHeader()
	// Every 5xx is logged with its cause and the request id; the JSON body is unchanged.
	e.HTTPErrorHandler = middleware.ErrorHandler(e, nil)
	e.Use(echomw.RequestID())
	// Access log with tokens redacted from the URI (middleware.Redact).
	e.Use(middleware.AccessLog(nil))
	e.Use(echomw.Recover())
	e.Use(requestBodyLimit())
	e.Use(echomw.CORSWithConfig(echomw.CORSConfig{
		AllowOrigins:     []string{cfg.FrontendOrigin},
		AllowMethods:     []string{http.MethodGet, http.MethodPost, http.MethodPut, http.MethodPatch, http.MethodDelete},
		AllowCredentials: true,
	}))
	e.Use(gzipResponses(cfg.AudioPublicURLPrefix))
	// Every route (handler/routes.go). Stored audio (attempt recordings, lesson audio, TTS
	// clips): signed-in learners only, each file only to who may see it
	// (handler/uploads_handler.go); private browser cache.
	handler.RegisterRoutes(e, jwtAuth, middleware.NewAuthRateLimit(cfg.AuthRateLimitPerMinute), handler.Handlers{
		Health:        handler.NewHealthHandler(pool),
		Uploads:       handler.NewUploadsHandler(cfg.AudioStorageDir, cfg.AudioPublicURLPrefix, repository.NewAudioAccessRepository(pool)),
		Auth:          authHandler,
		Pronunciation: pronunciationHandler,
		Practice:      practiceHandler,
		Ielts:         ieltsHandler,
		Progress:      progressHandler,
		Review:        reviewHandler,
		Settings: handler.NewSettingsHandler(
			service.NewDailyGoalService(repository.NewDailyGoalRepository(pool)),
			service.NewSampleVoiceService(repository.NewSampleVoiceRepository(pool)),
			vocabService),
		Coach:        coachHandler,
		Games:        gameHandler,
		Listening:    listeningHandler,
		ClientErrors: handler.NewClientErrorHandler(nil),
		Admin:        adminHandler,
		Billing:      handler.NewBillingHandler(entitlements, billingService).WithReminders(reminders),
		// SUB-001 P4: teachers, classes, join codes, summary-only class progress.
		Classes:  handler.NewClassHandler(service.NewClassService(repository.NewClassRepository(pool), repository.NewClassTxRunner(pool), cfg)),
		Homework: handler.NewHomeworkHandler(homeworkService),
	})

	// Liveness: no DB (a DB outage must not restart the pod). Readiness with a DB ping is
	// /readyz (handler.HealthHandler).
	e.GET("/healthz", func(c echo.Context) error {
		return c.JSON(http.StatusOK, map[string]string{"status": "ok"})
	})

	// No WriteTimeout: some handlers wait for the LLM chain (coach 2 min, vocab meanings up to
	// 120 s per provider); they are bounded by their own contexts. ReadTimeout allows slow
	// uploads (lesson import up to 32 MB).
	e.Server = &http.Server{
		Addr:              ":" + cfg.Port,
		ReadHeaderTimeout: 10 * time.Second,
		ReadTimeout:       120 * time.Second,
		IdleTimeout:       120 * time.Second,
	}
	// Graceful shutdown. Kubernetes sends SIGTERM and kills the pod 30 s later
	// (terminationGracePeriodSeconds), so everything below ends within shutdownBudget.
	sig, stopSignals := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	go func() {
		if err := e.StartServer(e.Server); err != nil && !errors.Is(err, http.ErrServerClosed) {
			log.Fatalf("http server: %v", err)
		}
	}()
	<-sig.Done()
	stopSignals()
	deadline := time.Now().Add(shutdownBudget)
	log.Printf("shutdown: stopping the HTTP server (in-flight requests get %s)", httpShutdownTimeout)
	httpCtx, cancelHTTP := context.WithTimeout(context.Background(), httpShutdownTimeout)
	if err := e.Shutdown(httpCtx); err != nil {
		log.Printf("shutdown: http: %v", err)
	}
	cancelHTTP()
	stopBackground()
	// Background LLM grading and AI lessons: wait for them until the budget ends. Unfinished
	// ones stay pending in the database and are resumed at the next start (ResumePending).
	waitCtx, cancelWait := context.WithDeadline(context.Background(), deadline)
	defer cancelWait()
	if !waitFor(waitCtx, pronunciationService.Wait, lessonService.Wait, vocabService.Wait,
		ieltsQuestionService.Wait, practiceSentenceService.Wait, billingService.Wait) {
		log.Printf("shutdown: background work still running; pending grading is resumed at the next start, unfinished question/sentence refills are dropped")
		return // a goroutine may still hold a DB connection, and pool.Close would wait for it
	}
	pool.Close()
	log.Printf("shutdown: done")
}
