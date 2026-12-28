package handler

import (
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/labstack/echo/v4"

	"englishapp/backend/internal/i18n"
	"englishapp/backend/internal/middleware"
	"englishapp/backend/internal/rbac"
	"englishapp/backend/internal/service"
)

// HomeworkHandler is the class assignments and class seats API (CLS-002 A1 + A2).
//   - /api/teacher/...: RequireAuth + Perm(classes.manage) (results: class.progress.read);
//     every query filters by teacher_id = the signed-in user (another teacher's class: 404).
//   - /api/assignments/*: the learner's homework, current members only (else 404).
//   - /api/admin/seats, /api/admin/classes/:id/seats: seats and pools (admin.billing.read /
//     admin.users.grant; money needs admin.billing.write, checked in the service).
//
// Homework answers themselves go through POST /api/pronunciation/attempts and /word
// (assignmentId + position; middleware.MeterHomework).
type HomeworkHandler struct {
	svc *service.HomeworkService
}

func NewHomeworkHandler(svc *service.HomeworkService) *HomeworkHandler {
	return &HomeworkHandler{svc: svc}
}

func (h *HomeworkHandler) Routes(api *echo.Group, mw RouteMiddleware) {
	guard := func(p rbac.Permission) []echo.MiddlewareFunc {
		return []echo.MiddlewareFunc{mw.RequireAuth, mw.Perm(p)}
	}
	t := api.Group("/teacher")
	t.GET("/question-sets", h.QuestionSets, guard(rbac.ClassesManage)...)
	t.POST("/word-lists/check", h.CheckWords, guard(rbac.ClassesManage)...)
	t.GET("/pool", h.Pool, guard(rbac.ClassesManage)...)
	t.GET("/classes/:id/assignments", h.List, guard(rbac.ClassesManage)...)
	t.POST("/classes/:id/assignments", h.Create, guard(rbac.ClassesManage)...)
	t.GET("/classes/:id/assignments/:aid", h.Get, guard(rbac.ClassProgressRead)...)
	t.PATCH("/classes/:id/assignments/:aid", h.Update, guard(rbac.ClassesManage)...)
	t.DELETE("/classes/:id/assignments/:aid", h.Delete, guard(rbac.ClassesManage)...)

	api.GET("/assignments", h.MyList, mw.RequireAuth)
	api.GET("/assignments/:id", h.MyGet, mw.RequireAuth)
	api.POST("/classes/:id/consent", h.Reconsent, mw.RequireAuth)

	api.GET("/admin/seats", h.AdminSeats, guard(rbac.BillingRead)...)
	api.POST("/admin/classes/:id/seats", h.GrantSeats, guard(rbac.UsersGrant)...)
	api.POST("/admin/seats/:id/cancel", h.CancelSeats, guard(rbac.BillingWrite)...)
}

// homeworkErr maps the homework, class and seat errors to {code, message} answers.
func homeworkErr(c echo.Context, err error, what string) error {
	if r := middleware.HomeworkErrorResponse(c, err); r != nil {
		return r
	}
	lang := middleware.RequestLang(c)
	coded := func(status int, code, key string) error {
		return middleware.CodedError(status, code, i18n.T(lang, key))
	}
	var sa *service.SeatAmountError
	switch {
	case errors.As(err, &sa):
		return middleware.CodedError(http.StatusConflict, "seat_amount", fmt.Sprintf(i18n.T(lang, i18n.MsgSeatAmount), sa.Want))
	case errors.Is(err, service.ErrSeatInvalid):
		return coded(http.StatusBadRequest, "seat_invalid", i18n.MsgSeatInvalid)
	case errors.Is(err, service.ErrSeatTrialUsed):
		return coded(http.StatusConflict, "seat_trial_used", i18n.MsgSeatTrialUsed)
	case errors.Is(err, service.ErrSeatFoundingClosed):
		return coded(http.StatusConflict, "seat_founding_closed", i18n.MsgSeatFoundingClosed)
	case errors.Is(err, service.ErrSeatNotTeacher):
		return coded(http.StatusConflict, "seat_not_teacher", i18n.MsgSeatNotTeacher)
	case errors.Is(err, service.ErrSeatNotFound):
		return coded(http.StatusNotFound, "seat_not_found", i18n.MsgSeatNotFound)
	}
	return classErr(c, err, what)
}

func assignmentID(c echo.Context) (uuid.UUID, error) {
	id, err := uuid.Parse(c.Param("aid"))
	if err != nil {
		return uuid.UUID{}, echo.NewHTTPError(http.StatusBadRequest, "invalid assignment id")
	}
	return id, nil
}

// --- teacher ---

// QuestionSets: GET /teacher/question-sets?part=part1|part23&q=&classId= → the shared bank.
func (h *HomeworkHandler) QuestionSets(c echo.Context) error {
	a, err := actor(c)
	if err != nil {
		return err
	}
	q := c.QueryParam("q")
	if len(q) > 100 {
		return echo.NewHTTPError(http.StatusBadRequest, "search is too long")
	}
	var classID *uuid.UUID
	if raw := c.QueryParam("classId"); raw != "" {
		id, err := uuid.Parse(raw)
		if err != nil {
			return echo.NewHTTPError(http.StatusBadRequest, "invalid classId")
		}
		classID = &id
	}
	sets, err := h.svc.QuestionSets(c.Request().Context(), a, c.QueryParam("part"), q, classID)
	if err != nil {
		return homeworkErr(c, err, "list question sets")
	}
	out := teacherQuestionSetListJSON{Sets: make([]teacherQuestionSetJSON, 0, len(sets))}
	for _, s := range sets {
		out.Sets = append(out.Sets, teacherQuestionSetJSON{
			ID: s.ID.String(), Kind: s.Kind, Topic: s.Topic, Prompt: s.Prompt, Points: s.Points, Questions: s.Questions, Source: s.Source, Used: s.Used,
		})
	}
	return c.JSON(http.StatusOK, out)
}

type wordCheckRequest struct {
	Words []string `json:"words" validate:"max=200,dive,max=100"`
	Text  string   `json:"text" validate:"max=4000"`
}

// CheckWords: POST /teacher/word-lists/check {"words":[...]} or {"text":"a, b\nc"}.
func (h *HomeworkHandler) CheckWords(c echo.Context) error {
	if _, err := actor(c); err != nil {
		return err
	}
	var req wordCheckRequest
	if err := bindValid(c, &req, "invalid request body", "invalid word list"); err != nil {
		return err
	}
	words := append(req.Words, service.SplitWords(req.Text)...)
	checks := service.CheckWords(words)
	out := wordCheckListJSON{Words: make([]wordCheckJSON, 0, len(checks)), Min: service.AssignmentMinWords, Max: service.AssignmentMaxWords}
	for _, w := range checks {
		out.Words = append(out.Words, wordCheckJSON{Input: w.Input, Word: w.Word, Status: w.Status})
		if w.Status == "known" {
			out.Known++
		}
	}
	return c.JSON(http.StatusOK, out)
}

// List: GET /teacher/classes/:id/assignments → assignments with counts + the class pool.
func (h *HomeworkHandler) List(c echo.Context) error {
	a, err := actor(c)
	if err != nil {
		return err
	}
	id, err := pathID(c)
	if err != nil {
		return err
	}
	ctx := c.Request().Context()
	rows, members, err := h.svc.List(ctx, a, id)
	if err != nil {
		return homeworkErr(c, err, "list assignments")
	}
	out := assignmentListJSON{Assignments: make([]assignmentSummaryJSON, 0, len(rows)), Members: members}
	for _, r := range rows {
		out.Assignments = append(out.Assignments, assignmentSummaryJSON{
			assignmentJSON: h.toAssignmentJSON(r.Assignment), Members: r.Members, Consented: r.Consented,
			Done: r.Done, Late: r.Late, InProgress: r.InProgress, AvgBand: r.AvgBand,
		})
	}
	pool, err := h.svc.Pool(ctx, a)
	if err != nil {
		return homeworkErr(c, err, "load the class pool")
	}
	for _, p := range pool.Classes {
		if p.ClassID == id {
			pj := toClassPoolJSON(p)
			out.Pool = &pj
		}
	}
	return c.JSON(http.StatusOK, out)
}

type assignmentCreateRequest struct {
	Kind          string     `json:"kind" validate:"max=20"`
	QuestionSetID *string    `json:"questionSetId" validate:"omitempty,max=40"`
	Words         []string   `json:"words" validate:"max=60,dive,max=100"`
	Title         string     `json:"title" validate:"max=400"`
	Note          string     `json:"note" validate:"max=4000"`
	DueAt         *time.Time `json:"dueAt"`
}

// Create: POST /teacher/classes/:id/assignments.
func (h *HomeworkHandler) Create(c echo.Context) error {
	a, err := actor(c)
	if err != nil {
		return err
	}
	id, err := pathID(c)
	if err != nil {
		return err
	}
	var req assignmentCreateRequest
	if err := bindValid(c, &req, "invalid request body", "invalid assignment"); err != nil {
		return err
	}
	in := service.AssignmentInput{Kind: req.Kind, Words: req.Words, Title: req.Title, Note: req.Note, DueAt: req.DueAt}
	if req.QuestionSetID != nil && *req.QuestionSetID != "" {
		sid, err := uuid.Parse(*req.QuestionSetID)
		if err != nil {
			return homeworkErr(c, service.ErrAssignmentInvalid, "create assignment")
		}
		in.QuestionSetID = &sid
	}
	d, err := h.svc.Create(c.Request().Context(), a, id, in)
	if err != nil {
		return homeworkErr(c, err, "create assignment")
	}
	return c.JSON(http.StatusCreated, h.toDetailJSON(d))
}

// Get: GET /teacher/classes/:id/assignments/:aid → items + per member status and results.
func (h *HomeworkHandler) Get(c echo.Context) error {
	a, err := actor(c)
	if err != nil {
		return err
	}
	id, err := pathID(c)
	if err != nil {
		return err
	}
	aid, err := assignmentID(c)
	if err != nil {
		return err
	}
	d, err := h.svc.Get(c.Request().Context(), a, id, aid)
	if err != nil {
		return homeworkErr(c, err, "load assignment")
	}
	return c.JSON(http.StatusOK, h.toDetailJSON(d))
}

type assignmentUpdateRequest struct {
	Title  *string    `json:"title" validate:"omitempty,max=400"`
	Note   *string    `json:"note" validate:"omitempty,max=4000"`
	DueAt  *time.Time `json:"dueAt"`
	Closed *bool      `json:"closed"`
}

// Update: PATCH /teacher/classes/:id/assignments/:aid {title?, note?, dueAt?, closed?}.
func (h *HomeworkHandler) Update(c echo.Context) error {
	a, err := actor(c)
	if err != nil {
		return err
	}
	id, err := pathID(c)
	if err != nil {
		return err
	}
	aid, err := assignmentID(c)
	if err != nil {
		return err
	}
	var req assignmentUpdateRequest
	if err := bindValid(c, &req, "invalid request body", "invalid assignment"); err != nil {
		return err
	}
	d, err := h.svc.Update(c.Request().Context(), a, id, aid, service.AssignmentUpdate{Title: req.Title, Note: req.Note, DueAt: req.DueAt, Closed: req.Closed})
	if err != nil {
		return homeworkErr(c, err, "update assignment")
	}
	return c.JSON(http.StatusOK, h.toDetailJSON(d))
}

// Delete: DELETE /teacher/classes/:id/assignments/:aid (409 assignment_has_results).
func (h *HomeworkHandler) Delete(c echo.Context) error {
	a, err := actor(c)
	if err != nil {
		return err
	}
	id, err := pathID(c)
	if err != nil {
		return err
	}
	aid, err := assignmentID(c)
	if err != nil {
		return err
	}
	if err := h.svc.Delete(c.Request().Context(), a, id, aid); err != nil {
		return homeworkErr(c, err, "delete assignment")
	}
	return c.NoContent(http.StatusNoContent)
}

// Pool: GET /teacher/pool → own classes with seats and this month's pool use.
func (h *HomeworkHandler) Pool(c echo.Context) error {
	a, err := actor(c)
	if err != nil {
		return err
	}
	p, err := h.svc.Pool(c.Request().Context(), a)
	if err != nil {
		return homeworkErr(c, err, "load the class pool")
	}
	out := teacherPoolJSON{Classes: make([]classPoolJSON, 0, len(p.Classes)), TrialUsed: p.TrialUsed, ActiveSeats: p.ActiveSeats, Premium: p.Premium, PremiumMinSeats: service.SeatPremiumMin, Prices: seatPrices()}
	for _, cp := range p.Classes {
		out.Classes = append(out.Classes, toClassPoolJSON(cp))
	}
	return c.JSON(http.StatusOK, out)
}

// --- learner ---

// MyList: GET /assignments?status=open|done|all.
func (h *HomeworkHandler) MyList(c echo.Context) error {
	uid, err := requireUserID(c)
	if err != nil {
		return err
	}
	status := c.QueryParam("status")
	if status != "" && status != "open" && status != "done" && status != "all" {
		return echo.NewHTTPError(http.StatusBadRequest, "invalid status")
	}
	rows, err := h.svc.MyAssignments(c.Request().Context(), uid)
	if err != nil {
		return homeworkErr(c, err, "list your homework")
	}
	out := learnerAssignmentListJSON{Assignments: make([]learnerAssignmentJSON, 0, len(rows)), ConsentVersion: service.ClassConsentVersion}
	for _, r := range rows {
		if (status == "open" && !r.Open()) || (status == "done" && r.Open()) {
			continue
		}
		out.Assignments = append(out.Assignments, toLearnerAssignmentJSON(r))
	}
	return c.JSON(http.StatusOK, out)
}

// MyGet: GET /assignments/:id → the assignment with the learner's own results.
func (h *HomeworkHandler) MyGet(c echo.Context) error {
	uid, err := requireUserID(c)
	if err != nil {
		return err
	}
	id, err := pathID(c)
	if err != nil {
		return err
	}
	d, err := h.svc.MyAssignment(c.Request().Context(), uid, id)
	if err != nil {
		return homeworkErr(c, err, "load the assignment")
	}
	out := learnerAssignmentDetailJSON{
		learnerAssignmentJSON: toLearnerAssignmentJSON(d.LearnerAssignment), Note: d.Note, TeacherEmail: d.TeacherEmail, SetTopic: d.SetTopic,
		Items: make([]learnerItemJSON, 0, len(d.Items)), MaxTries: service.AssignmentMaxTries, ConsentVersion: service.ClassConsentVersion,
	}
	if d.QuestionSetID != nil {
		s := d.QuestionSetID.String()
		out.QuestionSetID = &s
	}
	for _, it := range d.Items {
		li := learnerItemJSON{assignmentItemJSON: toItemJSON(it.AssignmentItem), TriesLeft: max(0, service.AssignmentMaxTries-it.Tries)}
		if it.Result != nil {
			r := toResultJSON(*it.Result, d.DueAt)
			li.Result = &r
			li.LockReason = lockReason(it.Result.GradedBy)
		}
		if d.Closed {
			li.TriesLeft = 0 // a closed assignment takes no answers
		}
		out.Items = append(out.Items, li)
	}
	return c.JSON(http.StatusOK, out)
}

type consentRequest struct {
	ConsentVersion string `json:"consentVersion" validate:"max=40"`
}

// Reconsent: POST /classes/:id/consent {"consentVersion"} → agree to the current consent text
// as a member (v2 → v3: the teacher then sees homework results).
func (h *HomeworkHandler) Reconsent(c echo.Context) error {
	uid, err := requireUserID(c)
	if err != nil {
		return err
	}
	id, err := pathID(c)
	if err != nil {
		return err
	}
	var req consentRequest
	if err := bindValid(c, &req, "invalid request body", "invalid consent"); err != nil {
		return err
	}
	if err := h.svc.Reconsent(c.Request().Context(), uid, id, req.ConsentVersion, c.RealIP()); err != nil {
		return homeworkErr(c, err, "store the consent")
	}
	return c.NoContent(http.StatusNoContent)
}

// --- admin ---

// AdminSeats: GET /admin/seats?q=&page=&pageSize= → grants, pools, prices.
func (h *HomeworkHandler) AdminSeats(c echo.Context) error {
	q := c.QueryParam("q")
	if len(q) > 254 {
		return echo.NewHTTPError(http.StatusBadRequest, "search is too long")
	}
	limit, offset, page, size := service.Page(queryInt(c, "page"), queryInt(c, "pageSize"))
	grants, total, pools, err := h.svc.AdminSeats(c.Request().Context(), q, limit, offset)
	if err != nil {
		return homeworkErr(c, err, "list seats")
	}
	out := adminSeatsJSON{Grants: make([]seatGrantJSON, 0, len(grants)), Pools: make([]classPoolJSON, 0, len(pools)), Total: total, Page: page, PageSize: size, Prices: seatPrices()}
	for _, g := range grants {
		out.Grants = append(out.Grants, toSeatGrantJSON(g))
	}
	for _, p := range pools {
		out.Pools = append(out.Pools, toClassPoolJSON(p))
	}
	return c.JSON(http.StatusOK, out)
}

type seatGrantRequest struct {
	Seats      int    `json:"seats"`
	Months     int    `json:"months"`
	Source     string `json:"source" validate:"max=20"`
	AmountVnd  *int64 `json:"amountVnd"`
	PaymentRef string `json:"paymentRef" validate:"max=200"`
	Reason     string `json:"reason" validate:"max=1000"`
}

// GrantSeats: POST /admin/classes/:id/seats {seats, months, source, amountVnd?, paymentRef?, reason?}.
func (h *HomeworkHandler) GrantSeats(c echo.Context) error {
	a, err := actor(c)
	if err != nil {
		return err
	}
	id, err := pathID(c)
	if err != nil {
		return err
	}
	var req seatGrantRequest
	if err := bindValid(c, &req, "invalid request body", "invalid seat grant"); err != nil {
		return err
	}
	g, err := h.svc.GrantSeats(c.Request().Context(), a, id, service.SeatGrantInput{
		Seats: req.Seats, Months: req.Months, Source: strings.TrimSpace(req.Source), AmountVnd: req.AmountVnd, PaymentRef: req.PaymentRef, Reason: req.Reason,
	})
	if err != nil {
		return homeworkErr(c, err, "grant seats")
	}
	return c.JSON(http.StatusCreated, toSeatGrantJSON(*g))
}

type seatCancelRequest struct {
	Reason string `json:"reason" validate:"max=1000"`
}

// CancelSeats: POST /admin/seats/:id/cancel {reason}.
func (h *HomeworkHandler) CancelSeats(c echo.Context) error {
	a, err := actor(c)
	if err != nil {
		return err
	}
	id, err := pathID(c)
	if err != nil {
		return err
	}
	var req seatCancelRequest
	if err := bindValid(c, &req, "invalid request body", "invalid reason"); err != nil {
		return err
	}
	g, err := h.svc.CancelSeats(c.Request().Context(), a, id, req.Reason)
	if err != nil {
		return homeworkErr(c, err, "cancel seats")
	}
	return c.JSON(http.StatusOK, toSeatGrantJSON(*g))
}
