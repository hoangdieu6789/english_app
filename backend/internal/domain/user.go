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
	// Role is users.role (rbac.Role: owner, admin, teacher, learner); "" from test fakes = learner.
	Role       string
	DisabledAt *time.Time // set = the account is disabled: no sign-in, no refresh, no admin routes
	LastSeenAt *time.Time // last sign-in or refresh
}

// Disabled reports whether the account is disabled.
func (u *User) Disabled() bool { return u.DisabledAt != nil }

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
