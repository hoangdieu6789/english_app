package middleware

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/labstack/echo/v4"

	"englishapp/backend/internal/i18n"
	"englishapp/backend/internal/service"
)

// SUB-001 P2 metering: Meter(metric) replaces the in-memory AIQuota (CODE-29). The counts
// live in Postgres (service.EntitlementService), per plan, metric and UTC day/month.

// Context keys set by the meter for handlers.
const (
	// ContextKeyMockSession holds the uuid.UUID of the mock test that covers this call.
	ContextKeyMockSession = "mock_session"
	// ContextKeyUsageUnits: a handler may set a service.UsageUnits (e.g. seconds of audio)
	// for the cost estimate; else service.DefaultUnits(metric) is recorded.
	ContextKeyUsageUnits = "usage_units"
	// HeaderMockTest names the running mock test on its answers and follow-ups.
	HeaderMockTest = "X-Mock-Test-Id"
	// CodeQuotaExceeded is the code of a 429 over a plan limit.
	CodeQuotaExceeded = "quota_exceeded"
	// CodeMeteringUnavailable: the usage store failed; the AI call is refused (fail closed).
	CodeMeteringUnavailable = "metering_unavailable"
)

// Metering is what the meter needs (service.EntitlementService).
type Metering interface {
	Reserve(ctx context.Context, userID uuid.UUID, metric string) (*service.Reservation, error)
	Release(ctx context.Context, r *service.Reservation)
	UseMock(ctx context.Context, userID, sessionID uuid.UUID) (bool, error)
	ReleaseMock(ctx context.Context, userID, sessionID uuid.UUID)
	RecordUsage(ctx context.Context, userID uuid.UUID, metric string, u service.UsageUnits, coveredBy string)
	Event(ctx context.Context, userID *uuid.UUID, name string, props map[string]any) error
}

// QuotaBody is the 429 body over a limit: {code, message} like every coded error, plus what
// the paywall dialog needs. upgrade is true when a higher plan has more.
type QuotaBody struct {
	Code     string     `json:"code"`
	Message  string     `json:"message"`
	Metric   string     `json:"metric"`
	Period   string     `json:"period"`
	Limit    int        `json:"limit"`
	Plan     string     `json:"plan"`
	ResetsAt *time.Time `json:"resetsAt"`
	Upgrade  bool       `json:"upgrade"`
	// Cap: the daily AI limit for every account (AI_DAILY_LIMIT_PER_USER) refused it, not the
	// plan: no plan has more, the paywall names that limit.
	Cap bool `json:"cap"`
	// Reason (homework, CLS-002): class_pool_empty / class_pool_daily when the learner holds a
	// class seat and the class pool was the cause (no upgrade offer then).
	Reason string `json:"reason,omitempty"`
}

// SetMetering turns on Meter. Without it the meter lets every call through (as the old
// AIQuota did without a limit); cmd/api always sets it.
func (a *JWTAuth) SetMetering(m Metering) { a.metering = m }

// Metering returns the configured metering (nil = none).
func (a *JWTAuth) MeteringService() Metering { return a.metering }

// QuotaMessage is the learner-facing text of a QuotaError in lang.
func QuotaMessage(lang string, qe *service.QuotaError) string {
	if qe.Cap {
		return fmt.Sprintf(i18n.T(lang, i18n.MsgQuotaCap), qe.Limit)
	}
	feature := i18n.T(lang, "feature_"+qe.Metric)
	switch qe.Period {
	case service.PeriodMonth:
		return fmt.Sprintf(i18n.T(lang, i18n.MsgQuotaMonth), qe.Limit, feature)
	case service.PeriodTotal:
		return fmt.Sprintf(i18n.T(lang, i18n.MsgQuotaTotal), qe.Limit, feature)
	}
	return fmt.Sprintf(i18n.T(lang, i18n.MsgQuotaDay), qe.Limit, feature)
}

// QuotaErrorResponse is the 429 for a QuotaError (and records a quota_exceeded event).
func QuotaErrorResponse(c echo.Context, m Metering, userID uuid.UUID, qe *service.QuotaError) *echo.HTTPError {
	if m != nil {
		uid := userID
		_ = m.Event(c.Request().Context(), &uid, service.EventQuotaExceeded, map[string]any{
			"metric": qe.Metric, "period": qe.Period, "plan": qe.Plan,
		})
	}
	return echo.NewHTTPError(http.StatusTooManyRequests, QuotaBody{
		Code: CodeQuotaExceeded, Message: QuotaMessage(RequestLang(c), qe), Metric: qe.Metric, Period: qe.Period,
		Limit: qe.Limit, Plan: qe.Plan, ResetsAt: qe.ResetsAt, Upgrade: qe.Plan != service.PlanPremium && !qe.Cap, Cap: qe.Cap,
	})
}

// Meter is route middleware for a metered route; put it after RequireAuth. It takes one unit
// of metric (429 quota_exceeded over the plan's limit), runs the handler and gives the unit
// back when the handler failed (an error or a 4xx/5xx answer): failed calls don't count.
func (a *JWTAuth) Meter(metric string) echo.MiddlewareFunc { return a.meter(metric, false) }

// MeterOrMock is Meter for the calls a running mock test covers (its answers and follow-ups):
// with the X-Mock-Test-Id header of the user's running mock test the call takes one use of
// that test instead of a unit of metric (the test reserved its mock_tests unit at the start).
// Without the header, or with an expired/used-up/foreign test, it is Meter(metric).
func (a *JWTAuth) MeterOrMock(metric string) echo.MiddlewareFunc { return a.meter(metric, true) }

func (a *JWTAuth) meter(metric string, mock bool) echo.MiddlewareFunc {
	return func(next echo.HandlerFunc) echo.HandlerFunc {
		return func(c echo.Context) error {
			m := a.metering
			if m == nil {
				return next(c)
			}
			userID, ok := c.Get(ContextKeyUserID).(uuid.UUID)
			if !ok {
				return echo.NewHTTPError(http.StatusUnauthorized, "not authenticated")
			}
			ctx := c.Request().Context()
			if mock && mockCovers(c) {
				if raw := c.Request().Header.Get(HeaderMockTest); raw != "" {
					if sid, err := uuid.Parse(raw); err == nil {
						used, err := m.UseMock(ctx, userID, sid)
						var qe *service.QuotaError
						if errors.As(err, &qe) { // the AI kill switch also counts mock-test calls
							return ReserveErrorResponse(c, m, userID, err)
						}
						if err == nil && used {
							c.Set(ContextKeyMockSession, sid)
							err := next(c)
							switch outcome(c, err) {
							case outcomeRefund:
								m.ReleaseMock(ctx, userID, sid)
							case outcomeBilled:
								m.RecordUsage(ctx, userID, metric, usageUnits(c, metric), "mock_test")
							}
							return err
						}
					}
				}
			}
			r, err := m.Reserve(ctx, userID, metric)
			if err != nil {
				return ReserveErrorResponse(c, m, userID, err)
			}
			err = next(c)
			switch outcome(c, err) {
			case outcomeRefund:
				m.Release(ctx, r)
			case outcomeBilled:
				m.RecordUsage(ctx, userID, metric, usageUnits(c, metric), "")
			}
			return err
		}
	}
}

// ReserveErrorResponse is the answer for a refused reservation: 429 quota_exceeded over a
// limit, 403 account_disabled for a disabled account, else 503 metering_unavailable (the
// usage store failed: fail closed, AI calls cost money).
func ReserveErrorResponse(c echo.Context, m Metering, userID uuid.UUID, err error) error {
	var qe *service.QuotaError
	switch {
	case errors.As(err, &qe):
		return QuotaErrorResponse(c, m, userID, qe)
	case errors.Is(err, service.ErrAccountDisabled):
		return CodedError(http.StatusForbidden, CodeAccountDisabled, i18n.T(RequestLang(c), i18n.MsgAccountDisabled))
	}
	return echo.NewHTTPError(http.StatusServiceUnavailable, ErrorBody{
		Code: CodeMeteringUnavailable, Message: i18n.T(RequestLang(c), i18n.MsgScoringFailed),
	}).SetInternal(err)
}

// mockCovers: a mock test covers the follow-up route (JSON) and IELTS answers (multipart
// with an IELTS taskType); a shadowing drill sent with the header is metered normally.
func mockCovers(c echo.Context) bool {
	if !strings.HasPrefix(c.Request().Header.Get(echo.HeaderContentType), echo.MIMEMultipartForm) {
		return true
	}
	return service.MockCoveredTasks[strings.TrimSpace(c.FormValue("taskType"))]
}

type callOutcome int

const (
	outcomeBilled callOutcome = iota // the call went through: count it, record the units
	outcomeRefund                    // the provider failed: give the unit back
	outcomeKept                      // failed after (or without) a billed call: keep the unit
)

// outcome decides what a finished call costs the learner (SUB-001 P2 review): only a typed
// provider failure (service.ErrUpstream, request not canceled) gives the unit back. An
// answer Azure heard as silence (422) was billed; a client that went away after the
// provider answered keeps nothing back either. A request the handler refused before any
// provider call (400 bad input) keeps its unit too: the app sends valid requests.
func outcome(c echo.Context, err error) callOutcome {
	if err == nil && c.Response().Status < http.StatusBadRequest {
		return outcomeBilled
	}
	if service.IsRefundable(c.Request().Context(), err) {
		return outcomeRefund
	}
	return outcomeKept
}

func usageUnits(c echo.Context, metric string) service.UsageUnits {
	if u, ok := c.Get(ContextKeyUsageUnits).(service.UsageUnits); ok {
		return u
	}
	return service.DefaultUnits(metric)
}

// MockSession is the mock test that covers this call, if any.
func MockSession(c echo.Context) (uuid.UUID, bool) {
	id, ok := c.Get(ContextKeyMockSession).(uuid.UUID)
	return id, ok
}
