package handler

import (
	"encoding/json"
	"fmt"
	"net/url"
	"time"

	"github.com/google/uuid"

	"englishapp/backend/internal/repository"
	"englishapp/backend/internal/repository/sqlcgen"
	"englishapp/backend/internal/service"
)

// Typed response bodies of SUB-001 P2 (plans, entitlements, orders, admin billing). Same
// rules as dto.go: lists start as make(..., 0); nil pointers stay null.

// mockSessionJSON: POST /api/ielts/mock-tests.
type mockSessionJSON struct {
	ID        string    `json:"id"`
	ExpiresAt time.Time `json:"expiresAt"`
	MaxUses   int       `json:"maxUses"`
}

// metricUsageJSON is one limit of the plan with its use. limit -1 = unlimited; resetsAt
// null = does not reset by itself (a trial's total).
type metricUsageJSON struct {
	Metric   string     `json:"metric"`
	Period   string     `json:"period"`
	Limit    int        `json:"limit"`
	Used     int        `json:"used"`
	ResetsAt *time.Time `json:"resetsAt"`
}

// bannerJSON is the renewal banner (null = none).
type bannerJSON struct {
	Kind     string    `json:"kind"`
	DaysLeft int       `json:"daysLeft"`
	EndsAt   time.Time `json:"endsAt"`
}

// entitlementsJSON: GET /api/me/entitlements.
type entitlementsJSON struct {
	Plan        string            `json:"plan"`
	StartedAt   *time.Time        `json:"startedAt"`
	EndsAt      *time.Time        `json:"endsAt"`
	InGrace     bool              `json:"inGrace"`
	GraceEndsAt *time.Time        `json:"graceEndsAt"`
	TrialUsed   bool              `json:"trialUsed"`
	LastPremium *time.Time        `json:"lastPremiumEndedAt"`
	Usage       []metricUsageJSON `json:"usage"`
	Banner      *bannerJSON       `json:"banner"`
	Now         time.Time         `json:"now"`
}

func toEntitlementsJSON(e *service.Entitlements) entitlementsJSON {
	out := entitlementsJSON{
		Plan: e.Plan.Code, StartedAt: e.Plan.StartedAt, EndsAt: e.Plan.EndsAt, InGrace: e.Plan.InGrace,
		GraceEndsAt: e.Plan.GraceEndsAt, TrialUsed: e.Plan.TrialUsed, LastPremium: e.Plan.LastPremium,
		Usage: make([]metricUsageJSON, 0, len(e.Usage)), Now: e.Now.UTC(),
	}
	for _, u := range e.Usage {
		out.Usage = append(out.Usage, metricUsageJSON{Metric: u.Metric, Period: u.Period, Limit: u.Limit, Used: u.Used, ResetsAt: u.ResetsAt})
	}
	if b := e.Banner; b != nil {
		out.Banner = &bannerJSON{Kind: b.Kind, DaysLeft: b.DaysLeft, EndsAt: b.EndsAt.UTC()}
	}
	return out
}

// planJSON, priceJSON, limitJSON: the catalog.
type planJSON struct {
	Code      string `json:"code"`
	NameVi    string `json:"nameVi"`
	NameEn    string `json:"nameEn"`
	Rank      int32  `json:"rank"`
	Sold      bool   `json:"sold"`
	GraceDays int32  `json:"graceDays"`
	Active    bool   `json:"active"`
}

type priceJSON struct {
	ID       string `json:"id"`
	Plan     string `json:"plan"`
	Months   int32  `json:"months"`
	PriceVND int64  `json:"priceVnd"`
	Founding bool   `json:"founding"`
	Active   bool   `json:"active"`
}

type limitJSON struct {
	Plan   string `json:"plan"`
	Metric string `json:"metric"`
	Period string `json:"period"`
	Max    int32  `json:"max"`
}

// catalogJSON: GET /api/admin/plans and (prices only for the learner) GET /api/billing/plans.
type catalogJSON struct {
	Plans  []planJSON  `json:"plans"`
	Prices []priceJSON `json:"prices"`
	Limits []limitJSON `json:"limits"`
}

func toPriceJSON(p sqlcgen.PlanPrice) priceJSON {
	return priceJSON{ID: p.ID, Plan: p.PlanCode, Months: p.Months, PriceVND: p.PriceVnd, Founding: p.Founding, Active: p.Active}
}

func toCatalogJSON(c *service.Catalog) catalogJSON {
	out := catalogJSON{Plans: make([]planJSON, 0, len(c.Plans)), Prices: make([]priceJSON, 0, len(c.Prices)), Limits: make([]limitJSON, 0, len(c.Limits))}
	for _, p := range c.Plans {
		out.Plans = append(out.Plans, planJSON{Code: p.Code, NameVi: p.NameVi, NameEn: p.NameEn, Rank: p.Rank, Sold: p.Sold, GraceDays: p.GraceDays, Active: p.Active})
	}
	for _, p := range c.Prices {
		out.Prices = append(out.Prices, toPriceJSON(p))
	}
	for _, l := range c.Limits {
		out.Limits = append(out.Limits, limitJSON{Plan: l.PlanCode, Metric: l.Metric, Period: l.Period, Max: l.MaxUnits})
	}
	return out
}

// learnerPlansJSON: GET /api/billing/plans. Only active prices; founding prices only when
// the learner may buy them (foundingUntil = the last day of the founding price).
type learnerPlansJSON struct {
	Prices          []priceJSON `json:"prices"`
	Limits          []limitJSON `json:"limits"`
	PaymentsEnabled bool        `json:"paymentsEnabled"`
	// PaymentMode: "payos" (checkout through payOS), "manual" (VietQR transfer matched by
	// hand) or "" (off).
	PaymentMode   string            `json:"paymentMode"`
	FoundingUntil *time.Time        `json:"foundingUntil"`
	Bank          *bankJSON         `json:"bank"`
	Orders        []orderJSON       `json:"orders"`
	Entitlements  *entitlementsJSON `json:"entitlements,omitempty"`
	// TermsAccepted: the learner accepted the terms (needed before the first order);
	// TermsVersion is the version to send to POST /api/me/accept-terms.
	TermsAccepted bool   `json:"termsAccepted"`
	TermsVersion  string `json:"termsVersion"`
}

type bankJSON struct {
	BIN         string `json:"bin"`
	AccountNo   string `json:"accountNo"`
	AccountName string `json:"accountName"`
	BankName    string `json:"bankName"`
}

// orderJSON: an order (learner and admin). provider: manual | payos.
type orderJSON struct {
	ID         uuid.UUID   `json:"id"`
	Code       string      `json:"code"`
	PriceID    string      `json:"priceId"`
	Plan       string      `json:"plan"`
	Months     int32       `json:"months"`
	AmountVND  int64       `json:"amountVnd"`
	Status     string      `json:"status"`
	PaymentRef *string     `json:"paymentRef"`
	PaidAt     *time.Time  `json:"paidAt"`
	ExpiresAt  time.Time   `json:"expiresAt"`
	CreatedAt  time.Time   `json:"createdAt"`
	Expired    bool        `json:"expired"`
	Provider   string      `json:"provider"`
	VietQR     *vietQRJSON `json:"vietqr,omitempty"`
	// PayOS: the payOS checkout of a pending, unexpired payOS order (P3).
	PayOS *payOSCheckoutJSON `json:"payos,omitempty"`
}

// payOSCheckoutJSON: where to pay a payOS order: the payOS page (checkoutUrl) or the QR
// (qrImageUrl: VietQR Quick Link of the account and memo payOS gave; qrCode: the raw VietQR
// payload) with the same data as text.
type payOSCheckoutJSON struct {
	CheckoutURL   string `json:"checkoutUrl"`
	QRCode        string `json:"qrCode"`
	QRImageURL    string `json:"qrImageUrl"`
	BankBIN       string `json:"bankBin"`
	AccountNumber string `json:"accountNumber"`
	AccountName   string `json:"accountName"`
	Description   string `json:"description"`
	Amount        int64  `json:"amount"`
}

func toPayOSCheckout(o sqlcgen.PaymentOrder) *payOSCheckoutJSON {
	if o.Provider != service.ProviderPayOS || !o.CheckoutUrl.Valid {
		return nil
	}
	out := &payOSCheckoutJSON{CheckoutURL: o.CheckoutUrl.String, QRCode: o.QrCode.String, Amount: o.AmountVnd, Description: o.Code}
	var to service.PayTo
	if len(o.PayTo) > 0 && json.Unmarshal(o.PayTo, &to) == nil && to.BIN != "" && to.AccountNumber != "" {
		out.BankBIN, out.AccountNumber, out.AccountName = to.BIN, to.AccountNumber, to.AccountName
		if to.Description != "" {
			out.Description = to.Description
		}
		if to.Amount > 0 {
			out.Amount = to.Amount
		}
		q := url.Values{}
		q.Set("amount", fmt.Sprint(out.Amount))
		q.Set("addInfo", out.Description)
		if to.AccountName != "" {
			q.Set("accountName", to.AccountName)
		}
		out.QRImageURL = fmt.Sprintf("https://img.vietqr.io/image/%s-%s-compact2.png?%s", url.PathEscape(to.BIN), url.PathEscape(to.AccountNumber), q.Encode())
	}
	return out
}

type vietQRJSON struct {
	BankBIN     string `json:"bankBin"`
	AccountNo   string `json:"accountNo"`
	AccountName string `json:"accountName"`
	Amount      int64  `json:"amount"`
	Content     string `json:"content"`
	ImageURL    string `json:"imageUrl"`
	BankName    string `json:"bankName"`
}

func textPtr(s string, valid bool) *string {
	if !valid {
		return nil
	}
	return &s
}

func toOrderJSON(o sqlcgen.PaymentOrder, now time.Time, qr *service.VietQR) orderJSON {
	out := orderJSON{
		ID: o.ID, Code: o.Code, PriceID: o.PriceID, Plan: o.PlanCode, Months: o.Months, AmountVND: o.AmountVnd,
		Status: o.Status, PaymentRef: textPtr(o.PaymentRef.String, o.PaymentRef.Valid), PaidAt: repository.TimePtr(o.PaidAt),
		ExpiresAt: o.ExpiresAt.Time.UTC(), CreatedAt: o.CreatedAt.Time.UTC(),
		Expired:  o.Status == "pending" && !now.Before(o.ExpiresAt.Time),
		Provider: o.Provider,
	}
	if qr != nil && o.Status == "pending" && !out.Expired && o.Provider != service.ProviderPayOS {
		out.VietQR = &vietQRJSON{BankBIN: qr.BankBIN, AccountNo: qr.AccountNo, AccountName: qr.AccountName, Amount: qr.Amount, Content: qr.Content, ImageURL: qr.ImageURL, BankName: qr.BankName}
	}
	if o.Status == "pending" && !out.Expired {
		out.PayOS = toPayOSCheckout(o)
	}
	return out
}

// createdOrderJSON: POST /api/billing/orders.
type createdOrderJSON struct {
	Order   orderJSON `json:"order"`
	Created bool      `json:"created"` // false = the open order for this price was reused
	// Pending (HTTP 202): the payOS link is being made by another request; poll the order.
	Pending bool `json:"pending,omitempty"`
}

// adminOrderJSON: GET /api/admin/orders rows (P3: + the provider state).
type adminOrderJSON struct {
	orderJSON
	UserID            uuid.UUID  `json:"userId"`
	Email             string     `json:"email"`
	ProviderOrderCode *int64     `json:"providerOrderCode"`
	ProviderStatus    *string    `json:"providerStatus"`
	ProviderCheckedAt *time.Time `json:"providerCheckedAt"`
	ProviderChecks    int32      `json:"providerChecks"`
	ProviderError     *string    `json:"providerError"`
	ClosedAt          *time.Time `json:"closedAt"`
}

func toAdminOrderJSON(o sqlcgen.PaymentOrder, email string, now time.Time) adminOrderJSON {
	j := toOrderJSON(o, now, nil)
	j.PayOS = nil // the checkout is the learner's
	return adminOrderJSON{orderJSON: j, UserID: o.UserID, Email: email,
		ProviderOrderCode: repository.Int8Ptr(o.ProviderOrderCode), ProviderStatus: textPtr(o.ProviderStatus.String, o.ProviderStatus.Valid),
		ProviderCheckedAt: repository.TimePtr(o.ProviderCheckedAt), ProviderChecks: o.ProviderChecks,
		ProviderError: textPtr(o.ProviderError.String, o.ProviderError.Valid), ClosedAt: repository.TimePtr(o.ClosedAt)}
}

type adminOrderListJSON struct {
	Items    []adminOrderJSON `json:"items"`
	Total    int64            `json:"total"`
	Page     int              `json:"page"`
	PageSize int              `json:"pageSize"`
}

func toAdminOrderListJSON(rows []sqlcgen.AdminListOrdersRow, total int64, page, size int, now time.Time) adminOrderListJSON {
	out := adminOrderListJSON{Items: make([]adminOrderJSON, 0, len(rows)), Total: total, Page: page, PageSize: size}
	for _, r := range rows {
		o := sqlcgen.PaymentOrder{ID: r.ID, Code: r.Code, UserID: r.UserID, PriceID: r.PriceID, PlanCode: r.PlanCode, Months: r.Months,
			AmountVnd: r.AmountVnd, Provider: r.Provider, Status: r.Status, PaymentRef: r.PaymentRef, PaidAt: r.PaidAt, PaidBy: r.PaidBy,
			ExpiresAt: r.ExpiresAt, CreatedAt: r.CreatedAt, ProviderOrderCode: r.ProviderOrderCode, ProviderRef: r.ProviderRef,
			ProviderStatus: r.ProviderStatus, ProviderCheckedAt: r.ProviderCheckedAt, ProviderChecks: r.ProviderChecks,
			ProviderError: r.ProviderError, ClosedAt: r.ClosedAt}
		out.Items = append(out.Items, toAdminOrderJSON(o, r.Email, now))
	}
	return out
}

// paymentTxnJSON: one provider transaction (admin order detail). Payer account: last 4 only.
type paymentTxnJSON struct {
	Reference           string    `json:"reference"`
	AmountVND           int64     `json:"amountVnd"`
	TransactionAt       *string   `json:"transactionAt"`
	CounterAccountName  *string   `json:"counterAccountName"`
	CounterAccountLast4 *string   `json:"counterAccountLast4"`
	CounterBank         *string   `json:"counterBank"`
	Source              string    `json:"source"`
	CreatedAt           time.Time `json:"createdAt"`
}

// webhookEventJSON: one webhook call (admin order detail). payload: as stored (masked).
type webhookEventJSON struct {
	ID          int64           `json:"id"`
	Reference   *string         `json:"reference"`
	AmountVND   *int64          `json:"amountVnd"`
	SignatureOK bool            `json:"signatureOk"`
	Outcome     *string         `json:"outcome"`
	Error       *string         `json:"error"`
	ReceivedAt  time.Time       `json:"receivedAt"`
	ProcessedAt *time.Time      `json:"processedAt"`
	Payload     json.RawMessage `json:"payload"`
}

// adminOrderDetailJSON: GET /api/admin/orders/:id.
type adminOrderDetailJSON struct {
	Order        adminOrderJSON     `json:"order"`
	Transactions []paymentTxnJSON   `json:"transactions"`
	Webhooks     []webhookEventJSON `json:"webhooks"`
	PayOSEnabled bool               `json:"payosEnabled"`
	// Codes: every payOS orderCode issued for the order (replaced ones after a failed or stale
	// link attempt stay watched by the reconcile job).
	Codes []orderCodeJSON `json:"codes"`
}

type orderCodeJSON struct {
	Code       int64      `json:"code"`
	CreatedAt  time.Time  `json:"createdAt"`
	ReplacedAt *time.Time `json:"replacedAt"`
	CheckedAt  *time.Time `json:"checkedAt"`
	LastStatus *string    `json:"lastStatus"`
}

func toAdminOrderDetailJSON(d *service.OrderDetail, now time.Time, payosOn bool) adminOrderDetailJSON {
	out := adminOrderDetailJSON{Order: toAdminOrderJSON(d.Order, d.Email, now), Transactions: make([]paymentTxnJSON, 0, len(d.Transactions)),
		Webhooks: make([]webhookEventJSON, 0, len(d.Webhooks)), PayOSEnabled: payosOn, Codes: make([]orderCodeJSON, 0, len(d.Codes))}
	for _, c := range d.Codes {
		out.Codes = append(out.Codes, orderCodeJSON{Code: c.ProviderOrderCode, CreatedAt: c.CreatedAt.Time.UTC(), ReplacedAt: repository.TimePtr(c.ReplacedAt),
			CheckedAt: repository.TimePtr(c.CheckedAt), LastStatus: textPtr(c.LastStatus.String, c.LastStatus.Valid)})
	}
	for _, t := range d.Transactions {
		out.Transactions = append(out.Transactions, paymentTxnJSON{Reference: t.Reference, AmountVND: t.AmountVnd,
			TransactionAt: textPtr(t.TransactionAt.String, t.TransactionAt.Valid), CounterAccountName: textPtr(t.CounterAccountName.String, t.CounterAccountName.Valid),
			CounterAccountLast4: textPtr(t.CounterAccountLast4.String, t.CounterAccountLast4.Valid), CounterBank: textPtr(t.CounterBank.String, t.CounterBank.Valid),
			Source: t.Source, CreatedAt: t.CreatedAt.Time.UTC()})
	}
	for _, w := range d.Webhooks {
		payload := withoutSignature(w.Payload)
		out.Webhooks = append(out.Webhooks, webhookEventJSON{ID: w.ID, Reference: textPtr(w.Reference.String, w.Reference.Valid),
			AmountVND: repository.Int8Ptr(w.AmountVnd), SignatureOK: w.SignatureOk, Outcome: textPtr(w.Outcome.String, w.Outcome.Valid),
			Error: textPtr(w.Error.String, w.Error.Valid), ReceivedAt: w.ReceivedAt.Time.UTC(), ProcessedAt: repository.TimePtr(w.ProcessedAt), Payload: payload})
	}
	return out
}

// withoutSignature is a stored webhook payload without any top-level "signature" (new rows
// never store it; this keeps it out of the admin API for any row that has one).
func withoutSignature(raw []byte) json.RawMessage {
	if len(raw) == 0 {
		return json.RawMessage(`{}`)
	}
	var m map[string]json.RawMessage
	if err := json.Unmarshal(raw, &m); err != nil {
		return json.RawMessage(`{}`)
	}
	if _, ok := m["signature"]; !ok {
		return json.RawMessage(raw)
	}
	delete(m, "signature")
	out, err := json.Marshal(m)
	if err != nil {
		return json.RawMessage(`{}`)
	}
	return out
}

// checkNowJSON: POST /api/admin/orders/:id/check.
type checkNowJSON struct {
	Order     adminOrderJSON `json:"order"`
	Checked   bool           `json:"checked"`
	Throttled bool           `json:"throttled"`
	Status    string         `json:"providerStatus"`
	Outcome   string         `json:"outcome"`
	Error     string         `json:"error"`
	// AmountPaid: what payOS reports as paid (read-only check of a mismatch order).
	AmountPaid int64 `json:"amountPaid"`
}

// learnerOrderJSON: GET /api/billing/orders/:id (the order page polls it).
type learnerOrderJSON struct {
	Order        orderJSON  `json:"order"`
	PremiumUntil *time.Time `json:"premiumUntil"`
	PollAfterMs  int        `json:"pollAfterMs"` // when to ask again (0 = done)
	LinkPending  bool       `json:"linkPending"` // payOS link still being made
}

// alertJSON: an open owner alert (GET /api/admin/alerts).
type alertJSON struct {
	ID                int64           `json:"id"`
	Kind              string          `json:"kind"`
	OrderID           *uuid.UUID      `json:"orderId"`
	OrderCode         *string         `json:"orderCode"`
	Email             *string         `json:"email"`
	ProviderOrderCode *int64          `json:"providerOrderCode"`
	AmountVND         *int64          `json:"amountVnd"`
	Reference         *string         `json:"reference"`
	Detail            json.RawMessage `json:"detail"`
	CreatedAt         time.Time       `json:"createdAt"` // first seen
	// Count: failed payOS calls an outage alert stands for (1 for money alerts); LastSeenAt:
	// the last one (null for money alerts).
	Count      int        `json:"count"`
	LastSeenAt *time.Time `json:"lastSeenAt"`
}

type alertsJSON struct {
	Items []alertJSON `json:"items"`
	Total int64       `json:"total"` // open alerts (items holds at most 200)
}

func toAlertsJSON(rows []service.AdminAlert, total int64) alertsJSON {
	out := alertsJSON{Items: make([]alertJSON, 0, len(rows)), Total: total}
	for _, r := range rows {
		detail := json.RawMessage(r.Detail)
		if len(detail) == 0 {
			detail = json.RawMessage(`{}`)
		}
		out.Items = append(out.Items, alertJSON{ID: r.ID, Kind: r.Kind, OrderID: repository.UUIDPtr(r.OrderID),
			OrderCode: textPtr(r.OrderCode.String, r.OrderCode.Valid), Email: textPtr(r.Email.String, r.Email.Valid),
			ProviderOrderCode: repository.Int8Ptr(r.ProviderOrderCode), AmountVND: repository.Int8Ptr(r.AmountVnd),
			Reference: textPtr(r.Reference.String, r.Reference.Valid), Detail: detail, CreatedAt: r.CreatedAt.Time.UTC(),
			Count: int(r.Occurrences), LastSeenAt: utcPtr(repository.TimePtr(r.LastSeenAt))})
	}
	return out
}

// markPaidJSON: POST /api/admin/orders/:id/mark-paid.
type markPaidJSON struct {
	Order       orderJSON `json:"order"`
	AlreadyPaid bool      `json:"alreadyPaid"`
}

// subscriptionJSON: one block (admin user billing, grant answer).
type subscriptionJSON struct {
	ID         uuid.UUID  `json:"id"`
	Plan       string     `json:"plan"`
	Source     string     `json:"source"`
	Campaign   *string    `json:"campaign"`
	StartsAt   time.Time  `json:"startsAt"`
	EndsAt     time.Time  `json:"endsAt"`
	AmountVND  *int64     `json:"amountVnd"`
	PaymentRef *string    `json:"paymentRef"`
	Reason     *string    `json:"reason"`
	OrderID    *uuid.UUID `json:"orderId"`
	CanceledAt *time.Time `json:"canceledAt"`
	CreatedAt  time.Time  `json:"createdAt"`
}

func toSubscriptionJSON(s sqlcgen.Subscription) subscriptionJSON {
	var amount *int64
	if s.AmountVnd.Valid {
		v := s.AmountVnd.Int64
		amount = &v
	}
	return subscriptionJSON{
		ID: s.ID, Plan: s.PlanCode, Source: s.Source, Campaign: textPtr(s.Campaign.String, s.Campaign.Valid),
		StartsAt: s.StartsAt.Time.UTC(), EndsAt: s.EndsAt.Time.UTC(), AmountVND: amount,
		PaymentRef: textPtr(s.PaymentRef.String, s.PaymentRef.Valid), Reason: textPtr(s.Reason.String, s.Reason.Valid),
		OrderID: repository.UUIDPtr(s.OrderID), CanceledAt: repository.TimePtr(s.CanceledAt), CreatedAt: s.CreatedAt.Time.UTC(),
	}
}

// adminUserBillingJSON: GET /api/admin/users/:id/billing.
type adminUserBillingJSON struct {
	Entitlements  entitlementsJSON   `json:"entitlements"`
	Subscriptions []subscriptionJSON `json:"subscriptions"`
	Orders        []orderJSON        `json:"orders"`
	CostMonthVND  float64            `json:"costMonthVnd"`
}

func toAdminUserBillingJSON(b *service.UserBilling) adminUserBillingJSON {
	out := adminUserBillingJSON{Entitlements: toEntitlementsJSON(b.Entitlements), Subscriptions: make([]subscriptionJSON, 0, len(b.Subscriptions)),
		Orders: make([]orderJSON, 0, len(b.Orders)), CostMonthVND: roundVND(b.CostMonthVND)}
	for _, s := range b.Subscriptions {
		out.Subscriptions = append(out.Subscriptions, toSubscriptionJSON(s))
	}
	for _, o := range b.Orders {
		out.Orders = append(out.Orders, toOrderJSON(o, b.Entitlements.Now, nil))
	}
	return out
}

func roundVND(f float64) float64 { return float64(int64(f + 0.5)) }

// usageReportJSON: GET /api/admin/usage.
type usageDayJSON struct {
	Day     string  `json:"day"`
	Metric  string  `json:"metric"`
	Calls   int64   `json:"calls"`
	Covered int64   `json:"covered"`
	CostVND float64 `json:"costVnd"`
}

type costlyUserJSON struct {
	UserID  uuid.UUID `json:"userId"`
	Email   string    `json:"email"`
	Calls   int64     `json:"calls"`
	CostVND float64   `json:"costVnd"`
}

type costsJSON struct {
	SpeechPerSecond float64 `json:"speechPerSecond"`
	TTSPerChar      float64 `json:"ttsPerChar"`
	LLMFeedback     float64 `json:"llmFeedback"`
	LLMGrading      float64 `json:"llmGrading"`
	LLMLesson       float64 `json:"llmLesson"`
}

type usageReportJSON struct {
	From     string             `json:"from"`
	Days     []usageDayJSON     `json:"days"`
	Totals   map[string]float64 `json:"totals"`
	TotalVND float64            `json:"totalVnd"`
	Top      []costlyUserJSON   `json:"top"`
	Costs    costsJSON          `json:"costs"`
}

func toCostlyUsersJSON(us []service.CostlyUser) []costlyUserJSON {
	out := make([]costlyUserJSON, 0, len(us))
	for _, u := range us {
		out = append(out, costlyUserJSON{UserID: u.UserID, Email: u.Email, Calls: u.Calls, CostVND: roundVND(u.CostVND)})
	}
	return out
}

func toUsageReportJSON(r *service.UsageReport) usageReportJSON {
	out := usageReportJSON{From: r.From.Format(time.DateOnly), Days: make([]usageDayJSON, 0, len(r.Days)), Totals: map[string]float64{},
		TotalVND: roundVND(r.TotalVND), Top: toCostlyUsersJSON(r.Top),
		Costs: costsJSON{SpeechPerSecond: r.Costs.SpeechPerSecond, TTSPerChar: r.Costs.TTSPerChar, LLMFeedback: r.Costs.LLMFeedback,
			LLMGrading: r.Costs.LLMGrading, LLMLesson: r.Costs.LLMLesson}}
	for _, d := range r.Days {
		out.Days = append(out.Days, usageDayJSON{Day: d.Day.Format(time.DateOnly), Metric: d.Metric, Calls: d.Calls, Covered: d.Covered, CostVND: roundVND(d.CostVND)})
	}
	for k, v := range r.Totals {
		out.Totals[k] = roundVND(v)
	}
	return out
}

// overviewJSON: GET /api/admin/overview. Rates are 0..1 (null when the base is 0).
type rateJSON struct {
	Count int64    `json:"count"`
	Base  int64    `json:"base"`
	Rate  *float64 `json:"rate"`
}

func rate(n, base int64) rateJSON {
	r := rateJSON{Count: n, Base: base}
	if base > 0 {
		v := float64(n) / float64(base)
		r.Rate = &v
	}
	return r
}

type overviewJSON struct {
	Signups30d        int64            `json:"signups30d"`
	Signups7d         int64            `json:"signups7d"`
	Activation        rateJSON         `json:"activation"`
	D1                rateJSON         `json:"d1"`
	D7                rateJSON         `json:"d7"`
	D30               rateJSON         `json:"d30"`
	Active7d          int64            `json:"active7d"`
	Active30d         int64            `json:"active30d"`
	TrialToPaid       rateJSON         `json:"trialToPaid"`
	Renewal           rateJSON         `json:"renewal"`
	Revenue30dVND     int64            `json:"revenue30dVnd"`
	Payers30d         int64            `json:"payers30d"`
	PremiumNow        int64            `json:"premiumNow"`
	TrialNow          int64            `json:"trialNow"`
	PaywallUsers7d    int64            `json:"paywallUsers7d"`
	PaywallShown30d   int64            `json:"paywallShown30d"`
	UpgradeClicked30d int64            `json:"upgradeClicked30d"`
	OrdersCreated30d  int64            `json:"ordersCreated30d"`
	OrdersPaid30d     int64            `json:"ordersPaid30d"`
	OrdersPending     int64            `json:"ordersPending"`
	AICost30dVND      float64          `json:"aiCost30dVnd"`
	CostPerActiveVND  float64          `json:"costPerActiveVnd"`
	CostAlerts        []costlyUserJSON `json:"costAlerts"`
	CostAlertVND      int              `json:"costAlertVnd"`
}

func toOverviewJSON(o *service.Overview) overviewJSON {
	k := o.KPI
	return overviewJSON{
		Signups30d: k.Signups30d, Signups7d: k.Signups7d, Activation: rate(k.Activated, k.ActivationBase),
		D1: rate(k.D1Retained, k.D1Base), D7: rate(k.D7Retained, k.D7Base), D30: rate(k.D30Retained, k.D30Base),
		Active7d: k.Active7d, Active30d: k.Active30d, TrialToPaid: rate(k.TrialsConverted, k.TrialsEnded), Renewal: rate(k.Renewed, k.RenewalsDue),
		Revenue30dVND: k.Revenue30dVnd, Payers30d: k.Payers30d, PremiumNow: k.PremiumNow, TrialNow: k.TrialNow,
		PaywallUsers7d: k.PaywallUsers7d, PaywallShown30d: k.PaywallShown30d, UpgradeClicked30d: k.UpgradeClicked30d,
		OrdersCreated30d: k.OrdersCreated30d, OrdersPaid30d: k.OrdersPaid30d, OrdersPending: k.OrdersPending,
		AICost30dVND: roundVND(o.AICost30dVND), CostPerActiveVND: roundVND(o.CostPerActiveVND), CostAlerts: toCostlyUsersJSON(o.CostAlerts),
		CostAlertVND: service.CostAlertVND,
	}
}
