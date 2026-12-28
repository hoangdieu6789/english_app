package handler

import (
	"encoding/json"
	"errors"
	"net/http"
	"regexp"
	"strings"

	"github.com/google/uuid"
	"github.com/labstack/echo/v4"

	"englishapp/backend/internal/i18n"
	"englishapp/backend/internal/middleware"
	"englishapp/backend/internal/rbac"
	"englishapp/backend/internal/service"
)

// BillingHandler is the SUB-001 P2 API: the learner's entitlements, plans and manual
// (VietQR) orders, product events, and the admin plan/usage/order screens. Admin routes have
// RequireAuth + Perm like every /api/admin route; writes are POST/PUT with a JSON body.
type BillingHandler struct {
	ent       *service.EntitlementService
	bill      *service.BillingService
	reminders *service.ReminderService // renewal reminder opt-out (nil: route answers 404)
}

func NewBillingHandler(ent *service.EntitlementService, bill *service.BillingService) *BillingHandler {
	return &BillingHandler{ent: ent, bill: bill}
}

// WithReminders enables POST /api/reminders/unsubscribe.
func (h *BillingHandler) WithReminders(r *service.ReminderService) *BillingHandler {
	h.reminders = r
	return h
}

func (h *BillingHandler) Routes(api *echo.Group, mw RouteMiddleware) {
	api.GET("/me/entitlements", h.Entitlements, mw.RequireAuth)
	api.POST("/me/accept-terms", h.AcceptTerms, mw.RequireAuth)
	api.GET("/billing/plans", h.Plans, mw.RequireAuth)
	api.GET("/billing/orders", h.MyOrders, mw.RequireAuth)
	api.POST("/billing/orders", h.CreateOrder, mw.RequireAuth)
	api.GET("/billing/orders/:id", h.MyOrder, mw.RequireAuth)
	// payOS webhook (P3): public, signature checked in the service, own per-IP limit.
	var hook []echo.MiddlewareFunc
	if mw.WebhookLimit != nil {
		hook = append(hook, mw.WebhookLimit)
	}
	api.POST("/billing/payos/webhook", h.PayOSWebhook, hook...)
	// Reminder e-mail opt-out (public: the signed link in the mail); per-IP auth limit.
	var unsub []echo.MiddlewareFunc
	if mw.AuthLimit != nil {
		unsub = append(unsub, mw.AuthLimit)
	}
	api.POST("/reminders/unsubscribe", h.Unsubscribe, unsub...)
	api.POST("/events", h.Event, mw.RequireAuth)

	guard := func(p rbac.Permission) []echo.MiddlewareFunc {
		return []echo.MiddlewareFunc{mw.RequireAuth, mw.Perm(p)}
	}
	g := api.Group("/admin")
	g.GET("/overview", h.Overview, guard(rbac.BillingRead)...)
	g.GET("/usage", h.Usage, guard(rbac.BillingRead)...)
	g.GET("/plans", h.AdminPlans, guard(rbac.UsersRead)...)
	g.PUT("/plans", h.UpdatePlans, guard(rbac.PlansWrite)...)
	g.GET("/orders", h.AdminOrders, guard(rbac.BillingRead)...)
	g.GET("/orders/:id", h.AdminOrder, guard(rbac.BillingRead)...)
	g.POST("/orders/:id/check", h.CheckOrder, guard(rbac.BillingWrite)...)
	g.GET("/alerts", h.AdminAlerts, guard(rbac.BillingRead)...)
	g.POST("/alerts/:id/resolve", h.ResolveAlert, guard(rbac.BillingWrite)...)
	g.POST("/orders/:id/mark-paid", h.MarkPaid, guard(rbac.BillingWrite)...)
	g.POST("/orders/:id/cancel", h.CancelOrder, guard(rbac.BillingWrite)...)
	g.GET("/users/:id/billing", h.UserBilling, guard(rbac.UsersRead)...)
	g.POST("/users/:id/grant", h.Grant, guard(rbac.UsersGrant)...)
	g.POST("/users/:id/subscriptions/:sid/revoke", h.Revoke, guard(rbac.BillingWrite)...)
	g.POST("/users/:id/usage/reset", h.ResetUsage, guard(rbac.UsersWrite)...)
}

// billingError maps the service errors to answers.
func billingError(c echo.Context, err error, what string) error {
	lang := middleware.RequestLang(c)
	switch {
	case errors.Is(err, service.ErrUserNotFound):
		return echo.NewHTTPError(http.StatusNotFound, "user not found")
	case errors.Is(err, service.ErrOrderNotFound):
		return echo.NewHTTPError(http.StatusNotFound, "order not found")
	case errors.Is(err, service.ErrSelfAction), errors.Is(err, service.ErrOutranked):
		return middleware.CodedError(http.StatusForbidden, middleware.CodeForbidden, i18n.T(lang, i18n.MsgForbidden))
	case errors.Is(err, service.ErrBillingBadInput):
		return echo.NewHTTPError(http.StatusBadRequest, "invalid input")
	case errors.Is(err, service.ErrAccountDisabled):
		return middleware.CodedError(http.StatusForbidden, middleware.CodeAccountDisabled, i18n.T(lang, i18n.MsgAccountDisabled))
	case errors.Is(err, service.ErrTermsRequired):
		return middleware.CodedError(http.StatusForbidden, "terms_required", i18n.T(lang, i18n.MsgTermsRequired))
	case errors.Is(err, service.ErrOrderMismatch):
		return middleware.CodedError(http.StatusConflict, "mismatch", err.Error())
	case errors.Is(err, service.ErrOrderClosed):
		return middleware.CodedError(http.StatusConflict, "order_closed", err.Error())
	case errors.Is(err, service.ErrSubscriptionNotFound):
		return echo.NewHTTPError(http.StatusNotFound, "subscription not found")
	case errors.Is(err, service.ErrEventRateLimited):
		return middleware.CodedError(http.StatusTooManyRequests, "rate_limited", "too many events")
	case errors.Is(err, service.ErrOrderState):
		return middleware.CodedError(http.StatusConflict, "order_state", "the order cannot change in this state")
	case errors.Is(err, service.ErrPaymentsOff):
		return middleware.CodedError(http.StatusServiceUnavailable, "payments_off", i18n.T(lang, i18n.MsgPaymentsOff))
	case errors.Is(err, service.ErrPriceUnavailable):
		return middleware.CodedError(http.StatusBadRequest, "price_unavailable", i18n.T(lang, i18n.MsgPriceNotForYou))
	case errors.Is(err, service.ErrTooManyOrders):
		return middleware.CodedError(http.StatusTooManyRequests, "too_many_orders", i18n.T(lang, i18n.MsgTooManyOrders))
	case errors.Is(err, service.ErrProviderUnavailable):
		return middleware.CodedError(http.StatusServiceUnavailable, "provider_unavailable", i18n.T(lang, i18n.MsgProviderUnavailable))
	}
	return echo.NewHTTPError(http.StatusInternalServerError, "failed to "+what).SetInternal(err)
}

// ---------- learner ----------

// Entitlements: GET /api/me/entitlements (plan, dates, limits, usage, renewal banner).
func (h *BillingHandler) Entitlements(c echo.Context) error {
	uid, err := requireUserID(c)
	if err != nil {
		return err
	}
	e, err := h.ent.Entitlements(c.Request().Context(), uid)
	if err != nil {
		return billingError(c, err, "load entitlements")
	}
	return c.JSON(http.StatusOK, toEntitlementsJSON(e))
}

// Plans: GET /api/billing/plans: active prices (founding ones only for eligible learners),
// the limits per plan, whether bank transfer is on, the learner's orders and entitlements.
func (h *BillingHandler) Plans(c echo.Context) error {
	uid, err := requireUserID(c)
	if err != nil {
		return err
	}
	ctx := c.Request().Context()
	cat, err := h.bill.Catalog(ctx)
	if err != nil {
		return billingError(c, err, "load plans")
	}
	founding, until, err := h.bill.FoundingEligible(ctx, uid)
	if err != nil {
		return billingError(c, err, "load plans")
	}
	orders, err := h.bill.MyOrders(ctx, uid)
	if err != nil {
		return billingError(c, err, "load orders")
	}
	ent, err := h.ent.Entitlements(ctx, uid)
	if err != nil {
		return billingError(c, err, "load entitlements")
	}
	now := h.ent.Now()
	out := learnerPlansJSON{Prices: []priceJSON{}, Limits: []limitJSON{}, Orders: []orderJSON{}, PaymentsEnabled: h.bill.PaymentsEnabled(),
		PaymentMode: h.bill.PaymentMode()}
	sold := map[string]bool{}
	for _, p := range cat.Plans {
		sold[p.Code] = p.Sold && p.Active
	}
	for _, p := range cat.Prices {
		if !p.Active || !sold[p.PlanCode] || (p.Founding && !founding) {
			continue
		}
		out.Prices = append(out.Prices, toPriceJSON(p))
	}
	for _, l := range cat.Limits {
		out.Limits = append(out.Limits, limitJSON{Plan: l.PlanCode, Metric: l.Metric, Period: l.Period, Max: l.MaxUnits})
	}
	if founding {
		out.FoundingUntil = until
	}
	if b := h.bill.Bank(); b.Enabled() {
		out.Bank = &bankJSON{BIN: b.BIN, AccountNo: b.AccountNo, AccountName: b.AccountName, BankName: b.BankName}
	}
	terms, err := h.bill.TermsAccepted(ctx, uid)
	if err != nil {
		return billingError(c, err, "load plans")
	}
	out.TermsAccepted, out.TermsVersion = terms, service.TermsVersion
	for _, o := range orders {
		out.Orders = append(out.Orders, toOrderJSON(o, now, h.bill.VietQRFor(o)))
	}
	e := toEntitlementsJSON(ent)
	out.Entitlements = &e
	return c.JSON(http.StatusOK, out)
}

func (h *BillingHandler) MyOrders(c echo.Context) error {
	uid, err := requireUserID(c)
	if err != nil {
		return err
	}
	orders, err := h.bill.MyOrders(c.Request().Context(), uid)
	if err != nil {
		return billingError(c, err, "load orders")
	}
	now := h.ent.Now()
	out := make([]orderJSON, 0, len(orders))
	for _, o := range orders {
		out = append(out, toOrderJSON(o, now, h.bill.VietQRFor(o)))
	}
	return c.JSON(http.StatusOK, map[string][]orderJSON{"orders": out})
}

// CreateOrder: POST /api/billing/orders {priceId} → the order with its VietQR data (bank,
// account, amount, memo = order code). 503 payments_off when BANK_* is not configured.
func (h *BillingHandler) CreateOrder(c echo.Context) error {
	uid, err := requireUserID(c)
	if err != nil {
		return err
	}
	var req struct {
		PriceID string `json:"priceId"`
	}
	if err := c.Bind(&req); err != nil || strings.TrimSpace(req.PriceID) == "" || len(req.PriceID) > 40 {
		return echo.NewHTTPError(http.StatusBadRequest, "priceId is required")
	}
	o, created, err := h.bill.CreateOrder(c.Request().Context(), uid, strings.TrimSpace(req.PriceID))
	if errors.Is(err, service.ErrLinkPending) && o != nil {
		// Another request is making this order's payOS link: the order page polls for it.
		return c.JSON(http.StatusAccepted, createdOrderJSON{Order: toOrderJSON(*o, h.ent.Now(), nil), Created: created, Pending: true})
	}
	if err != nil {
		return billingError(c, err, "create order")
	}
	status := http.StatusOK
	if created {
		status = http.StatusCreated
	}
	return c.JSON(status, createdOrderJSON{Order: toOrderJSON(*o, h.ent.Now(), h.bill.VietQRFor(*o)), Created: created})
}

// Event: POST /api/events {name, props}: product events from the app (paywall_shown,
// upgrade_clicked, renew_banner_clicked, checkout_viewed). props ≤ 1 KB, flat.
func (h *BillingHandler) Event(c echo.Context) error {
	uid, err := requireUserID(c)
	if err != nil {
		return err
	}
	var req struct {
		Name  string         `json:"name"`
		Props map[string]any `json:"props"`
	}
	if err := c.Bind(&req); err != nil || !service.ClientEvents[req.Name] {
		return echo.NewHTTPError(http.StatusBadRequest, "unknown event")
	}
	if err := validEventProps(req.Props); err != nil {
		return echo.NewHTTPError(http.StatusBadRequest, err.Error())
	}
	if err := h.ent.ClientEvent(c.Request().Context(), uid, req.Name, req.Props); err != nil {
		return billingError(c, err, "record the event")
	}
	return c.NoContent(http.StatusNoContent)
}

var reEventKey = regexp.MustCompile(`^[a-zA-Z][a-zA-Z0-9_]{0,31}$`)

// validEventProps: flat props only — at most 10 keys (letters, digits, _), values string
// (≤ 100 chars), number or bool; no objects, arrays or null. ≤ 1 KB in all.
func validEventProps(p map[string]any) error {
	if len(p) > 10 {
		return errors.New("too many props")
	}
	for k, v := range p {
		if !reEventKey.MatchString(k) {
			return errors.New("invalid prop name")
		}
		switch x := v.(type) {
		case string:
			if len(x) > 100 {
				return errors.New("prop value too long")
			}
		case float64, bool:
		default:
			return errors.New("props must be flat (string, number or bool)")
		}
	}
	if raw, _ := json.Marshal(p); len(raw) > 1024 {
		return errors.New("props too large")
	}
	return nil
}

// AcceptTerms: POST /api/me/accept-terms {version}: the learner accepts the current terms
// (needed before the first order). Stores the time and version; audited as the user's own
// action.
func (h *BillingHandler) AcceptTerms(c echo.Context) error {
	uid, err := requireUserID(c)
	if err != nil {
		return err
	}
	var req struct {
		Version string `json:"version"`
	}
	if err := c.Bind(&req); err != nil || req.Version != service.TermsVersion {
		return middleware.CodedError(http.StatusBadRequest, "terms_version", "accept the current terms version")
	}
	if err := h.bill.AcceptTerms(c.Request().Context(), uid, req.Version, c.RealIP()); err != nil {
		return billingError(c, err, "accept the terms")
	}
	return c.JSON(http.StatusOK, map[string]string{"termsVersion": req.Version})
}

// Revoke: POST /api/admin/users/:id/subscriptions/:sid/revoke {reason}. Owner only; the block
// stops at once (no grace). Audited.
func (h *BillingHandler) Revoke(c echo.Context) error {
	a, err := actor(c)
	if err != nil {
		return err
	}
	id, err := pathID(c)
	if err != nil {
		return err
	}
	sid, err := uuid.Parse(c.Param("sid"))
	if err != nil {
		return echo.NewHTTPError(http.StatusBadRequest, "invalid subscription id")
	}
	var req struct {
		Reason string `json:"reason"`
	}
	if err := c.Bind(&req); err != nil {
		return echo.NewHTTPError(http.StatusBadRequest, "invalid request body")
	}
	sub, err := h.bill.RevokeSubscription(c.Request().Context(), a, id, sid, req.Reason)
	if err != nil {
		return billingError(c, err, "revoke")
	}
	return c.JSON(http.StatusOK, toSubscriptionJSON(*sub))
}

// ---------- admin ----------

func (h *BillingHandler) Overview(c echo.Context) error {
	o, err := h.bill.Overview(c.Request().Context())
	if err != nil {
		return billingError(c, err, "load overview")
	}
	return c.JSON(http.StatusOK, toOverviewJSON(o))
}

// Usage: GET /api/admin/usage?days=30.
func (h *BillingHandler) Usage(c echo.Context) error {
	r, err := h.bill.Usage(c.Request().Context(), queryInt(c, "days"))
	if err != nil {
		return billingError(c, err, "load usage")
	}
	return c.JSON(http.StatusOK, toUsageReportJSON(r))
}

func (h *BillingHandler) AdminPlans(c echo.Context) error {
	cat, err := h.bill.Catalog(c.Request().Context())
	if err != nil {
		return billingError(c, err, "load plans")
	}
	return c.JSON(http.StatusOK, toCatalogJSON(cat))
}

// UpdatePlans: PUT /api/admin/plans {limits: [{plan, metric, period, max|null}], prices:
// [{id, priceVnd, active}], reason}. Owner only (admin.plans.write); audited.
func (h *BillingHandler) UpdatePlans(c echo.Context) error {
	a, err := actor(c)
	if err != nil {
		return err
	}
	var req struct {
		Limits []struct {
			Plan   string `json:"plan"`
			Metric string `json:"metric"`
			Period string `json:"period"`
			Max    *int   `json:"max"`
		} `json:"limits"`
		Prices []struct {
			ID       string `json:"id"`
			PriceVND int64  `json:"priceVnd"`
			Active   bool   `json:"active"`
		} `json:"prices"`
		Reason string `json:"reason"`
	}
	if err := c.Bind(&req); err != nil {
		return echo.NewHTTPError(http.StatusBadRequest, "invalid request body")
	}
	limits := make([]service.LimitChange, 0, len(req.Limits))
	for _, l := range req.Limits {
		limits = append(limits, service.LimitChange{Plan: l.Plan, Metric: l.Metric, Period: l.Period, Max: l.Max})
	}
	prices := make([]service.PriceChange, 0, len(req.Prices))
	for _, p := range req.Prices {
		prices = append(prices, service.PriceChange{ID: p.ID, PriceVND: p.PriceVND, Active: p.Active})
	}
	if err := h.bill.UpdatePlans(c.Request().Context(), a, limits, prices, req.Reason); err != nil {
		return billingError(c, err, "update plans")
	}
	return h.AdminPlans(c)
}

// AdminOrders: GET /api/admin/orders?status=&q=&page=&pageSize=.
func (h *BillingHandler) AdminOrders(c echo.Context) error {
	status := c.QueryParam("status")
	switch status {
	case "", "pending", "paid", "expired", "canceled", "refunded", "mismatch":
	default:
		return echo.NewHTTPError(http.StatusBadRequest, "invalid status")
	}
	q := c.QueryParam("q")
	if len(q) > 254 {
		return echo.NewHTTPError(http.StatusBadRequest, "search is too long")
	}
	limit, offset, page, size := service.Page(queryInt(c, "page"), queryInt(c, "pageSize"))
	rows, total, err := h.bill.AdminOrders(c.Request().Context(), service.OrderFilter{Status: status, Query: q, Limit: limit, Offset: offset})
	if err != nil {
		return billingError(c, err, "list orders")
	}
	return c.JSON(http.StatusOK, toAdminOrderListJSON(rows, total, page, size, h.ent.Now()))
}

// MarkPaid: POST /api/admin/orders/:id/mark-paid {paymentRef, amountVnd, reason}. Owner only
// (admin.billing.write). Idempotent: a paid order answers 200 alreadyPaid=true, no new block.
func (h *BillingHandler) MarkPaid(c echo.Context) error {
	a, err := actor(c)
	if err != nil {
		return err
	}
	id, err := pathID(c)
	if err != nil {
		return err
	}
	var req struct {
		PaymentRef string `json:"paymentRef"`
		AmountVND  int64  `json:"amountVnd"`
		Reason     string `json:"reason"`
	}
	if err := c.Bind(&req); err != nil {
		return echo.NewHTTPError(http.StatusBadRequest, "invalid request body")
	}
	o, already, err := h.bill.MarkPaid(c.Request().Context(), a, id, req.PaymentRef, req.AmountVND, req.Reason)
	if err != nil {
		return billingError(c, err, "mark the order paid")
	}
	return c.JSON(http.StatusOK, markPaidJSON{Order: toOrderJSON(*o, h.ent.Now(), nil), AlreadyPaid: already})
}

func (h *BillingHandler) CancelOrder(c echo.Context) error {
	a, err := actor(c)
	if err != nil {
		return err
	}
	id, err := pathID(c)
	if err != nil {
		return err
	}
	var req struct {
		Reason string `json:"reason"`
	}
	_ = c.Bind(&req)
	o, err := h.bill.CancelOrder(c.Request().Context(), a, id, req.Reason)
	if err != nil {
		return billingError(c, err, "cancel the order")
	}
	return c.JSON(http.StatusOK, toOrderJSON(*o, h.ent.Now(), nil))
}

func (h *BillingHandler) UserBilling(c echo.Context) error {
	id, err := pathID(c)
	if err != nil {
		return err
	}
	b, err := h.bill.UserBilling(c.Request().Context(), id)
	if err != nil {
		return billingError(c, err, "load the user's plan")
	}
	return c.JSON(http.StatusOK, toAdminUserBillingJSON(b))
}

// Grant: POST /api/admin/users/:id/grant {plan: "premium", days, reason, amountVnd?,
// paymentRef?}. amountVnd > 0 records a manual payment (counts as revenue). Audited.
func (h *BillingHandler) Grant(c echo.Context) error {
	a, err := actor(c)
	if err != nil {
		return err
	}
	id, err := pathID(c)
	if err != nil {
		return err
	}
	var req struct {
		Plan       string `json:"plan"`
		Days       int    `json:"days"`
		Reason     string `json:"reason"`
		AmountVND  *int64 `json:"amountVnd"`
		PaymentRef string `json:"paymentRef"`
	}
	if err := c.Bind(&req); err != nil {
		return echo.NewHTTPError(http.StatusBadRequest, "invalid request body")
	}
	sub, err := h.bill.Grant(c.Request().Context(), &a, id, service.GrantInput{
		Plan: req.Plan, Days: req.Days, Reason: req.Reason, AmountVND: req.AmountVND, PaymentRef: req.PaymentRef,
	})
	if err != nil {
		return billingError(c, err, "grant")
	}
	return c.JSON(http.StatusCreated, toSubscriptionJSON(*sub))
}

// ResetUsage: POST /api/admin/users/:id/usage/reset {metric}. Audited.
func (h *BillingHandler) ResetUsage(c echo.Context) error {
	a, err := actor(c)
	if err != nil {
		return err
	}
	id, err := pathID(c)
	if err != nil {
		return err
	}
	var req struct {
		Metric string `json:"metric"`
	}
	if err := c.Bind(&req); err != nil {
		return echo.NewHTTPError(http.StatusBadRequest, "invalid request body")
	}
	n, err := h.bill.ResetUsage(c.Request().Context(), a, id, req.Metric)
	if err != nil {
		return billingError(c, err, "reset usage")
	}
	return c.JSON(http.StatusOK, map[string]int{"cleared": n})
}
