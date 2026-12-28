package domain

import (
	"time"

	"github.com/google/uuid"
)

// Class is a teacher's class (SUB-001 P4). JoinCode "" = joining is off.
type Class struct {
	ID                uuid.UUID
	TeacherID         uuid.UUID
	Name              string
	JoinCode          string
	JoinCodeExpiresAt *time.Time
	ArchivedAt        *time.Time
	CreatedAt         time.Time
	UpdatedAt         time.Time
	MemberCount       int // current members (left_at IS NULL)
}

// ClassMember is a current member as the teacher sees them in the member list.
type ClassMember struct {
	UserID   uuid.UUID
	Email    string
	JoinedAt time.Time
}

// ClassMemberSummary is the summary progress of one current member, counted only from the
// moment they joined. It holds aggregates only: no audio, no transcripts, no attempt rows.
type ClassMemberSummary struct {
	UserID        uuid.UUID
	Email         string
	JoinedAt      time.Time
	Streak        int     // consecutive local days with practice (since joining)
	Attempts7d    int     // scored answers in the last 7 days
	Attempts30d   int     // scored answers in the last 30 days
	AttemptsTotal int     // scored answers since joining
	Score30d      float32 // average pronunciation (overall) score, last 30 days, 0 = none
	Fluency30d    float32 // average fluency score, last 30 days, 0 = none
	Band30d       float32 // average AI IELTS band estimate (rubric v2), last 30 days, 0 = none
	Banded30d     int     // IELTS answers with a band in the last 30 days
	LastActiveAt  *time.Time
}

// JoinableClass is a class found by its join code (what the learner sees before joining).
type JoinableClass struct {
	ID              uuid.UUID
	Name            string
	TeacherID       uuid.UUID
	TeacherEmail    string
	TeacherRole     string
	TeacherDisabled bool
	CodeExpiresAt   time.Time
	CodeSetAt       time.Time // when the current code was made
}

// LearnerClass is a class the learner is a current member of.
type LearnerClass struct {
	ID           uuid.UUID
	Name         string
	TeacherEmail string
	JoinedAt     time.Time
	Archived     bool
}

// AdminClass is one row of the admin class list (no join code, no member data).
type AdminClass struct {
	ID           uuid.UUID
	Name         string
	TeacherID    uuid.UUID
	TeacherEmail string
	ArchivedAt   *time.Time
	CreatedAt    time.Time
	CodeActive   bool
	MemberCount  int
}

// ClassFilter filters the admin class list.
type ClassFilter struct {
	Query  string // substring of the class name or the teacher's e-mail
	Limit  int
	Offset int
}
