package middleware

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"strconv"
	"strings"

	"github.com/google/uuid"
	"github.com/labstack/echo/v4"

	"englishapp/backend/internal/i18n"
	"englishapp/backend/internal/service"
)

// CLS-002: homework answers. POST /pronunciation/attempts and /pronunciation/word take the
// optional form fields assignmentId + position. MeterHomework checks them BEFORE any unit is
// taken (current member, assignment open, the answer matches the item, a graded try left),
// then bills the class pool first (learners holding a seat), else the learner's own plan.

// Context keys of a homework answer.
const (
	// ContextKeyHomework holds the *service.HomeworkTicket of a checked homework answer.
	ContextKeyHomework = "homework_ticket"
	// ContextKeyHomeworkPool is true when the class pool paid the speech unit.
	ContextKeyHomeworkPool = "homework_pool"
)

// Homework is what the meter needs for homework answers (service.HomeworkService).
type Homework interface {
	Claim(ctx context.Context, userID, assignmentID uuid.UUID, position int, taskType string) (*service.HomeworkTicket, error)
	ReleaseTry(ctx context.Context, t *service.HomeworkTicket)
	ReservePool(ctx context.Context, t *service.HomeworkTicket, metric string) (*service.PoolReservation, error)
	ReleasePool(ctx context.Context, r *service.PoolReservation)
	RecordUsage(ctx context.Context, t *service.HomeworkTicket, metric string, u service.UsageUnits, coveredBy string)
}

// SetHomework turns on homework answers in MeterHomework.
func (a *JWTAuth) SetHomework(h Homework) { a.homework = h }

// HomeworkTicket is the checked homework answer of this request, if any.
func HomeworkTicket(c echo.Context) (*service.HomeworkTicket, bool) {
	t, ok := c.Get(ContextKeyHomework).(*service.HomeworkTicket)
	return t, ok && t != nil
}

// HomeworkPooled reports that the class pool paid this answer's speech unit.
func HomeworkPooled(c echo.Context) bool {
	v, _ := c.Get(ContextKeyHomeworkPool).(bool)
	return v
}

// HomeworkErrorResponse maps the homework errors to {code, message} answers.
func HomeworkErrorResponse(c echo.Context, err error) error {
	lang := RequestLang(c)
	coded := func(status int, code, key string) error { return CodedError(status, code, i18n.T(lang, key)) }
	var wu *service.WordUnknownError
	switch {
	case errors.Is(err, service.ErrAssignmentNotFound):
		return coded(http.StatusNotFound, "assignment_not_found", i18n.MsgHwNotFound)
	case errors.Is(err, service.ErrAssignmentClosed):
		return coded(http.StatusConflict, "assignment_closed", i18n.MsgHwClosed)
	case errors.Is(err, service.ErrAssignmentItemMismatch):
		return coded(http.StatusBadRequest, "assignment_item_mismatch", i18n.MsgHwItemMismatch)
	case errors.Is(err, service.ErrAssignmentNoTries):
		return CodedError(http.StatusConflict, "assignment_no_tries", fmt.Sprintf(i18n.T(lang, i18n.MsgHwNoTries), service.AssignmentMaxTries))
	case errors.Is(err, service.ErrAssignmentTooMany):
		return CodedError(http.StatusConflict, "assignment_too_many", fmt.Sprintf(i18n.T(lang, i18n.MsgHwTooMany), service.AssignmentMaxOpen, service.AssignmentMaxPerDay))
	case errors.Is(err, service.ErrAssignmentHasResults):
		return coded(http.StatusConflict, "assignment_has_results", i18n.MsgHwHasResults)
	case errors.Is(err, service.ErrAssignmentInvalid):
		return coded(http.StatusBadRequest, "assignment_invalid", i18n.MsgHwInvalid)
	case errors.Is(err, service.ErrAssignmentNote):
		return coded(http.StatusBadRequest, "assignment_note", i18n.MsgHwNote)
	case errors.Is(err, service.ErrAssignmentDue):
		return coded(http.StatusBadRequest, "assignment_due", i18n.MsgHwDue)
	case errors.Is(err, service.ErrWordCount):
		return CodedError(http.StatusBadRequest, "word_count", fmt.Sprintf(i18n.T(lang, i18n.MsgWordCount), service.AssignmentMinWords, service.AssignmentMaxWords))
	case errors.As(err, &wu):
		return CodedError(http.StatusBadRequest, "word_unknown", fmt.Sprintf(i18n.T(lang, i18n.MsgWordUnknown), strings.Join(wu.Words, ", ")))
	}
	return nil
}

// MeterHomework is Meter (mock = MeterOrMock) for the routes that take homework answers. Without
// assignmentId it is exactly Meter / MeterOrMock. With it (wordRoute: the item must be a word,
// else the form's taskType): the answer is checked and a try claimed first (404/409/400 before
// anything is billed), then metric is taken from the class pool when the learner holds a seat
// and the pool has units, else from the learner's plan (429 over it, as today). A mock-test
// header is ignored for homework. A failed call gives the try back; a provider failure also
// gives the unit back (pool or plan).
func (a *JWTAuth) MeterHomework(metric string, mock, wordRoute bool) echo.MiddlewareFunc {
	plain := a.meter(metric, mock)
	return func(next echo.HandlerFunc) echo.HandlerFunc {
		fallback := plain(next)
		return func(c echo.Context) error {
			raw := ""
			if strings.HasPrefix(c.Request().Header.Get(echo.HeaderContentType), echo.MIMEMultipartForm) {
				raw = strings.TrimSpace(c.FormValue("assignmentId"))
			}
			if raw == "" {
				return fallback(c)
			}
			userID, ok := c.Get(ContextKeyUserID).(uuid.UUID)
			if !ok {
				return echo.NewHTTPError(http.StatusUnauthorized, "not authenticated")
			}
			aid, err := uuid.Parse(raw)
			if err != nil {
				return echo.NewHTTPError(http.StatusBadRequest, "invalid assignmentId")
			}
			pos, err := strconv.Atoi(strings.TrimSpace(c.FormValue("position")))
			if err != nil {
				return echo.NewHTTPError(http.StatusBadRequest, "invalid position")
			}
			if a.homework == nil {
				return HomeworkErrorResponse(c, service.ErrAssignmentNotFound)
			}
			taskType := service.TaskWord
			if !wordRoute {
				taskType = strings.TrimSpace(c.FormValue("taskType"))
			}
			ctx := c.Request().Context()
			t, err := a.homework.Claim(ctx, userID, aid, pos, taskType)
			if err != nil {
				if r := HomeworkErrorResponse(c, err); r != nil {
					return r
				}
				return echo.NewHTTPError(http.StatusInternalServerError, "failed to check the assignment").SetInternal(err)
			}
			c.Set(ContextKeyHomework, t)
			m := a.metering
			if m == nil {
				err := next(c)
				if err != nil || c.Response().Status >= http.StatusBadRequest {
					a.homework.ReleaseTry(ctx, t)
				}
				return err
			}
			pr, err := a.homework.ReservePool(ctx, t, poolMetric(metric))
			if err != nil {
				a.homework.ReleaseTry(ctx, t)
				return ReserveErrorResponse(c, m, userID, err)
			}
			var r *service.Reservation
			if pr == nil {
				if r, err = m.Reserve(ctx, userID, metric); err != nil {
					a.homework.ReleaseTry(ctx, t)
					return ReserveErrorResponse(c, m, userID, err)
				}
			} else {
				c.Set(ContextKeyHomeworkPool, true)
			}
			err = next(c)
			switch outcome(c, err) {
			case outcomeRefund:
				if pr != nil {
					a.homework.ReleasePool(ctx, pr)
				} else {
					m.Release(ctx, r)
				}
			case outcomeBilled:
				covered := ""
				if pr != nil {
					covered = service.GradedByPool
				}
				a.homework.RecordUsage(ctx, t, metric, usageUnits(c, metric), covered)
			}
			if err != nil || c.Response().Status >= http.StatusBadRequest {
				a.homework.ReleaseTry(ctx, t)
			}
			return err
		}
	}
}

// poolMetric is the class pool metric that stands in for a learner metric.
func poolMetric(metric string) string {
	if metric == service.MetricGrading {
		return service.MetricClassGrading
	}
	return service.MetricClassSpeech
}
