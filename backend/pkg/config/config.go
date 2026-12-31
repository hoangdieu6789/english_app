package config

import (
	"fmt"
	"log"
	"os"
	"strconv"
	"strings"
	"time"

	"github.com/joho/godotenv"
)

type Config struct {
	Port            string
	DatabaseURL     string
	JWTAccessSecret string
	AccessTokenTTL  time.Duration
	RefreshTokenTTL time.Duration
	FrontendOrigin  string
	CookieDomain    string
	// CookieSecure: the auth cookies get the Secure flag (sent over HTTPS only). On unless
	// COOKIE_SECURE=false; plain-http setups (local dev, Compose, the k3s cluster on the Mac)
	// set it to false explicitly.
	CookieSecure      bool
	AzureSpeechKey    string
	AzureSpeechRegion string
	// Concurrent Azure calls; the Free (F0) tier allows only 1, so 1 is the default.
	AzureSpeechConcurrency int
	AudioStorageDir        string
	AudioPublicURLPrefix   string
	// Attempt recordings (<uuid>.wav) older than this are deleted once a day; 0 = keep
	// forever. TTS clips and lesson audio are never deleted by it.
	AudioRetentionDays int
	OpenRouterAPIKey   string
	OpenRouterModel    string
	// Comma-separated OpenRouter fallback models, tried in order when the first is busy.
	OpenRouterFallbackModels string
	// false (default): refuse any OpenRouter model without the ":free" suffix.
	AllowPaidModels bool
	// Speaking rubric (internal/rubric)
	GraderModel string // LLM for the transcript criteria; empty = OpenRouterModel

	// LLM providers tried in order: claude (Claude Code through the host LLM bridge, using
	// your own subscription), gemini (Gemini API, key from Google AI Studio), openrouter
	// (free models). Default: openrouter only.
	LLMProviders   string
	LLMBridgeURL   string
	LLMBridgeToken string
	ClaudeModel    string // Claude Code model alias (sonnet, haiku, opus); empty = CLI default
	GeminiAPIKey   string
	GeminiModel    string // comma-separated Gemini API models, tried in order
	// Gemini generation limits (optimize H2): the most tokens one answer may use, thinking
	// included (0 = model default), and the thinking level (low by default; "default" = the
	// model's own level). The largest answer (IELTS grading) is ~1,000-2,000 tokens.
	GeminiMaxOutputTokens int
	GeminiThinkingLevel   string
	// Transcriber for free speech (IELTS parts): whisper (whisper.cpp through the LLM bridge,
	// default when LLM_BRIDGE_TOKEN is set) or azure (Azure's own recognition).
	Transcriber string
	// SMTP for password reset e-mails; empty SMTPHost = the link is written to the API log
	// (local use only).
	SMTPHost     string
	SMTPPort     int
	SMTPUsername string
	SMTPPassword string
	SMTPFrom     string
	PitchPython  string // e.g. "python3"; empty = no pitch analysis (Pronunciation P-04 uses the monotone signal only)
	PitchScript  string // path to internal/rubric/pitch/pitch_direction.py on disk
	// Background job that writes the meaning of every word for the games (LLM chain, one
	// call of 20 words per pause). VOCAB_BACKFILL=off stops it.
	VocabBackfill      bool
	VocabBackfillPause int // seconds between calls

	// Public server safety (DS-009 phase 6). Defaults keep local use as it was.
	// SignupAllowedEmails: who may create an account. Empty = anyone; "none" = nobody;
	// otherwise a comma list of e-mails and "*@domain" patterns.
	SignupAllowedEmails string
	// AIDailyLimitPerUser: AI requests (speech scoring, LLM, AI lessons) one learner may make per
	// day (UTC). 0 = no limit.
	AIDailyLimitPerUser int
	// TTSDailyMissLimit: Azure text-to-speech clips one learner may have made per day (UTC);
	// only cache misses of GET /api/tts count, cached clips are free. Separate from the AI
	// limit: listening and chunk practice play many clips. 0 = no limit.
	TTSDailyMissLimit int
	// AuthRateLimitPerMinute: login / sign-up / password-reset requests per client IP per minute.
	// 0 = no limit.
	AuthRateLimitPerMinute int

	// SUB-001 P2 manual payments: the bank account of the VietQR transfer page. Any of the
	// three empty = the payment feature is off (the upgrade page says "not available yet").
	BankBIN, BankAccountNo, BankAccountName string
	BankName                                string // shown on /upgrade, e.g. "Vietcombank" (optional)
	// Provider prices of the AI cost estimate, in VND (COST_*; business review defaults).
	CostSpeechPerSecond, CostTTSPerChar, CostLLMFeedback, CostLLMGrading, CostLLMLesson float64

	// SUB-001 P3 payOS (polling-first; webhook POST /api/billing/payos/webhook when the server
	// is public). All three keys set = payOS on; all empty = off (manual VietQR from BANK_*
	// stays); some set = off with a log line. PAYOS_BASE_URL overrides the API host (tests).
	PayOSClientID, PayOSAPIKey, PayOSChecksumKey string
	PayOSBaseURL                                 string
	// PayOSPollSeconds: the shortest time between two payOS status calls for one order.
	PayOSPollSeconds int
	// PayOSFake: an in-memory payOS for local development (marks links paid after 20 s);
	// refused unless FRONTEND_ORIGIN is http://localhost or http://127.0.0.1.
	PayOSFake bool
}

// MinAccessSecretBytes is the shortest JWT_ACCESS_SECRET the API accepts (HS256 key).
const MinAccessSecretBytes = 32

// DefaultDatabaseURL is used when DATABASE_URL is not set: a local Postgres without a
// password in the URL (peer/trust auth or PGPASSWORD). Set DATABASE_URL for anything else.
const DefaultDatabaseURL = "postgres://postgres@localhost:5432/english_app?sslmode=disable"

// Load reads the settings from the environment (and a .env file when there is one). It stops
// the process with a clear message when a required setting is missing or unsafe.
func Load() *Config {
	_ = godotenv.Load()
	cfg, err := FromEnv(os.Getenv)
	if err != nil {
		log.Fatalf("config: %v", err)
	}
	return cfg
}

// FromEnv builds the Config from getenv (os.Getenv in Load; a map in tests). An empty value
// counts as unset. JWT_REFRESH_PEPPER is no longer read (refresh tokens are stored as plain
// SHA-256 hashes of 256-bit random values); it may still be set and is ignored.
func FromEnv(getenv func(string) string) (*Config, error) {
	getEnv := func(key, fallback string) string {
		if v := getenv(key); v != "" {
			return v
		}
		return fallback
	}
	getEnvInt := func(key string, fallback int) int { return parseInt(key, getenv(key), fallback) }

	secret := getenv("JWT_ACCESS_SECRET")
	if secret == "" {
		return nil, fmt.Errorf("missing required env var JWT_ACCESS_SECRET (at least %d bytes, e.g. `openssl rand -hex 32`)", MinAccessSecretBytes)
	}
	if len(secret) < MinAccessSecretBytes {
		return nil, fmt.Errorf("JWT_ACCESS_SECRET is %d bytes; it must be at least %d bytes (e.g. `openssl rand -hex 32`)", len(secret), MinAccessSecretBytes)
	}
	cookieSecure, err := parseCookieSecure(getenv("COOKIE_SECURE"))
	if err != nil {
		return nil, err
	}

	return &Config{
		Port:            getEnv("PORT", "8080"),
		DatabaseURL:     getEnv("DATABASE_URL", DefaultDatabaseURL),
		JWTAccessSecret: secret,
		AccessTokenTTL:  15 * time.Minute,
		RefreshTokenTTL: 30 * 24 * time.Hour,
		FrontendOrigin:  getEnv("FRONTEND_ORIGIN", "http://localhost:3000"),
		CookieDomain:    getEnv("COOKIE_DOMAIN", ""),
		CookieSecure:    cookieSecure,

		AzureSpeechKey:         getEnv("AZURE_SPEECH_KEY", ""),
		AzureSpeechRegion:      getEnv("AZURE_SPEECH_REGION", ""),
		AzureSpeechConcurrency: getEnvInt("AZURE_SPEECH_CONCURRENCY", 1),
		AudioStorageDir:        getEnv("AUDIO_STORAGE_DIR", "./data/audio"),
		AudioPublicURLPrefix:   getEnv("AUDIO_PUBLIC_URL_PREFIX", "/uploads"),
		// Off unless set: deleting recordings cannot be undone, so the owner turns it on.
		AudioRetentionDays: getEnvInt("AUDIO_RETENTION_DAYS", 0),

		OpenRouterAPIKey: getEnv("OPENROUTER_API_KEY", ""),
		// Free defaults; see service.DefaultOpenRouterModel for why these models.
		OpenRouterModel:          getEnv("OPENROUTER_MODEL", "nvidia/nemotron-3.5-super-vl:free"),
		OpenRouterFallbackModels: getEnv("OPENROUTER_FALLBACK_MODELS", "google/gemma-4-31b-it:free"),
		AllowPaidModels:          getEnv("ALLOW_PAID_MODELS", "false") == "true",

		GraderModel: getEnv("GRADER_MODEL", ""),

		LLMProviders:          getEnv("LLM_PROVIDERS", "openrouter"),
		LLMBridgeURL:          getEnv("LLM_BRIDGE_URL", "http://host.docker.internal:8765"),
		LLMBridgeToken:        getEnv("LLM_BRIDGE_TOKEN", ""),
		Transcriber:           getEnv("TRANSCRIBER", "whisper"),
		SMTPHost:              getEnv("SMTP_HOST", ""),
		SMTPPort:              getEnvInt("SMTP_PORT", 587),
		SMTPUsername:          getEnv("SMTP_USERNAME", ""),
		SMTPPassword:          getEnv("SMTP_PASSWORD", ""),
		SMTPFrom:              getEnv("SMTP_FROM", ""),
		ClaudeModel:           getEnv("CLAUDE_MODEL", "sonnet"),
		GeminiAPIKey:          getEnv("GEMINI_API_KEY", ""),
		GeminiModel:           getEnv("GEMINI_MODEL", "gemini-flash-latest,gemini-3-flash-preview"),
		GeminiMaxOutputTokens: getEnvInt("GEMINI_MAX_OUTPUT_TOKENS", 8192),
		GeminiThinkingLevel:   getEnv("GEMINI_THINKING_LEVEL", "low"),
		PitchPython:           getEnv("PITCH_PYTHON", ""),
		PitchScript:           getEnv("PITCH_SCRIPT", "internal/rubric/pitch/pitch_direction.py"),
		VocabBackfill:         getEnv("VOCAB_BACKFILL", "on") != "off",
		VocabBackfillPause:    getEnvInt("VOCAB_BACKFILL_PAUSE_SECONDS", 20),

		SignupAllowedEmails:    getEnv("SIGNUP_ALLOWED_EMAILS", ""),
		AIDailyLimitPerUser:    getEnvInt("AI_DAILY_LIMIT_PER_USER", 0),
		TTSDailyMissLimit:      getEnvInt("TTS_DAILY_MISS_LIMIT", 300),
		AuthRateLimitPerMinute: getEnvInt("AUTH_RATE_LIMIT_PER_MINUTE", 20),

		BankBIN:             strings.TrimSpace(getEnv("BANK_BIN", "")),
		BankAccountNo:       strings.TrimSpace(getEnv("BANK_ACCOUNT_NO", "")),
		BankAccountName:     strings.TrimSpace(getEnv("BANK_ACCOUNT_NAME", "")),
		BankName:            strings.TrimSpace(getEnv("BANK_NAME", "")),
		CostSpeechPerSecond: parseFloat("COST_SPEECH_VND_PER_SECOND", getenv("COST_SPEECH_VND_PER_SECOND"), 11.6),
		CostTTSPerChar:      parseFloat("COST_TTS_VND_PER_CHAR", getenv("COST_TTS_VND_PER_CHAR"), 0.39),
		CostLLMFeedback:     parseFloat("COST_LLM_FEEDBACK_VND", getenv("COST_LLM_FEEDBACK_VND"), 300),
		CostLLMGrading:      parseFloat("COST_LLM_GRADING_VND", getenv("COST_LLM_GRADING_VND"), 550),
		CostLLMLesson:       parseFloat("COST_LLM_LESSON_VND", getenv("COST_LLM_LESSON_VND"), 1500),

		PayOSClientID:    strings.TrimSpace(getEnv("PAYOS_CLIENT_ID", "")),
		PayOSAPIKey:      strings.TrimSpace(getEnv("PAYOS_API_KEY", "")),
		PayOSChecksumKey: strings.TrimSpace(getEnv("PAYOS_CHECKSUM_KEY", "")),
		PayOSBaseURL:     strings.TrimSpace(getEnv("PAYOS_BASE_URL", "")),
		PayOSPollSeconds: getEnvInt("PAYOS_POLL_SECONDS", 5),
		PayOSFake:        getEnv("PAYOS_FAKE", "") == "1",
	}, nil
}

func parseFloat(key, v string, fallback float64) float64 {
	if v == "" {
		return fallback
	}
	f, err := strconv.ParseFloat(strings.TrimSpace(v), 64)
	if err != nil || f < 0 {
		log.Printf("config: %s=%q is not a positive number; using %g", key, v, fallback)
		return fallback
	}
	return f
}

// parseCookieSecure: unset = true (safe default); "true"/"false" (also 1/0, case-insensitive)
// as written; anything else stops the start, so a typo cannot silently drop the Secure flag.
func parseCookieSecure(v string) (bool, error) {
	if v == "" {
		return true, nil
	}
	b, err := strconv.ParseBool(strings.TrimSpace(v))
	if err != nil {
		return false, fmt.Errorf("COOKIE_SECURE=%q: use true or false (unset = true)", v)
	}
	return b, nil
}

// CookieSecureWarning returns a startup warning when the cookie setting looks wrong for
// FRONTEND_ORIGIN (Secure off with an https origin), or "".
func (c *Config) CookieSecureWarning() string {
	if !c.CookieSecure && strings.HasPrefix(strings.ToLower(c.FrontendOrigin), "https://") {
		return "COOKIE_SECURE=false but FRONTEND_ORIGIN is https: auth cookies are also sent over plain http"
	}
	return ""
}

func parseInt(key, v string, fallback int) int {
	if v == "" {
		return fallback
	}
	n, err := strconv.Atoi(v)
	if err != nil {
		log.Printf("config: %s=%q is not a whole number; using %d", key, v, fallback)
		return fallback
	}
	return n
}
