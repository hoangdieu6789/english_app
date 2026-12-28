package handler

import (
	"errors"
	"io"
	"net/http"
	"strconv"
	"time"

	"github.com/google/uuid"
	"github.com/labstack/echo/v4"

	"englishapp/backend/internal/service"
)

// SUB-001 P3: the payOS order page poll, the payOS webhook and the admin order detail /
// check now.

// WebhookMaxBody: the largest webhook body read (plan §11: 64 KB).
const WebhookMaxBody = 64 << 10

// WebhooksPerMinute: webhook calls per client IP per minute (payOS sends one per payment, plus
// retries).
const WebhooksPerMinute = 120

// pollAfter is when the order page should ask again: soon while the order is open, and for a
// few minutes past the link's expiry (a transfer made at the last second still shows up);
// never once it is closed.
func pollAfter(o orderJSON, now time.Time) int {
	if o.Status != "pending" {
		return 0
	}
	if !o.Expired || (o.Provider == service.ProviderPayOS && now.Before(o.ExpiresAt.Add(ExpiryGrace))) {
		return 3000
	}
	return 0
}

// ExpiryGrace: how long the order page keeps checking a payOS order after its link expired.
const ExpiryGrace = 5 * time.Minute

// MyOrder: GET /api/billing/orders/:id: the learner's own order (another learner's id: 404).
// While a payOS order is pending, the API asks payOS (at most every PAYOS_POLL_SECONDS per
// order); a paid link with the exact amount grants the plan once.
func (h *BillingHandler) MyOrder(c echo.Context) error {
	uid, err := requireUserID(c)
	if err != nil {
		return err
	}
	id, err := uuid.Parse(c.Param("id"))
	if err != nil {
		return echo.NewHTTPError(http.StatusNotFound, "order not found")
	}
	lo, err := h.bill.GetMyOrder(c.Request().Context(), uid, id)
	if err != nil {
		return billingError(c, err, "load the order")
	}
	o := toOrderJSON(lo.Order, h.ent.Now(), h.bill.VietQRFor(lo.Order))
	var until *time.Time
	if lo.PremiumUntil != nil {
		u := lo.PremiumUntil.UTC()
		until = &u
	}
	c.Response().Header().Set("Cache-Control", "no-store")
	return c.JSON(http.StatusOK, learnerOrderJSON{Order: o, PremiumUntil: until, PollAfterMs: pollAfter(o, h.ent.Now()), LinkPending: lo.LinkPending})
}

// Unsubscribe: POST /api/reminders/unsubscribe {u, t}: the signed link of a reminder e-mail
// turns those e-mails off (idempotent). 400 for a bad link; 404 when reminders are not wired.
func (h *BillingHandler) Unsubscribe(c echo.Context) error {
	if h.reminders == nil {
		return echo.NewHTTPError(http.StatusNotFound, "not found")
	}
	var req struct {
		U string `json:"u"`
		T string `json:"t"`
	}
	if err := c.Bind(&req); err != nil || len(req.T) > 64 {
		return echo.NewHTTPError(http.StatusBadRequest, "invalid request body")
	}
	uid, err := uuid.Parse(req.U)
	if err != nil {
		return echo.NewHTTPError(http.StatusBadRequest, "invalid unsubscribe link")
	}
	if err := h.reminders.Unsubscribe(c.Request().Context(), uid, req.T); err != nil {
		if errors.Is(err, service.ErrBadUnsubscribe) {
			return echo.NewHTTPError(http.StatusBadRequest, "invalid unsubscribe link")
		}
		return echo.NewHTTPError(http.StatusInternalServerError, "failed to unsubscribe").SetInternal(err)
	}
	return c.JSON(http.StatusOK, map[string]bool{"unsubscribed": true})
}

// AdminAlerts: GET /api/admin/alerts: open owner alerts (money to look at).
func (h *BillingHandler) AdminAlerts(c echo.Context) error {
	rows, total, err := h.bill.OpenAlerts(c.Request().Context())
	if err != nil {
		return billingError(c, err, "load alerts")
	}
	return c.JSON(http.StatusOK, toAlertsJSON(rows, total))
}

// ResolveAlert: POST /api/admin/alerts/:id/resolve (owner, audited).
func (h *BillingHandler) ResolveAlert(c echo.Context) error {
	a, err := actor(c)
	if err != nil {
		return err
	}
	id, err := strconv.ParseInt(c.Param("id"), 10, 64)
	if err != nil || id <= 0 {
		return echo.NewHTTPError(http.StatusBadRequest, "invalid id")
	}
	if err := h.bill.ResolveAlert(c.Request().Context(), a, id); err != nil {
		if errors.Is(err, service.ErrAlertNotFound) {
			return echo.NewHTTPError(http.StatusNotFound, "alert not found")
		}
		return billingError(c, err, "resolve the alert")
	}
	return c.NoContent(http.StatusNoContent)
}

// PayOSWebhook: POST /api/billing/payos/webhook (public; payOS signs the body with the
// checksum key). 404 when payOS is off; 413 over 64 KB; 400 not a payOS body; 401 bad
// signature (stored); 200 for every verified call, also duplicates, unknown orders and amount
// mismatches (nothing for payOS to retry); 500 on a database error (payOS retries, the
// processing is idempotent).
func (h *BillingHandler) PayOSWebhook(c echo.Context) error {
	if h.bill.Provider() == nil {
		return echo.NewHTTPError(http.StatusNotFound, "not found")
	}
	body, err := io.ReadAll(io.LimitReader(c.Request().Body, WebhookMaxBody+1))
	if err != nil {
		return echo.NewHTTPError(http.StatusBadRequest, "could not read the body")
	}
	if len(body) > WebhookMaxBody {
		return echo.NewHTTPError(http.StatusRequestEntityTooLarge, "body too large")
	}
	res, err := h.bill.HandleWebhook(c.Request().Context(), body, c.RealIP())
	switch {
	case errors.Is(err, service.ErrPaymentsOff):
		return echo.NewHTTPError(http.StatusNotFound, "not found")
	case errors.Is(err, service.ErrWebhookInvalid):
		return echo.NewHTTPError(http.StatusBadRequest, "invalid webhook")
	case errors.Is(err, service.ErrWebhookSignature):
		return echo.NewHTTPError(http.StatusUnauthorized, "invalid signature")
	case err != nil:
		return echo.NewHTTPError(http.StatusInternalServerError, "failed to process the webhook").SetInternal(err)
	}
	return c.JSON(http.StatusOK, map[string]any{"success": true, "outcome": res.Outcome})
}

// AdminOrder: GET /api/admin/orders/:id: the order with its provider transactions and
// webhook calls.
func (h *BillingHandler) AdminOrder(c echo.Context) error {
	id, err := pathID(c)
	if err != nil {
		return err
	}
	d, err := h.bill.AdminOrderDetail(c.Request().Context(), id)
	if err != nil {
		return billingError(c, err, "load the order")
	}
	return c.JSON(http.StatusOK, toAdminOrderDetailJSON(d, h.ent.Now(), h.bill.Provider() != nil))
}

// CheckOrder: POST /api/admin/orders/:id/check: the owner asks payOS now (audited). 503
// payments_off when payOS is off; 409 order_state for a manual order.
func (h *BillingHandler) CheckOrder(c echo.Context) error {
	a, err := actor(c)
	if err != nil {
		return err
	}
	id, err := pathID(c)
	if err != nil {
		return err
	}
	r, err := h.bill.CheckNow(c.Request().Context(), a, id)
	if err != nil {
		return billingError(c, err, "check the order")
	}
	email := ""
	if d, derr := h.bill.AdminOrderDetail(c.Request().Context(), id); derr == nil {
		email = d.Email
	}
	return c.JSON(http.StatusOK, checkNowJSON{Order: toAdminOrderJSON(r.Order, email, h.ent.Now()), Checked: r.Checked, Throttled: r.Throttle,
		Status: r.Status, Outcome: r.Outcome, Error: r.Error, AmountPaid: r.AmountPaid})
}
