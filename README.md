# English Learning App — Phase 1

A web app for learning English listening and speaking (Comprehensible Input + Shadowing). The Go backend is fully separate from the Next.js frontend, so a mobile app can be added later and call the same REST API.

## Structure

```
backend/    Go (Echo + sqlc + pgx + golang-migrate), Clean Architecture
frontend/   Next.js App Router + TypeScript + Tailwind + React Query + Zustand
docs/       Plans and notes
```

## Architecture decisions — Phase 1

### Refresh token: stored in the database, rotated on use
Refresh tokens are stored in the `refresh_tokens` table (SHA-256 hash, never the raw token) instead of stateless JWTs, so they can be revoked early (logout, password change, suspected break-in). Every call to `/api/auth/refresh` revokes the old token at once and issues a new one (rotation). This blocks replay attacks when a stolen refresh token has already been used once. The revoke is one conditional `UPDATE ... WHERE token_hash = $1 AND revoked_at IS NULL AND expires_at > now() RETURNING ...` in the same transaction as the new token, so of two parallel refreshes with the same token exactly one wins and the other gets 401.

**Reuse detection:** presenting a token that was already rotated (column `rotated`, migration `000021`) more than 30 s ago means a copy of it leaked, so every refresh token of that user is revoked and all their devices must sign in again. Inside the 30 s grace period (a second tab refreshing at the same moment) the token is only refused; the frontend then repeats the call once with the cookie the other tab got. Tokens revoked by logout or a password reset are only refused, they do not end other sessions. Password reset (use link → new hash → revoke sessions) also runs in one transaction. An hourly job (`service.TokenCleanup`) deletes refresh tokens that expired or were revoked more than 7 days ago and reset links used or expired more than 1 day ago; recently rotated tokens stay, so reuse detection still sees them, and a deleted token is simply unknown (401).

- Access token: JWT HS256, 15 minutes, signing method checked explicitly (prevents algorithm-confusion attacks).
- Refresh token: random 256-bit hex, 30 days.

### Cookie transport (not localStorage)
Access and refresh tokens are set as **httpOnly, SameSite=Lax cookies**. The access token uses path `/`; the refresh token is limited to path `/api/auth` to reduce exposure. JavaScript cannot read the tokens, which protects against XSS. CORS uses `AllowCredentials: true` with `AllowOrigins` set to the exact frontend domain (never `*`, which credentialed cookies do not allow). The cookies are `Secure` unless `COOKIE_SECURE=false` (plain-http setups: local dev, Compose, the k3s cluster on the Mac set it explicitly); the start-up log says which. The API refuses to start without a `JWT_ACCESS_SECRET` of at least 32 bytes, and `DATABASE_URL` has no default password (default `postgres://postgres@localhost:5432/english_app`).

### Stored audio (`/uploads/*`)
Attempt recordings, lesson audio and cached TTS clips are served by `internal/handler/uploads_handler.go` to signed-in learners only (the access cookie; same site, so `<audio src>` sends it). A recording (`<uuid>.wav`, `pronunciation_attempts.audio_url`) is served only to the learner who made the attempt; lesson audio (`lessons/<uuid>.<ext>`, `lessons.audio_path`) to learners who may open the lesson (shared or their own, the same rule as `GET /api/lessons/:id`); TTS clips (`tts/<sha1>.mp3`) to any signed-in learner. Unknown files, other learners' files and deleted files are all 404. `Cache-Control: private, max-age=86400`; Range requests (seeking) work. A link copied out of the app no longer plays when signed out. The frontend reloads an `<audio>` once after renewing the session when the cookie expired while the page was open (`lib/media-reload.ts`).

The middleware `internal/middleware/jwt_auth.go` reads the token in this order: the `Authorization: Bearer` header first (for a future mobile app), then the cookie (web). The same API serves web and mobile without backend changes.

### Security headers (web)
`frontend/proxy.ts` sets a Content-Security-Policy with a fresh nonce on every page request (`frontend/lib/csp.ts`): scripts only from the app itself plus the nonce (Next adds it to its inline scripts, `app/layout.tsx` to the theme boot script), `style-src 'unsafe-inline'` (React `style` attributes), images/audio from the app, the API origin (`NEXT_PUBLIC_API_BASE_URL`), `blob:` and `data:`, YouTube embeds as the only frames, `frame-ancestors 'none'`, no `upgrade-insecure-requests` (the cluster serves plain http). `next.config.ts` adds `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin` and `Permissions-Policy: microphone=(self), camera=(), geolocation=(self)` (the "Sun" theme asks for the location) to every response. The API sends `nosniff` on `/uploads/*`. A new external host (fonts, analytics, another embed) must be added to `lib/csp.ts`.

### sqlc: queries grouped by domain
`db/queries/{auth,pronunciation,practice,vocab,progress}.sql`: one file per domain, easy to maintain as features grow (especially the spaced-repetition and progress queries). sqlc uses the `pgx/v5` driver (not `database/sql`) to match `pgxpool.Pool` directly. Nullable `TIMESTAMPTZ`/`TEXT` columns become `pgtype.Timestamptz`/`pgtype.Text`; the repository layer converts them to plain `*time.Time`/`*string` before returning `internal/domain` structs, so the service and handler layers do not depend on pgtype.

### Clean Architecture
`domain` (plain structs) ← `repository` (interface + sqlc implementation) ← `service` (business logic, no Echo import) ← `handler` (Echo, request/response parsing only). `internal/i18n` has no Echo either (services import it); handlers read the request language with `middleware.RequestLang` and pass it to services as a string. `internal/layering` tests that domain, repository, service and i18n never depend on Echo. Repositories can be mocked in service unit tests, and the service layer can be reused if gRPC or a CLI is added later.

## Run locally

### Backend
```bash
cd backend
cp env.example .env   # JWT_ACCESS_SECRET (>= 32 bytes) and COOKIE_SECURE=false for http dev
docker compose up -d
migrate -database "$DATABASE_URL" -path db/migrations up
go run cmd/api/main.go
```

### Frontend
```bash
cd frontend
cp env.local.example .env.local
npm run dev
```

### Full stack with Docker Compose (recommended for a quick demo or test)
```bash
docker compose up -d --build
```
Order: Postgres (5432) → `migrate` job (applies the schema, then exits) → backend (8080) → frontend (3000). Set `JWT_ACCESS_SECRET` (at least 32 bytes) in the environment first if you do not want the dev default. `backend/docker-compose.yml` (Postgres only) is kept for the local `go run` workflow without building images.

## Speaking assessment (speaking rubric)

The rubric lives in `backend/internal/rubric/` (based on the *IELTS Speaking Band Descriptors*: 4 criteria, bands 0–9). The source copy is `Document_english/speaking-rubric`; when the criteria change, copy the whole folder again. See `backend/internal/rubric/README.md` for details.

The practice page (`/practice`) has four modes: **Shadowing** (read a given sentence) and **IELTS Part 1, 2 and 3** (answer a question). Question sets live in the database (`ielts_question_sets`, seeded from `backend/internal/service/ielts_question_seed.json`). Each learner gets sets they have not done first (`GET /api/ielts/next`), can list and redo done sets (`GET /api/ielts/sets`), and when they are close to the end a free LLM writes a batch of new sets in the app's own words, shared by everyone (migration `000005`).

Each `POST /api/pronunciation/attempts`:

1. Trims leading and trailing silence, then sends the audio to Azure Pronunciation Assessment (REST, `en-US`, **prosody on**): accuracy, fluency, completeness, per-word and per-phoneme scores.
2. `SpeakingGrader` (`internal/service/speaking_grader.go`) applies the rubric:
   - **Pronunciation** is computed in code from the Azure JSON (no LLM). It needs at least 10 words; shorter speech is reported as `insufficient_speech`.
   - **shadowing** (reading a given sentence; not an IELTS part) scores Pronunciation only. The other 3 criteria are reported as `not_in_task` and the overall band is `provisional`.
   - **IELTS parts** (`taskType` = `part1`, `part2`, `part3`, `full_test`; no `referenceText`) also call an LLM through OpenRouter to score Fluency and Coherence, Lexical Resource, and Grammatical Range and Accuracy from the transcript and `speech_hints` (speech rate, pauses, fillers).
   - The overall band (rounded to .0/.5) and an estimated CEFR level are computed in code.
3. The result is stored in `pronunciation_attempts.rubric` (JSON), with the raw Azure JSON in `azure_result` so attempts can be re-scored when thresholds change. `rubric_score` is the overall band 0–9 (migration `000003`).

Form fields: `audio`, `referenceText`, `taskType` (default `shadowing`), `taskPrompt` (the question or cue card), `questionSetId` (optional, the IELTS set answered).

A failure in the rubric step (LLM error, too little data) does not lose the attempt: it is still saved, and the criteria that could not be scored are listed in `not_assessed`.

Environment variables (see `backend/env.example`): `LLM_PROVIDERS`, `LLM_BRIDGE_URL`, `LLM_BRIDGE_TOKEN`, `CLAUDE_MODEL`, `GEMINI_MODEL`, `GEMINI_MAX_OUTPUT_TOKENS`, `GEMINI_THINKING_LEVEL`, `OPENROUTER_MODEL`, `OPENROUTER_FALLBACK_MODELS`, `ALLOW_PAID_MODELS`, `AZURE_SPEECH_CONCURRENCY`, `GRADER_MODEL`, `PITCH_PYTHON`, `PITCH_SCRIPT`.

LLM providers: `LLM_PROVIDERS` lists them in order (`claude`, `gemini`, `openrouter`); a failing provider falls back to the next. `claude` runs the Claude Code CLI logged in on your Mac (your own subscription, for your own local use) through the LLM bridge in `tools/llm-bridge/` (see its README). `gemini` calls the Gemini API with `GEMINI_API_KEY` (free tier key from Google AI Studio; a Google AI Pro subscription does not raise API limits). Default: `openrouter` only.

Cost: by default the app uses only OpenRouter `:free` models and refuses to start if a paid model is configured (unless `ALLOW_PAID_MODELS=true`). The free tier allows 50 requests per day, so shadowing sentences are generated in batches of 10 per request (migration `000004`). Azure F0 allows one request at a time, so attempts wait in line. Details and measurements: `docs/speaking-rubric-plan.md`, section 3.

Pitch analysis (P-04) is **off by default**: the Docker image has no Python, because `praat-parselmouth` has no prebuilt wheel for Linux ARM64, so on Apple Silicon Macs Praat would have to be compiled from source. To turn it on with `go run`: create a venv, `pip install praat-parselmouth numpy`, then set `PITCH_PYTHON=<venv>/bin/python`. Real test: `PITCH_PYTHON=<venv>/bin/python go test ./internal/service/ -run Pitch`.

Tests: `cd backend && go test ./...` and `cd frontend && npm test` (every `scripts/*.test.mjs`; `npm run test:<name>` runs one suite).

If the practice queue is empty and every LLM fails (for example OpenRouter free models answer 429), `GET /api/practice/sentence` gives a built-in sentence the learner has not seen lately (`practice_sentence_starters.json`); with no built-in sentence it answers 503 with a localized "AI is busy" message, never 500.

## Running it for other people (public server safety)

Settings in `backend/env.example`. Their defaults keep local use unchanged:

| Setting | Default | What it does |
|---------|---------|--------------|
| `SIGNUP_ALLOWED_EMAILS` | empty = anyone | Who may sign up: a comma list of e-mails and `*@domain` patterns, or `none`. Others get 403 with a localized message; existing users can still log in. Real e-mails: keep them in `.env`, never in git. |
| `AI_DAILY_LIMIT_PER_USER` | `0` = no cap | Kill switch (SUB-001 P2): at most this many AI calls per learner per UTC day, all AI metrics together (speech scoring, IELTS grading, AI feedback, AI lessons, mock-test starts; not TTS clips), whatever the plan. Over it → 429 without an upgrade hint. The real limits are the plans (table `plan_limits`, Admin → Plans & limits), counted in Postgres (shared by all replicas, kept across restarts). Over a limit → 429 `quota_exceeded` with `metric`, `limit`, `resetsAt`, `upgrade`; failed calls give the unit back. |
| `TTS_DAILY_MISS_LIMIT` | `300`; `0` = no cap | Emergency cap on the `tts_clips` plan limit (new Azure clips = `GET /api/tts` cache misses, per learner per day). Cached clips never count. Over the limit → 429 and the app quietly uses the browser voice. |
| `BANK_BIN`, `BANK_ACCOUNT_NO`, `BANK_ACCOUNT_NAME`, `BANK_NAME` | empty or invalid = payments off | Manual VietQR bank transfer (SUB-001 P2): the account learners pay to from /upgrade. Checked at start-up (BIN 6 digits, account 4–19 digits, name A–Z, space and dot in capitals, no diacritics); invalid → payments off with a log line. `BANK_NAME` (optional, e.g. Vietcombank) is shown on /upgrade. Learners accept the terms before the first order. The transfer reference is the order code; an owner marks the order paid in Admin → Orders. |
| `PAYOS_CLIENT_ID`, `PAYOS_API_KEY`, `PAYOS_CHECKSUM_KEY` | all empty = payOS off | payOS checkout (SUB-001 P3), polling-first: /upgrade creates a payOS link (QR + payOS page), the order page polls the API, which asks payOS (at most every `PAYOS_POLL_SECONDS`, default 5, per order); a 10-minute job checks orders whose tab was closed. Paid with the exact amount → Premium granted once (audited as system). Webhook (when the API is public): `POST /api/billing/payos/webhook`, signature checked. Some keys set = off with a log line. Manual VietQR (`BANK_*`) is used only while payOS is off. `PAYOS_FAKE=1` (localhost only) is an in-memory payOS for development. |
| `SMTP_*` | empty = log only | Also sends the renewal reminder e-mails (T-7, T-3, T-1, last day, last day of grace; once each, vi/en by the learner's language). |
| `AUTH_RATE_LIMIT_PER_MINUTE` | `20` (`0` = off) | Login, sign-up and password-reset requests per client IP per minute → 429. The client IP is read from `X-Forwarded-For` only when the request comes from a private proxy (Traefik, Caddy), so an internet client cannot fake it. |

Before a public launch also set spending caps in the provider consoles (OpenRouter key limit, Azure budget alert). How this app runs on Kubernetes and the public plan: `david_studio` repo, `docs/architecture/README.md` and `docs/tickets/DS-009-plan.md`.

Missing parts and their order: `docs/speaking-rubric-plan.md`.

## Next phases
- Phase 2: Pronunciation scoring (Azure Pronunciation Assessment over REST, `PronunciationScorer` interface, audio storage on S3/Supabase).
- Phase 3: Vocabulary gap detection + spaced repetition (SM-2).
- Phase 4: Progress tracking dashboard (recharts).
