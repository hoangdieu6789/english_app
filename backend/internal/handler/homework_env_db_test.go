package handler

// CLS-002 test environment: the real router with the real meter, entitlements, class pool,
// pronunciation service (fake Azure scorer + fake LLM grader) and homework service on a real
// Postgres (skipped without TEST_DATABASE_URL; a failure with CI_REQUIRE_DB=1).

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"os"
	"sync/atomic"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/labstack/echo/v4"

	"englishapp/backend/internal/domain"
	"englishapp/backend/internal/middleware"
	"englishapp/backend/internal/repository"
	"englishapp/backend/internal/rubric"
	"englishapp/backend/internal/service"
)

// hwScorer is a fake Azure scorer (the sample segment of the rubric examples); fail = a
// provider failure (refunded); noSpeech = Azure answered but heard no speech (billed, 422);
// calls counts the provider calls.
type hwScorer struct {
	raw      []byte
	fail     *atomic.Bool
	noSpeech *atomic.Bool
	calls    *atomic.Int32
}

func (f hwScorer) Score(context.Context, []byte, string) (*service.ScoreResult, error) {
	if f.calls != nil {
		f.calls.Add(1)
	}
	if f.fail != nil && f.fail.Load() {
		return nil, fmt.Errorf("azure: %w", service.ErrUpstream)
	}
	if f.noSpeech != nil && f.noSpeech.Load() {
		return nil, &service.NoSpeechError{Status: "InitialSilenceTimeout"}
	}
	p := float32(87.8)
	return &service.ScoreResult{
		RecognizedText: "secret transcript of my homework answer", OverallScore: 82, FluencyScore: 80, CompletenessScore: 100,
		ProsodyScore: &p, PronScore: 81,
		WordScores: []domain.WordScore{{Word: "good", AccuracyScore: 88, ErrorType: "none"}, {Word: "morning", AccuracyScore: 76, ErrorType: "none"}},
		Raw:        f.raw,
	}, nil
}

func (f hwScorer) ScoreTranscribed(ctx context.Context, wav []byte, transcript string) (*service.ScoreResult, error) {
	return f.Score(ctx, wav, transcript)
}

// hwLLM is a fake LLM grader: the sample evaluation of the rubric examples; fail = an
// unusable reply (the grading fails, its unit is given back).
type hwLLM struct {
	reply string
	fail  *atomic.Bool
	calls *atomic.Int32
}

func (f hwLLM) Complete(context.Context, string, string) (string, error) {
	f.calls.Add(1)
	if f.fail.Load() {
		return "", fmt.Errorf("llm: %w", service.ErrUpstream)
	}
	return f.reply, nil
}

type hwStorage struct{}

func (hwStorage) Save(context.Context, []byte) (string, error) {
	return "/uploads/secret-homework.wav", nil
}

type homeworkEnv struct {
	*adminEnv
	ent        *service.EntitlementService
	hw         *service.HomeworkService
	pron       *service.PronunciationService
	llmFail    *atomic.Bool
	scoreFail  *atomic.Bool
	noSpeech   *atomic.Bool
	llmCalls   *atomic.Int32
	scoreCalls *atomic.Int32
}

// newHomeworkEnv: dayCap = AI_DAILY_LIMIT_PER_USER (0 = off).
func newHomeworkEnv(t *testing.T, dayCap int) *homeworkEnv {
	t.Helper()
	env := newAdminEnv(t)
	pool := env.pool
	segs, err := os.ReadFile("../rubric/examples/azure/sample-segments.json")
	if err != nil {
		t.Fatal(err)
	}
	var arr []json.RawMessage
	if err := json.Unmarshal(segs, &arr); err != nil || len(arr) == 0 {
		t.Fatalf("segments: %v", err)
	}
	eval, err := os.ReadFile("../rubric/examples/sample-evaluation.json")
	if err != nil {
		t.Fatal(err)
	}
	cfgR, err := rubric.Load()
	if err != nil {
		t.Fatal(err)
	}
	he := &homeworkEnv{adminEnv: env, llmFail: &atomic.Bool{}, scoreFail: &atomic.Bool{}, noSpeech: &atomic.Bool{}, llmCalls: &atomic.Int32{}, scoreCalls: &atomic.Int32{}}
	users := repository.NewUserRepository(pool)
	authSvc := service.NewAuthService(users, repository.NewRefreshTokenRepository(pool), env.cfg)
	authSvc.UseTransactions(repository.NewAuthTxRunner(pool))
	adminRepo, adminTx := repository.NewAdminRepository(pool), repository.NewAdminTxRunner(pool)
	db := repository.NewBilling(pool)
	he.ent = service.NewEntitlementService(db, dayCap, 0)
	he.hw = service.NewHomeworkService(db, he.ent, env.cfg)
	env.tryKey = he.hw.TryKey
	grader := service.NewSpeakingGrader(cfgR, hwLLM{reply: string(eval), fail: he.llmFail, calls: he.llmCalls}, nil)
	he.pron = service.NewPronunciationService(hwScorer{raw: arr[0], fail: he.scoreFail, noSpeech: he.noSpeech, calls: he.scoreCalls}, grader, hwStorage{}, repository.NewPronunciationRepository(pool))
	he.pron.SetGradedHook(he.hw.AttemptGraded)
	jwtAuth := middleware.NewJWTAuth(env.cfg)
	jwtAuth.SetAccessLookup(repository.NewAccessRepository(pool))
	jwtAuth.SetMetering(he.ent)
	jwtAuth.SetHomework(he.hw)
	h := handlersForTable()
	h.Auth = NewAuthHandler(authSvc, env.cfg)
	h.Admin = NewAdminHandler(service.NewAdminService(adminRepo, adminTx, env.cfg))
	h.Billing = NewBillingHandler(he.ent, service.NewBillingService(db, he.ent, service.BankConfig{}, service.DefaultCosts))
	h.Classes = NewClassHandler(service.NewClassService(repository.NewClassRepository(pool), repository.NewClassTxRunner(pool), env.cfg))
	h.Homework = NewHomeworkHandler(he.hw)
	ph := NewPronunciationHandler(he.pron, service.NewIeltsQuestionService(repository.NewQuestionSetRepository(pool), nil))
	ph.UseEntitlements(he.ent)
	ph.UseHomework(he.hw)
	h.Pronunciation = ph
	e := echo.New()
	e.HTTPErrorHandler = middleware.ErrorHandler(e, nil)
	RegisterRoutes(e, jwtAuth, nil, h)
	env.e = e
	t.Cleanup(func() {
		he.pron.Wait()
		bg := context.Background()
		like := "%@" + env.tag
		_, _ = pool.Exec(bg, `DELETE FROM subscriptions WHERE user_id IN (SELECT id FROM users WHERE email LIKE $1)`, like)
		_, _ = pool.Exec(bg, `DELETE FROM app_events WHERE user_id IN (SELECT id FROM users WHERE email LIKE $1)`, like)
		_, _ = pool.Exec(bg, `DELETE FROM usage_events WHERE user_id IN (SELECT id FROM users WHERE email LIKE $1)`, like)
		_, _ = pool.Exec(bg, `DELETE FROM ielts_question_sets WHERE topic LIKE $1`, "%"+env.tag)
	})
	return he
}

// makeTeacher: the owner marks the account a teacher (P4).
func (env *adminEnv) makeTeacher(owner string, id uuid.UUID) {
	env.t.Helper()
	env.expect(env.do(http.MethodPut, "/api/admin/users/"+id.String()+"/role", owner, `{"role":"teacher"}`), 200, "make teacher")
}

// questionSet inserts a shared bank set: kind part1 (n questions) or cue_card (n Part 3
// questions); the topic carries the test tag (clean-up).
func (env *adminEnv) questionSet(kind string, n int) uuid.UUID {
	env.t.Helper()
	qs := make([]string, n)
	for i := range qs {
		qs[i] = fmt.Sprintf("Question %d about your hometown?", i+1)
	}
	q, _ := json.Marshal(qs)
	prompt, points := "", "[]"
	if kind == "cue_card" {
		prompt, points = "Describe a place you visited.", `["where it is","when you went","what you did"]`
	}
	var id uuid.UUID
	if err := env.pool.QueryRow(context.Background(), `INSERT INTO ielts_question_sets (kind, topic, prompt, points, questions, source)
		VALUES ($1, $2, $3, $4::jsonb, $5::jsonb, 'seed') RETURNING id`,
		kind, "Hometown "+uuid.NewString()[:6]+" "+env.tag, prompt, points, string(q)).Scan(&id); err != nil {
		env.t.Fatal(err)
	}
	return id
}

type assignmentResp struct {
	Assignment struct {
		ID        string    `json:"id"`
		Title     string    `json:"title"`
		Note      string    `json:"note"`
		DueAt     time.Time `json:"dueAt"`
		Closed    bool      `json:"closed"`
		ItemCount int       `json:"itemCount"`
		Link      string    `json:"link"`
		Kind      string    `json:"kind"`
	} `json:"assignment"`
	HasAnswers bool `json:"hasAnswers"`
	Items      []struct {
		Position int      `json:"position"`
		TaskType string   `json:"taskType"`
		Prompt   string   `json:"prompt"`
		Points   []string `json:"points"`
	} `json:"items"`
	Members []struct {
		UserID  string `json:"userId"`
		Email   string `json:"email"`
		Status  string `json:"status"`
		Done    int    `json:"done"`
		Tries   int    `json:"tries"`
		Results []struct {
			Position int      `json:"position"`
			Tries    int      `json:"tries"`
			Band     *float64 `json:"band"`
			Score    *float64 `json:"score"`
			Locked   bool     `json:"locked"`
			Late     bool     `json:"late"`
			Criteria struct {
				FC  *float64 `json:"fc"`
				LR  *float64 `json:"lr"`
				GRA *float64 `json:"gra"`
				P   *float64 `json:"p"`
			} `json:"criteria"`
		} `json:"results"`
	} `json:"members"`
}

func (env *adminEnv) newAssignment(teacher, classID, body string) assignmentResp {
	env.t.Helper()
	r := env.do(http.MethodPost, "/api/teacher/classes/"+classID+"/assignments", teacher, body)
	env.expect(r, http.StatusCreated, "create assignment "+body)
	return decode[assignmentResp](env.t, r)
}

func (env *adminEnv) teacherAssignment(teacher, classID, id string) assignmentResp {
	env.t.Helper()
	r := env.do(http.MethodGet, "/api/teacher/classes/"+classID+"/assignments/"+id, teacher, "")
	env.expect(r, http.StatusOK, "teacher assignment")
	return decode[assignmentResp](env.t, r)
}

// answer posts a homework answer (multipart) to /pronunciation/attempts (taskType) or
// /pronunciation/word (taskType "word").
func (env *adminEnv) answer(token, assignmentID string, position int, taskType string) apiResp {
	env.t.Helper()
	var buf bytes.Buffer
	w := multipart.NewWriter(&buf)
	fw, _ := w.CreateFormFile("audio", "a.wav")
	_, _ = fw.Write([]byte("RIFF-homework-audio"))
	path := "/api/pronunciation/attempts"
	if taskType == "word" {
		path = "/api/pronunciation/word"
		_ = w.WriteField("word", "ignored")
	} else {
		_ = w.WriteField("taskType", taskType)
		_ = w.WriteField("taskPrompt", "what the page sent (ignored)")
	}
	if assignmentID != "" {
		_ = w.WriteField("assignmentId", assignmentID)
		_ = w.WriteField("position", fmt.Sprint(position))
	}
	_ = w.Close()
	req := httptest.NewRequest(http.MethodPost, path, &buf)
	req.Header.Set(echo.HeaderContentType, w.FormDataContentType())
	req.Header.Set("Authorization", "Bearer "+token)
	rec := httptest.NewRecorder()
	env.e.ServeHTTP(rec, req)
	return apiResp{code: rec.Code, body: rec.Body.String()}
}

// usedPool is this month's pool use of a class.
func (env *adminEnv) usedPool(classID, metric string) int {
	env.t.Helper()
	var n int
	_ = env.pool.QueryRow(context.Background(), `SELECT coalesce(sum(used), 0) FROM class_pool_usage WHERE class_id = $1 AND metric = $2`, classID, metric).Scan(&n)
	return n
}

// waitGraded waits for the background grading of every answer.
func (he *homeworkEnv) waitGraded() { he.pron.Wait() }
