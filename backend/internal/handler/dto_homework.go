package handler

import (
	"time"

	"englishapp/backend/internal/service"
)

// Typed response bodies of CLS-002 (class assignments, seats). Same rules as dto.go: lists
// start as make(..., 0); nil pointers stay null. What the teacher sees about a member
// (memberHomeworkJSON, homeworkResultJSON) is bands, scores, statuses and times only: every
// key is mapped to a consent entry in TestClassConsentCoversEveryMemberField.

type teacherQuestionSetJSON struct {
	ID        string   `json:"id"`
	Kind      string   `json:"kind"` // part1 | cue_card
	Topic     string   `json:"topic"`
	Prompt    string   `json:"prompt"`
	Points    []string `json:"points"`
	Questions []string `json:"questions"`
	Source    string   `json:"source"`
	Used      bool     `json:"used"` // already given to the class (classId)
}

type teacherQuestionSetListJSON struct {
	Sets []teacherQuestionSetJSON `json:"sets"`
}

type wordCheckJSON struct {
	Input  string `json:"input"`
	Word   string `json:"word"`   // headword ("" when unknown)
	Status string `json:"status"` // known | unknown | duplicate
}

type wordCheckListJSON struct {
	Words []wordCheckJSON `json:"words"`
	Known int             `json:"known"`
	Min   int             `json:"min"`
	Max   int             `json:"max"`
}

type assignmentJSON struct {
	ID            string     `json:"id"`
	ClassID       string     `json:"classId"`
	Kind          string     `json:"kind"`
	Title         string     `json:"title"`
	Note          string     `json:"note"`
	QuestionSetID *string    `json:"questionSetId"`
	DueAt         time.Time  `json:"dueAt"`
	Closed        bool       `json:"closed"`
	ClosedAt      *time.Time `json:"closedAt"`
	CreatedAt     time.Time  `json:"createdAt"`
	ItemCount     int        `json:"itemCount"`
	Link          string     `json:"link"` // the learner page (Copy message for Zalo)
}

func (h *HomeworkHandler) toAssignmentJSON(a service.Assignment) assignmentJSON {
	out := assignmentJSON{
		ID: a.ID.String(), ClassID: a.ClassID.String(), Kind: a.Kind, Title: a.Title, Note: a.Note, DueAt: a.DueAt.UTC(),
		Closed: a.ClosedAt != nil || time.Now().After(a.DueAt.Add(service.AssignmentAutoClose)), ClosedAt: utcPtr(a.ClosedAt), CreatedAt: a.CreatedAt.UTC(), ItemCount: a.ItemCount,
		Link: h.svc.AssignmentLink(a.ID),
	}
	if a.QuestionSetID != nil {
		s := a.QuestionSetID.String()
		out.QuestionSetID = &s
	}
	return out
}

type assignmentSummaryJSON struct {
	assignmentJSON
	Members    int      `json:"members"`
	Consented  int      `json:"consented"`
	Done       int      `json:"done"`
	Late       int      `json:"late"`
	InProgress int      `json:"inProgress"`
	AvgBand    *float64 `json:"avgBand"`
}

type assignmentListJSON struct {
	Assignments []assignmentSummaryJSON `json:"assignments"`
	Members     int                     `json:"members"`
	Pool        *classPoolJSON          `json:"pool"`
}

type assignmentItemJSON struct {
	Position int      `json:"position"`
	TaskType string   `json:"taskType"`
	Prompt   string   `json:"prompt"`
	Points   []string `json:"points"`
}

func toItemJSON(it service.AssignmentItem) assignmentItemJSON {
	pts := it.Points
	if pts == nil {
		pts = []string{}
	}
	return assignmentItemJSON{Position: it.Position, TaskType: it.TaskType, Prompt: it.Prompt, Points: pts}
}

// homeworkCriteriaJSON: the four IELTS criteria bands (null = not assessed).
type homeworkCriteriaJSON struct {
	FC  *float64 `json:"fc"`
	LR  *float64 `json:"lr"`
	GRA *float64 `json:"gra"`
	P   *float64 `json:"p"`
}

// homeworkResultJSON is one item's latest graded try (no text, no audio).
type homeworkResultJSON struct {
	Position int                  `json:"position"`
	Tries    int                  `json:"tries"`
	Band     *float64             `json:"band"`
	Criteria homeworkCriteriaJSON `json:"criteria"`
	Score    *float64             `json:"score"`
	Locked   bool                 `json:"locked"` // full grading was not available (plan limit)
	LastAt   *time.Time           `json:"lastAt"`
	Late     bool                 `json:"late"`
}

func toResultJSON(r service.HomeworkResult, due time.Time) homeworkResultJSON {
	crit := func(k string) *float64 {
		if v, ok := r.Criteria[k]; ok {
			return &v
		}
		return nil
	}
	return homeworkResultJSON{
		Position: r.Position, Tries: r.Tries, Band: r.Band, Score: r.Score, Locked: lockedBy(r.GradedBy),
		Criteria: homeworkCriteriaJSON{FC: crit("fc"), LR: crit("lr"), GRA: crit("gra"), P: crit("p")},
		LastAt:   utcPtr(r.LastAt), Late: r.LastAt != nil && r.LastAt.After(due),
	}
}

// lockedBy: full grading was not available for the latest try (over the learner's plan, or
// the class pool was the cause).
func lockedBy(gradedBy string) bool {
	return gradedBy == service.GradedByLocked || gradedBy == service.GradedByLockedPool || gradedBy == service.GradedByLockedDaily
}

// lockReason is why the learner's latest try has no full AI grading (learner view only):
// plan_limit, class_pool_empty, class_pool_daily, grading_failed; "" = graded.
func lockReason(gradedBy string) string {
	switch gradedBy {
	case service.GradedByLocked:
		return service.ReasonPlanLimit
	case service.GradedByLockedPool:
		return "class_pool_empty"
	case service.GradedByLockedDaily:
		return "class_pool_daily"
	case service.GradedByGradingFailed:
		return "grading_failed"
	}
	return ""
}

// memberHomeworkJSON is one member's homework as the teacher sees it. A member without
// consent v3: status "consent", nothing else (done 0, results []).
type memberHomeworkJSON struct {
	UserID  string               `json:"userId"`
	Email   string               `json:"email"`
	Status  string               `json:"status"`
	Done    int                  `json:"done"`
	Tries   int                  `json:"tries"`
	LastAt  *time.Time           `json:"lastAt"`
	Results []homeworkResultJSON `json:"results"`
}

type itemAverageJSON struct {
	Position int      `json:"position"`
	Band     *float64 `json:"band"`
	Score    *float64 `json:"score"`
	Count    int      `json:"count"`
}

type assignmentDetailJSON struct {
	Assignment assignmentJSON       `json:"assignment"`
	Items      []assignmentItemJSON `json:"items"`
	Members    []memberHomeworkJSON `json:"members"`
	Averages   []itemAverageJSON    `json:"averages"`
	MaxTries   int                  `json:"maxTries"`
	// HasAnswers: a learner stored a graded try (also one whose consent is not current), so
	// DELETE answers 409 assignment_has_results. Yes/no only: no name, no count.
	HasAnswers bool `json:"hasAnswers"`
}

func (h *HomeworkHandler) toDetailJSON(d *service.AssignmentDetail) assignmentDetailJSON {
	out := assignmentDetailJSON{
		Assignment: h.toAssignmentJSON(d.Assignment), Items: make([]assignmentItemJSON, 0, len(d.Items)),
		Members: make([]memberHomeworkJSON, 0, len(d.Members)), Averages: make([]itemAverageJSON, 0, len(d.Averages)),
		MaxTries: service.AssignmentMaxTries, HasAnswers: d.HasAnswers,
	}
	for _, it := range d.Items {
		out.Items = append(out.Items, toItemJSON(it))
	}
	for _, m := range d.Members {
		mj := memberHomeworkJSON{UserID: m.UserID.String(), Email: m.Email, Status: m.Status, Results: make([]homeworkResultJSON, 0, len(m.Results))}
		if m.Status != service.HomeworkConsent {
			mj.Done, mj.Tries, mj.LastAt = m.Done, m.Tries, utcPtr(m.LastAt)
			for _, r := range m.Results {
				mj.Results = append(mj.Results, toResultJSON(r, d.DueAt))
			}
		}
		out.Members = append(out.Members, mj)
	}
	for _, a := range d.Averages {
		out.Averages = append(out.Averages, itemAverageJSON{Position: a.Position, Band: a.Band, Score: a.Score, Count: a.Count})
	}
	return out
}

type learnerAssignmentJSON struct {
	ID             string     `json:"id"`
	ClassID        string     `json:"classId"`
	ClassName      string     `json:"className"`
	Kind           string     `json:"kind"`
	Title          string     `json:"title"`
	DueAt          time.Time  `json:"dueAt"`
	Closed         bool       `json:"closed"`
	ItemCount      int        `json:"itemCount"`
	DoneCount      int        `json:"doneCount"`
	LastAt         *time.Time `json:"lastAt"`
	Status         string     `json:"status"`
	ConsentCurrent bool       `json:"consentCurrent"`
}

func toLearnerAssignmentJSON(a service.LearnerAssignment) learnerAssignmentJSON {
	return learnerAssignmentJSON{
		ID: a.ID.String(), ClassID: a.ClassID.String(), ClassName: a.ClassName, Kind: a.Kind, Title: a.Title, DueAt: a.DueAt.UTC(),
		Closed: a.Closed, ItemCount: a.ItemCount, DoneCount: a.DoneCount, LastAt: utcPtr(a.LastAt), Status: a.Status, ConsentCurrent: a.ConsentCurrent,
	}
}

type learnerAssignmentListJSON struct {
	Assignments    []learnerAssignmentJSON `json:"assignments"`
	ConsentVersion string                  `json:"consentVersion"`
}

type learnerItemJSON struct {
	assignmentItemJSON
	Result    *homeworkResultJSON `json:"result"`
	TriesLeft int                 `json:"triesLeft"` // 0 when the assignment is closed
	// LockReason (learner only): why the latest try has no full AI grading (lockReason).
	LockReason string `json:"lockReason,omitempty"`
}

type learnerAssignmentDetailJSON struct {
	learnerAssignmentJSON
	Note           string            `json:"note"`
	TeacherEmail   string            `json:"teacherEmail"`
	QuestionSetID  *string           `json:"questionSetId"`
	SetTopic       string            `json:"setTopic"` // the IELTS set's topic ("" for word lists)
	Items          []learnerItemJSON `json:"items"`
	MaxTries       int               `json:"maxTries"`
	ConsentVersion string            `json:"consentVersion"`
}

type classPoolJSON struct {
	ClassID      string     `json:"classId"`
	ClassName    string     `json:"className"`
	TeacherEmail string     `json:"teacherEmail,omitempty"`
	Archived     bool       `json:"archived"`
	Members      int        `json:"members"`
	Seats        int        `json:"seats"`
	SeatsEndAt   *time.Time `json:"seatsEndAt"`
	GradingUsed  int        `json:"gradingUsed"`
	GradingLimit int        `json:"gradingLimit"`
	SpeechUsed   int        `json:"speechUsed"`
	SpeechLimit  int        `json:"speechLimit"`
	WithoutSeat  int        `json:"withoutSeat"`
	ResetsAt     time.Time  `json:"resetsAt"`
}

func toClassPoolJSON(p service.ClassPool) classPoolJSON {
	return classPoolJSON{
		ClassID: p.ClassID.String(), ClassName: p.ClassName, TeacherEmail: p.TeacherEmail, Archived: p.Archived, Members: p.Members,
		Seats: p.Seats, SeatsEndAt: utcPtr(p.SeatsEndAt), GradingUsed: p.GradingUsed, GradingLimit: p.GradingLimit,
		SpeechUsed: p.SpeechUsed, SpeechLimit: p.SpeechLimit, WithoutSeat: p.WithoutSeat, ResetsAt: p.PeriodResetsAt.UTC(),
	}
}

// seatPricesJSON: the price list the teacher and admin pages show (VND).
type seatPricesJSON struct {
	Month        int64 `json:"month"`
	ThreeMonths  int64 `json:"threeMonths"`
	Founding     int64 `json:"founding"`
	MinSeats     int   `json:"minSeats"`
	TrialSeats   int   `json:"trialSeats"`
	TrialDays    int   `json:"trialDays"`
	GradingUnits int   `json:"gradingUnits"`
	SpeechUnits  int   `json:"speechUnits"`
	DailyCap     int   `json:"dailyCap"`
}

func seatPrices() seatPricesJSON {
	return seatPricesJSON{
		Month: service.SeatPriceMonth, ThreeMonths: service.SeatPrice3Months, Founding: service.SeatPriceFounding, MinSeats: service.SeatMinPaid,
		TrialSeats: service.SeatTrialSeats, TrialDays: service.SeatTrialDays, GradingUnits: service.SeatGradingUnits,
		SpeechUnits: service.SeatSpeechUnits, DailyCap: service.PoolDailyAnswers,
	}
}

type teacherPoolJSON struct {
	Classes         []classPoolJSON `json:"classes"`
	TrialUsed       bool            `json:"trialUsed"`
	ActiveSeats     int             `json:"activeSeats"`
	Premium         bool            `json:"premium"`
	PremiumMinSeats int             `json:"premiumMinSeats"`
	Prices          seatPricesJSON  `json:"prices"`
}

type seatGrantJSON struct {
	ID           string     `json:"id"`
	ClassID      *string    `json:"classId"`
	ClassName    string     `json:"className"`
	TeacherID    string     `json:"teacherId"`
	TeacherEmail string     `json:"teacherEmail"`
	Seats        int        `json:"seats"`
	Source       string     `json:"source"`
	Months       int        `json:"months"`
	StartsAt     time.Time  `json:"startsAt"`
	EndsAt       time.Time  `json:"endsAt"`
	AmountVnd    *int64     `json:"amountVnd"`
	PaymentRef   string     `json:"paymentRef"`
	Reason       string     `json:"reason"`
	CanceledAt   *time.Time `json:"canceledAt"`
	CreatedAt    time.Time  `json:"createdAt"`
	Active       bool       `json:"active"`
}

func toSeatGrantJSON(g service.SeatGrant) seatGrantJSON {
	out := seatGrantJSON{
		ID: g.ID.String(), ClassName: g.ClassName, TeacherID: g.TeacherID.String(), TeacherEmail: g.TeacherEmail, Seats: g.Seats,
		Source: g.Source, Months: g.Months, StartsAt: g.StartsAt.UTC(), EndsAt: g.EndsAt.UTC(), AmountVnd: g.AmountVnd,
		PaymentRef: g.PaymentRef, Reason: g.Reason, CanceledAt: utcPtr(g.CanceledAt), CreatedAt: g.CreatedAt.UTC(),
	}
	now := time.Now()
	out.Active = g.CanceledAt == nil && g.ClassID != nil && !now.Before(g.StartsAt) && now.Before(g.EndsAt)
	if g.ClassID != nil {
		s := g.ClassID.String()
		out.ClassID = &s
	}
	return out
}

type adminSeatsJSON struct {
	Grants   []seatGrantJSON `json:"grants"`
	Pools    []classPoolJSON `json:"pools"`
	Total    int64           `json:"total"`
	Page     int             `json:"page"`
	PageSize int             `json:"pageSize"`
	Prices   seatPricesJSON  `json:"prices"`
}
