package middleware

import (
	"context"
	"errors"
	"fmt"
	"mime/multipart"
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
	ReservePool(ctx context.Context, t *service.HomeworkTicket, metric string) (*service.PoolReservation, service.PoolMiss, error)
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
	case errors.Is(err, service.ErrAssignmentTitle):
		return coded(http.StatusBadRequest, "assignment_title_invalid", i18n.MsgHwTitle)
	case errors.Is(err, service.ErrAssignmentTitleHidden):
		return coded(http.StatusBadRequest, "assignment_title_hidden", i18n.MsgHwTitleHidden)
	case errors.Is(err, service.ErrAssignmentTitleBlank):
		return coded(http.StatusBadRequest, "assignment_title_blank", i18n.MsgHwTitleBlank)
	case errors.Is(err, service.ErrAssignmentClassArchived):
		return coded(http.StatusConflict, "assignment_class_archived", i18n.MsgHwClassArchived)
	case errors.Is(err, service.ErrAssignmentReopenDue):
		return coded(http.StatusConflict, "assignment_reopen_due", i18n.MsgHwReopenDue)
	case errors.Is(err, service.ErrWordCount):
		return CodedError(http.StatusBadRequest, "word_count", fmt.Sprintf(i18n.T(lang, i18n.MsgWordCount), service.AssignmentMinWords, service.AssignmentMaxWords))
	case errors.As(err, &wu):
		return CodedError(http.StatusBadRequest, "word_unknown", fmt.Sprintf(i18n.T(lang, i18n.MsgWordUnknown), strings.Join(wu.Words, ", ")))
	}
	return nil
}

// MeterHomework is Meter (mock = MeterOrMock) for the routes that take homework answers. Without
// assignmentId it is exactly Meter / MeterOrMock. With it (wordRoute: the item must be a word,
// else the form's taskType):
//
//  1. the request is checked first (round-1 review: a refused request never costs anything):
//     assignmentId + position only from the multipart form (never the query string), an
//     audio file present and at most service.MaxAudioUploadBytes, a homework taskType;
//  2. the answer is checked and a try claimed (404/409/400 before anything is billed);
//  3. metric is taken from the class pool when the learner holds a seat, the pool has units
//     and the learner is under the pool's daily cap, else from the learner's own plan (429
//     over it; reason class_pool_* when the seat holder's pool was the cause). A mock-test
//     header is ignored for homework.
//
// After the handler: the unit (pool or plan) is kept ONLY when the handler called the paid
// provider (MarkProviderCall) and the call was billed (a result, or a 422 no speech: Azure
// answered); every other outcome (a refusal before the provider call, a provider failure)
// gives the unit AND the try back. A kept unit keeps the try and records a usage event, so
// usage events match the pool counter.
func (a *JWTAuth) MeterHomework(metric string, mock, wordRoute bool) echo.MiddlewareFunc {
	plain := a.meter(metric, mock)
	return func(next echo.HandlerFunc) echo.HandlerFunc {
		fallback := plain(next)
		return func(c echo.Context) error {
			if !strings.HasPrefix(c.Request().Header.Get(echo.HeaderContentType), echo.MIMEMultipartForm) {
				return fallback(c)
			}
			if c.QueryParam("assignmentId") != "" || c.QueryParam("position") != "" {
				return echo.NewHTTPError(http.StatusBadRequest, "assignmentId and position must be form fields")
			}
			form, err := c.MultipartForm()
			if err != nil {
				return fallback(c) // the handler answers the broken form (400) as today
			}
			raw := formValue(form, "assignmentId")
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
			pos, err := strconv.Atoi(formValue(form, "position"))
			if err != nil {
				return echo.NewHTTPError(http.StatusBadRequest, "invalid position")
			}
			taskType := service.TaskWord
			if !wordRoute {
				taskType = formValue(form, "taskType")
				if !homeworkTasks[taskType] {
					return echo.NewHTTPError(http.StatusBadRequest, "unknown taskType")
				}
			}
			if err := checkHomeworkAudio(form); err != nil {
				return err
			}
			if a.homework == nil {
				return HomeworkErrorResponse(c, service.ErrAssignmentNotFound)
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
				if !ProviderCalled(c) || outcome(c, err) == outcomeRefund {
					a.homework.ReleaseTry(ctx, t)
				}
				return err
			}
			pr, miss, err := a.homework.ReservePool(ctx, t, poolMetric(metric))
			if err != nil {
				a.homework.ReleaseTry(ctx, t)
				return ReserveErrorResponse(c, m, userID, err)
			}
			c.Set(ContextKeyHomeworkPoolMiss, miss)
			var r *service.Reservation
			if pr == nil {
				if r, err = m.Reserve(ctx, userID, metric); err != nil {
					a.homework.ReleaseTry(ctx, t)
					var qe *service.QuotaError
					if errors.As(err, &qe) && !qe.Cap && (miss == service.PoolEmpty || miss == service.PoolDailyCap) {
						return PoolQuotaErrorResponse(c, m, userID, qe, miss)
					}
					return ReserveErrorResponse(c, m, userID, err)
				}
			} else {
				c.Set(ContextKeyHomeworkPool, true)
			}
			err = next(c)
			oc := outcome(c, err)
			if !ProviderCalled(c) || oc == outcomeRefund {
				if pr != nil {
					a.homework.ReleasePool(ctx, pr)
				} else {
					m.Release(ctx, r)
				}
				a.homework.ReleaseTry(ctx, t)
				return err
			}
			// The provider answered and billed (a result, or no speech heard): keep the unit and
			// the try, and record what paid.
			covered := ""
			if pr != nil {
				covered = service.GradedByPool
			}
			a.homework.RecordUsage(ctx, t, metric, usageUnits(c, metric), covered)
			return err
		}
	}
}

// homeworkTasks are the task types of homework items on POST /pronunciation/attempts.
var homeworkTasks = map[string]bool{service.TaskPart1: true, service.TaskPart2: true, service.TaskPart3: true}

// formValue is a multipart form field (trimmed; "" when absent). Query parameters never count.
func formValue(form *multipart.Form, key string) string {
	if form == nil || len(form.Value[key]) == 0 {
		return ""
	}
	return strings.TrimSpace(form.Value[key][0])
}

// checkHomeworkAudio: exactly the checks the handler does on the audio file, before anything
// is claimed or billed.
func checkHomeworkAudio(form *multipart.Form) error {
	files := form.File["audio"]
	if len(files) == 0 || files[0].Size <= 0 {
		return echo.NewHTTPError(http.StatusBadRequest, "missing audio file")
	}
	if files[0].Size > service.MaxAudioUploadBytes {
		return echo.NewHTTPError(http.StatusRequestEntityTooLarge, "audio file too large")
	}
	return nil
}

// ContextKeyProviderCall is set by a homework handler right before it calls the paid provider.
const ContextKeyProviderCall = "homework_provider_call"

// ContextKeyHomeworkPoolMiss holds the service.PoolMiss of the answer's speech unit.
const ContextKeyHomeworkPoolMiss = "homework_pool_miss"

// MarkProviderCall records that the handler is about to call the paid provider (Azure): from
// here on a homework answer's unit is billed unless the provider fails.
func MarkProviderCall(c echo.Context) { c.Set(ContextKeyProviderCall, true) }

// ProviderCalled reports MarkProviderCall.
func ProviderCalled(c echo.Context) bool {
	v, _ := c.Get(ContextKeyProviderCall).(bool)
	return v
}

// HomeworkPoolMiss is why the class pool did not pay this answer's speech unit (PoolTaken
// when it did; PoolNoSeat outside homework).
func HomeworkPoolMiss(c echo.Context) service.PoolMiss {
	v, ok := c.Get(ContextKeyHomeworkPoolMiss).(service.PoolMiss)
	if !ok {
		return service.PoolNoSeat
	}
	return v
}

// Reasons of a homework answer the class pool could not pay (429 body reason, locked criteria).
const (
	ReasonClassPoolEmpty = "class_pool_empty"
	ReasonClassPoolDaily = "class_pool_daily"
)

// PoolQuotaErrorResponse is the 429 of a seat holder whose class pool is empty (or daily cap
// reached) and whose own plan is over too: the class is the cause, so no Premium upsell.
func PoolQuotaErrorResponse(c echo.Context, m Metering, userID uuid.UUID, qe *service.QuotaError, miss service.PoolMiss) *echo.HTTPError {
	if m != nil {
		uid := userID
		_ = m.Event(c.Request().Context(), &uid, service.EventQuotaExceeded, map[string]any{
			"metric": qe.Metric, "period": qe.Period, "plan": qe.Plan, "classPool": true,
		})
	}
	lang := RequestLang(c)
	reason, msg := ReasonClassPoolEmpty, i18n.T(lang, i18n.MsgHwPoolEmpty)
	if miss == service.PoolDailyCap {
		reason, msg = ReasonClassPoolDaily, fmt.Sprintf(i18n.T(lang, i18n.MsgHwPoolDaily), service.PoolDailySpeech)
	}
	return echo.NewHTTPError(http.StatusTooManyRequests, QuotaBody{
		Code: CodeQuotaExceeded, Message: msg, Metric: qe.Metric, Period: qe.Period, Limit: qe.Limit, Plan: qe.Plan,
		ResetsAt: qe.ResetsAt, Upgrade: false, Reason: reason,
	})
}

// poolMetric is the class pool metric that stands in for a learner metric.
func poolMetric(metric string) string {
	if metric == service.MetricGrading {
		return service.MetricClassGrading
	}
	return service.MetricClassSpeech
}
