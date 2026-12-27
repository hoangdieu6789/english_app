package config

import (
	"net/url"
	"strings"
	"testing"
)

const goodSecret = "0123456789abcdef0123456789abcdef" // 32 bytes

func envOf(m map[string]string) func(string) string {
	return func(k string) string { return m[k] }
}

func TestFromEnv(t *testing.T) {
	cases := []struct {
		name       string
		env        map[string]string
		wantErr    string // substring; "" = no error
		wantSecure bool
		wantDB     string
	}{
		{name: "missing secret", env: map[string]string{}, wantErr: "missing required env var JWT_ACCESS_SECRET"},
		{name: "empty secret", env: map[string]string{"JWT_ACCESS_SECRET": ""}, wantErr: "missing required env var JWT_ACCESS_SECRET"},
		{name: "short secret", env: map[string]string{"JWT_ACCESS_SECRET": "dev-access-secret"}, wantErr: "JWT_ACCESS_SECRET is 17 bytes; it must be at least 32 bytes"},
		{name: "31 bytes", env: map[string]string{"JWT_ACCESS_SECRET": goodSecret[:31]}, wantErr: "at least 32 bytes"},
		{name: "32 bytes, cookie secure unset = on", env: map[string]string{"JWT_ACCESS_SECRET": goodSecret}, wantSecure: true, wantDB: DefaultDatabaseURL},
		{name: "cluster: 64-char secret, COOKIE_SECURE=false, pepper still set", env: map[string]string{
			"JWT_ACCESS_SECRET":  strings.Repeat("ab", 32),
			"JWT_REFRESH_PEPPER": strings.Repeat("cd", 32),
			"COOKIE_SECURE":      "false",
			"DATABASE_URL":       "postgres://english:pw@english-postgres:5432/english?sslmode=disable",
		}, wantSecure: false, wantDB: "postgres://english:pw@english-postgres:5432/english?sslmode=disable"},
		{name: "COOKIE_SECURE=true", env: map[string]string{"JWT_ACCESS_SECRET": goodSecret, "COOKIE_SECURE": "true"}, wantSecure: true, wantDB: DefaultDatabaseURL},
		{name: "COOKIE_SECURE=FALSE", env: map[string]string{"JWT_ACCESS_SECRET": goodSecret, "COOKIE_SECURE": "FALSE"}, wantSecure: false, wantDB: DefaultDatabaseURL},
		{name: "COOKIE_SECURE=0", env: map[string]string{"JWT_ACCESS_SECRET": goodSecret, "COOKIE_SECURE": "0"}, wantSecure: false, wantDB: DefaultDatabaseURL},
		{name: "COOKIE_SECURE typo", env: map[string]string{"JWT_ACCESS_SECRET": goodSecret, "COOKIE_SECURE": "flase"}, wantErr: `COOKIE_SECURE="flase": use true or false`},
		{name: "COOKIE_SECURE=no", env: map[string]string{"JWT_ACCESS_SECRET": goodSecret, "COOKIE_SECURE": "no"}, wantErr: "COOKIE_SECURE"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			cfg, err := FromEnv(envOf(tc.env))
			if tc.wantErr != "" {
				if err == nil || !strings.Contains(err.Error(), tc.wantErr) {
					t.Fatalf("err = %v, want containing %q", err, tc.wantErr)
				}
				return
			}
			if err != nil {
				t.Fatalf("unexpected error: %v", err)
			}
			if cfg.CookieSecure != tc.wantSecure {
				t.Errorf("CookieSecure = %v, want %v", cfg.CookieSecure, tc.wantSecure)
			}
			if cfg.DatabaseURL != tc.wantDB {
				t.Errorf("DatabaseURL = %q, want %q", cfg.DatabaseURL, tc.wantDB)
			}
			if cfg.JWTAccessSecret != tc.env["JWT_ACCESS_SECRET"] {
				t.Errorf("JWTAccessSecret not taken from the env")
			}
		})
	}
}

func TestDefaultDatabaseURLHasNoPassword(t *testing.T) {
	u, err := url.Parse(DefaultDatabaseURL)
	if err != nil {
		t.Fatal(err)
	}
	if _, has := u.User.Password(); has {
		t.Fatalf("default DATABASE_URL has a password: %s", DefaultDatabaseURL)
	}
}

func TestFromEnvDefaultsUnchanged(t *testing.T) {
	cfg, err := FromEnv(envOf(map[string]string{"JWT_ACCESS_SECRET": goodSecret, "AZURE_SPEECH_CONCURRENCY": "x"}))
	if err != nil {
		t.Fatal(err)
	}
	if cfg.Port != "8080" || cfg.FrontendOrigin != "http://localhost:3000" || cfg.AzureSpeechConcurrency != 1 ||
		cfg.TTSDailyMissLimit != 300 || cfg.AuthRateLimitPerMinute != 20 || !cfg.VocabBackfill || cfg.AllowPaidModels {
		t.Fatalf("defaults changed: %+v", cfg)
	}
}

func TestCookieSecureWarning(t *testing.T) {
	cases := []struct {
		secure bool
		origin string
		warn   bool
	}{
		{false, "http://english.localhost", false},
		{true, "https://english.example.com", false},
		{false, "https://english.example.com", true},
		{false, "HTTPS://english.example.com", true},
		{true, "http://localhost:3000", false},
	}
	for _, tc := range cases {
		got := (&Config{CookieSecure: tc.secure, FrontendOrigin: tc.origin}).CookieSecureWarning() != ""
		if got != tc.warn {
			t.Errorf("secure=%v origin=%s: warning=%v, want %v", tc.secure, tc.origin, got, tc.warn)
		}
	}
}
