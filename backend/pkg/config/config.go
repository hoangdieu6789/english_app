package config

import (
	"log"
	"os"
	"strconv"
	"time"

	"github.com/joho/godotenv"
)

type Config struct {
	Port              string
	DatabaseURL       string
	JWTAccessSecret   string
	AccessTokenTTL    time.Duration
	RefreshTokenTTL   time.Duration
	FrontendOrigin    string
	CookieDomain      string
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
}

// Load reads the settings from the environment (and a .env file when there is one).
// JWT_REFRESH_PEPPER is not read: refresh tokens are 256-bit random values stored as plain
// SHA-256 hashes (service.hashToken). An old deployment may still set it; it is ignored.
func Load() *Config {
	_ = godotenv.Load()

	return &Config{
		Port:            getEnv("PORT", "8080"),
		DatabaseURL:     getEnv("DATABASE_URL", "postgres://postgres:postgres@localhost:5432/english_app?sslmode=disable"),
		JWTAccessSecret: mustGetEnv("JWT_ACCESS_SECRET"),
		AccessTokenTTL:  15 * time.Minute,
		RefreshTokenTTL: 30 * 24 * time.Hour,
		FrontendOrigin:  getEnv("FRONTEND_ORIGIN", "http://localhost:3000"),
		CookieDomain:    getEnv("COOKIE_DOMAIN", ""),
		CookieSecure:    getEnv("COOKIE_SECURE", "false") == "true",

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

		LLMProviders:       getEnv("LLM_PROVIDERS", "openrouter"),
		LLMBridgeURL:       getEnv("LLM_BRIDGE_URL", "http://host.docker.internal:8765"),
		LLMBridgeToken:     getEnv("LLM_BRIDGE_TOKEN", ""),
		Transcriber:        getEnv("TRANSCRIBER", "whisper"),
		SMTPHost:           getEnv("SMTP_HOST", ""),
		SMTPPort:           getEnvInt("SMTP_PORT", 587),
		SMTPUsername:       getEnv("SMTP_USERNAME", ""),
		SMTPPassword:       getEnv("SMTP_PASSWORD", ""),
		SMTPFrom:           getEnv("SMTP_FROM", ""),
		ClaudeModel:        getEnv("CLAUDE_MODEL", "sonnet"),
		GeminiAPIKey:       getEnv("GEMINI_API_KEY", ""),
		GeminiModel:        getEnv("GEMINI_MODEL", "gemini-flash-latest,gemini-3-flash-preview"),
		PitchPython:        getEnv("PITCH_PYTHON", ""),
		PitchScript:        getEnv("PITCH_SCRIPT", "internal/rubric/pitch/pitch_direction.py"),
		VocabBackfill:      getEnv("VOCAB_BACKFILL", "on") != "off",
		VocabBackfillPause: getEnvInt("VOCAB_BACKFILL_PAUSE_SECONDS", 20),

		SignupAllowedEmails:    getEnv("SIGNUP_ALLOWED_EMAILS", ""),
		AIDailyLimitPerUser:    getEnvInt("AI_DAILY_LIMIT_PER_USER", 0),
		TTSDailyMissLimit:      getEnvInt("TTS_DAILY_MISS_LIMIT", 300),
		AuthRateLimitPerMinute: getEnvInt("AUTH_RATE_LIMIT_PER_MINUTE", 20),
	}
}

func getEnv(key, fallback string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return fallback
}

func getEnvInt(key string, fallback int) int {
	v := os.Getenv(key)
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

func mustGetEnv(key string) string {
	v := os.Getenv(key)
	if v == "" {
		panic("missing required env var: " + key)
	}
	return v
}
