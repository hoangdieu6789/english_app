package handler

import (
	"math"
	"time"

	"englishapp/backend/internal/domain"
)

// Typed response bodies of SUB-001 P4 (teachers, classes). Same rules as dto.go: lists start
// as make(..., 0); nil pointers stay null. The class progress body holds aggregates only:
// TestDTOClassProgressHasNoPrivateFields pins its keys (no audio, transcript or attempt keys).

// classSharedFields is what a teacher sees about a member (shown before joining, with the
// consent text; the frontend translates the keys).
// The member list (/members) and the progress table (/progress) also return the learner's
// e-mail and join date, so both are listed here (consent v2). v3 (CLS-002) adds class
// homework: done or not / when / tries (homeworkDone), the AI band and the 4 criteria bands
// of each answer (homeworkBands), the score of each homework word (homeworkWords).
var classSharedFields = []string{"email", "joined", "streak", "attempts", "scores", "bandEstimate", "lastActive", "homeworkDone", "homeworkBands", "homeworkWords"}

// teacherClassJSON is one own class (with its join code, for the teacher only).
type teacherClassJSON struct {
	ID                string     `json:"id"`
	Name              string     `json:"name"`
	JoinCode          *string    `json:"joinCode"` // null = joining is off
	JoinLink          *string    `json:"joinLink"`
	JoinCodeExpiresAt *time.Time `json:"joinCodeExpiresAt"`
	Archived          bool       `json:"archived"`
	ArchivedAt        *time.Time `json:"archivedAt"`
	MemberCount       int        `json:"memberCount"`
	CreatedAt         time.Time  `json:"createdAt"`
}

type teacherClassListJSON struct {
	Classes []teacherClassJSON `json:"classes"`
}

func (h *ClassHandler) toTeacherClassJSON(c *domain.Class) teacherClassJSON {
	out := teacherClassJSON{
		ID: c.ID.String(), Name: c.Name, Archived: c.ArchivedAt != nil, ArchivedAt: utcPtr(c.ArchivedAt),
		MemberCount: c.MemberCount, CreatedAt: c.CreatedAt.UTC(),
	}
	// A code that has expired is shown as off (it no longer works).
	if c.JoinCode != "" && c.JoinCodeExpiresAt != nil && c.JoinCodeExpiresAt.After(time.Now()) {
		code, link := c.JoinCode, h.svc.JoinLink(c.JoinCode)
		out.JoinCode, out.JoinLink, out.JoinCodeExpiresAt = &code, &link, utcPtr(c.JoinCodeExpiresAt)
	}
	return out
}

func utcPtr(t *time.Time) *time.Time {
	if t == nil {
		return nil
	}
	u := t.UTC()
	return &u
}

type classMemberJSON struct {
	UserID   string    `json:"userId"`
	Email    string    `json:"email"`
	JoinedAt time.Time `json:"joinedAt"`
}

type classMemberListJSON struct {
	Members []classMemberJSON `json:"members"`
}

// classMemberSummaryJSON is the summary of one current member, counted from joinedAt.
// Scores are rounded (0 decimals for 0-100 scores, 0.5 steps for the band like IELTS);
// null = no data in the window.
type classMemberSummaryJSON struct {
	UserID           string     `json:"userId"`
	Email            string     `json:"email"`
	JoinedAt         time.Time  `json:"joinedAt"`
	Streak           int        `json:"streak"`
	Attempts7d       int        `json:"attempts7d"`
	Attempts30d      int        `json:"attempts30d"`
	AvgScore30d      *float64   `json:"avgScore30d"`
	AvgFluency30d    *float64   `json:"avgFluency30d"`
	BandEstimate30d  *float64   `json:"bandEstimate30d"`
	BandedAnswers30d int        `json:"bandedAnswers30d"`
	LastActiveAt     *time.Time `json:"lastActiveAt"`
}

type classProgressJSON struct {
	Class       classRefJSON             `json:"class"`
	Members     []classMemberSummaryJSON `json:"members"`
	GeneratedAt time.Time                `json:"generatedAt"`
}

type classRefJSON struct {
	ID          string `json:"id"`
	Name        string `json:"name"`
	Archived    bool   `json:"archived"`
	MemberCount int    `json:"memberCount"`
}

func roundScore(v float32, count int) *float64 {
	if count == 0 || v <= 0 {
		return nil
	}
	r := math.Round(float64(v))
	return &r
}

func roundBand(v float32, count int) *float64 {
	if count == 0 || v <= 0 {
		return nil
	}
	r := math.Round(float64(v)*2) / 2
	return &r
}

func toClassProgressJSON(c *domain.Class, rows []domain.ClassMemberSummary, now time.Time) classProgressJSON {
	out := classProgressJSON{
		Class:   classRefJSON{ID: c.ID.String(), Name: c.Name, Archived: c.ArchivedAt != nil, MemberCount: c.MemberCount},
		Members: make([]classMemberSummaryJSON, 0, len(rows)), GeneratedAt: now.UTC(),
	}
	for _, r := range rows {
		out.Members = append(out.Members, classMemberSummaryJSON{
			UserID: r.UserID.String(), Email: r.Email, JoinedAt: r.JoinedAt.UTC(), Streak: r.Streak,
			Attempts7d: r.Attempts7d, Attempts30d: r.Attempts30d,
			AvgScore30d: roundScore(r.Score30d, r.Attempts30d), AvgFluency30d: roundScore(r.Fluency30d, r.Attempts30d),
			BandEstimate30d: roundBand(r.Band30d, r.Banded30d), BandedAnswers30d: r.Banded30d,
			LastActiveAt: utcPtr(r.LastActiveAt),
		})
	}
	return out
}

// learnerClassJSON is a class the learner is in.
type learnerClassJSON struct {
	ID           string    `json:"id"`
	Name         string    `json:"name"`
	TeacherEmail string    `json:"teacherEmail"`
	JoinedAt     time.Time `json:"joinedAt"`
	Archived     bool      `json:"archived"`
}

func toLearnerClassJSON(c domain.LearnerClass) learnerClassJSON {
	return learnerClassJSON{ID: c.ID.String(), Name: c.Name, TeacherEmail: c.TeacherEmail, JoinedAt: c.JoinedAt.UTC(), Archived: c.Archived}
}

type learnerClassListJSON struct {
	Classes        []learnerClassJSON `json:"classes"`
	ConsentVersion string             `json:"consentVersion"`
}

// classPreviewJSON: POST /classes/preview — what the learner sees before consenting.
type classPreviewJSON struct {
	Name           string   `json:"name"`
	TeacherEmail   string   `json:"teacherEmail"`
	ConsentVersion string   `json:"consentVersion"`
	Shares         []string `json:"shares"`
}

type adminClassJSON struct {
	ID           string    `json:"id"`
	Name         string    `json:"name"`
	TeacherID    string    `json:"teacherId"`
	TeacherEmail string    `json:"teacherEmail"`
	Archived     bool      `json:"archived"`
	CreatedAt    time.Time `json:"createdAt"`
	CodeActive   bool      `json:"codeActive"`
	MemberCount  int       `json:"memberCount"`
}

type adminClassListJSON struct {
	Classes  []adminClassJSON `json:"classes"`
	Total    int64            `json:"total"`
	Page     int              `json:"page"`
	PageSize int              `json:"pageSize"`
}
