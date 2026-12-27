package domain

import (
	"time"

	"github.com/google/uuid"
)

type User struct {
	ID           uuid.UUID
	Email        string
	PasswordHash string
	Level        *string
	TargetGoal   *string
	SelfBand     *float32 // learner's own estimate of their band (until measured)
	TargetBand   *float32
	Lang         string // the learner's language (internal/i18n): UI, AI feedback, meanings
	DailyGoal    int    // recorded answers per day for the dashboard ring (5–50; 0 = not loaded, use the default)
	SampleVoice  string // Azure voice for sample sentences ("" = the default voice)
	CreatedAt    time.Time
}

type RefreshToken struct {
	ID        uuid.UUID
	UserID    uuid.UUID
	TokenHash string
	ExpiresAt time.Time
	RevokedAt *time.Time
	CreatedAt time.Time
	Remember  bool // false: session cookie, short TTL ("remember me" unticked)
	Rotated   bool // revoked because it was exchanged for a new token (refresh)
}
