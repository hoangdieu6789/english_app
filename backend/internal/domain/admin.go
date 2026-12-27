package domain

import (
	"encoding/json"
	"time"

	"github.com/google/uuid"
)

// Admin console types (SUB-001 P1).

// AdminUser is one row of the admin user list.
type AdminUser struct {
	ID         uuid.UUID
	Email      string
	Role       string
	DisabledAt *time.Time
	LastSeenAt *time.Time
	CreatedAt  time.Time
	Attempts   int64 // recorded pronunciation/speaking attempts, all time
	// Attempts7d: attempts in the last 7 days (P1-c).
	Attempts7d int64
	// ActivatedAt is the first scored attempt (a pronunciation_attempts row is only written
	// after Azure scored it); nil = not activated yet (P1-c).
	ActivatedAt  *time.Time
	SignupSource string // invite label at sign-up; "" = no invite (P1-a)
}

// UserFilter selects users in the admin list. Empty fields do not filter.
type UserFilter struct {
	Query    string // substring of the e-mail
	Role     string
	Disabled *bool
	Limit    int
	Offset   int
}

// UserUsage is a user's activity from the existing tables (no metering before P2).
type UserUsage struct {
	AttemptsTotal int64
	Attempts7d    int64
	LastAttemptAt *time.Time
	ActivatedAt   *time.Time // first scored attempt; nil = not activated (P1-c)
	Lessons       int64      // own listening lessons (imported or AI)
	ReviewWords   int64
	GamePlays     int64
	LiveSessions  int64 // refresh tokens not revoked and not expired
}

// AdminOverview is the app-wide numbers on the admin home.
type AdminOverview struct {
	UsersTotal    int64
	Admins        int64 // owners + admins
	Disabled      int64
	New7d         int64
	Active7d      int64 // signed in or refreshed in the last 7 days
	AttemptsToday int64 // since 00:00 UTC
	Attempts7d    int64
	Lessons7d     int64
}

// AuditRecord is one audit row to write.
type AuditRecord struct {
	ActorID    *uuid.UUID // nil = system / CLI
	Action     string
	TargetType string
	TargetID   string
	Detail     map[string]any // before/after, reason; never secrets or tokens
	IP         string         // client IP; "" or unparsable = NULL
}

// AuditEntry is one audit row read back, with the e-mails of the actor and the user target.
type AuditEntry struct {
	ID          int64
	ActorID     *uuid.UUID
	ActorEmail  string
	Action      string
	TargetType  string
	TargetID    string
	TargetEmail string
	Detail      json.RawMessage
	CreatedAt   time.Time
}

// AuditFilter selects audit rows. Empty fields do not filter.
type AuditFilter struct {
	ActorID    *uuid.UUID
	TargetType string
	TargetID   string
	Action     string
	Limit      int
	Offset     int
}

// Invite is a sign-up invite. The token itself is never stored (only its SHA-256).
type Invite struct {
	ID             uuid.UUID
	Email          string // "" = anyone with the link
	Role           string
	MaxUses        int
	Uses           int
	Note           string
	Label          string // cohort / channel copied to users.signup_source; "" = none (P1-a)
	CreatedBy      *uuid.UUID
	CreatedByEmail string
	ExpiresAt      time.Time
	RevokedAt      *time.Time
	CreatedAt      time.Time
}

// InviteStatus is how an invite looks now: active, used (no uses left), expired or revoked.
func (i *Invite) Status(now time.Time) string {
	switch {
	case i.RevokedAt != nil:
		return "revoked"
	case i.Uses >= i.MaxUses:
		return "used"
	case !i.ExpiresAt.After(now):
		return "expired"
	}
	return "active"
}

// NewInvite is an invite to create.
type NewInvite struct {
	TokenHash string
	Email     string
	Role      string
	MaxUses   int
	Note      string
	Label     string // "" = none
	CreatedBy uuid.UUID
	ExpiresAt time.Time
}
