package service

import (
	"context"
	"crypto/rand"
	"errors"
	"fmt"
	"math/big"
	"net/url"
	"sort"
	"strings"
	"time"

	"github.com/google/uuid"

	"englishapp/backend/internal/domain"
	"englishapp/backend/internal/repository"
	"englishapp/backend/internal/repository/sqlcgen"
)

// BillingService: plans & prices, grants, counter resets, manual VietQR orders, the founding
// grant and the admin reports (SUB-001 P2). Every admin write is one transaction with its
// audit row.

// Audit actions of P2.
const (
	AuditSubscriptionGrant = "subscription.grant"
	AuditUsageReset        = "usage.reset"
	AuditPlansUpdate       = "plans.update"
	AuditOrderPaid         = "order.paid"
	AuditOrderCancel       = "order.cancel"
)

// Errors of the billing service (handlers map them to answers).
var (
	ErrBillingBadInput  = errors.New("invalid input")
	ErrPaymentsOff      = errors.New("payments are not configured")
	ErrPriceUnavailable = errors.New("price not available")
	ErrTooManyOrders    = errors.New("too many open orders")
	ErrOrderNotFound    = errors.New("order not found")
	ErrOrderState       = errors.New("order cannot change in this state")
)

const (
	// OrderTTL: how long a manual order waits for its transfer (matched by hand).
	OrderTTL = 3 * 24 * time.Hour
	// MaxOpenOrders per learner.
	MaxOpenOrders = 3
	// FoundingWindow: founding prices are sold within this time of the founding grant;
	// FoundingRenewal: renewals keep the founding price this long after the grant.
	FoundingWindow  = 30 * 24 * time.Hour
	FoundingRenewal = 365 * 24 * time.Hour
	// MaxGrantDays bounds one admin grant.
	MaxGrantDays = 400
)

// BankConfig is the account of the VietQR transfer page (env BANK_BIN, BANK_ACCOUNT_NO,
// BANK_ACCOUNT_NAME). Any empty = the payment feature is off.
type BankConfig struct {
	BIN, AccountNo, AccountName string
}

// Enabled reports whether all three are set.
func (b BankConfig) Enabled() bool {
	return b.BIN != "" && b.AccountNo != "" && b.AccountName != ""
}

// Costs are the provider prices of the cost estimate, in VND (config COST_*; defaults from
// the business review §3, estimates until the invoices show the real figures).
type Costs struct {
	SpeechPerSecond float64 // Azure pronunciation + prosody, ~$1.6/h
	TTSPerChar      float64 // Azure neural TTS, $15 per 1M chars
	TTSPerClip      float64 // a TTS clip whose length was not measured (~100 chars)
	SpeechPerCall   float64 // a scoring whose audio length was not measured (~6 s)
	LLMFeedback     float64 // one ai_feedback call
	LLMGrading      float64 // one IELTS answer graded by the LLM
	LLMLesson       float64 // one AI listening lesson (LLM + TTS)
}

// DefaultCosts are the business review estimates (USD→VND 26,100).
var DefaultCosts = Costs{SpeechPerSecond: 11.6, TTSPerChar: 0.39, TTSPerClip: 40, SpeechPerCall: 70,
	LLMFeedback: 300, LLMGrading: 550, LLMLesson: 1500}

// Cost estimates the VND cost of units of a metric.
func (c Costs) Cost(metric, unit string, calls int64, units float64) float64 {
	switch unit {
	case "seconds":
		return units * c.SpeechPerSecond
	case "chars":
		return units * c.TTSPerChar
	}
	n := float64(calls)
	switch metric {
	case MetricSpeech:
		return n * c.SpeechPerCall
	case MetricTTS:
		return n * c.TTSPerClip
	case MetricGrading:
		return n * c.LLMGrading
	case MetricFeedback:
		return n * c.LLMFeedback
	case MetricLessons:
		return n * c.LLMLesson
	}
	return 0
}

// BillingService is the P2 admin and payment logic.
type BillingService struct {
	db    *repository.Billing
	ent   *EntitlementService
	bank  BankConfig
	costs Costs
}

// NewBillingService returns the service.
func NewBillingService(db *repository.Billing, ent *EntitlementService, bank BankConfig, costs Costs) *BillingService {
	return &BillingService{db: db, ent: ent, bank: bank, costs: costs}
}

// Bank is the transfer account (Enabled() false = the feature is off).
func (s *BillingService) Bank() BankConfig { return s.bank }

// Catalog is plans, prices and limits.
type Catalog struct {
	Plans  []sqlcgen.Plan
	Prices []sqlcgen.PlanPrice
	Limits []sqlcgen.PlanLimit
}

// Catalog reads every plan, price and limit.
func (s *BillingService) Catalog(ctx context.Context) (*Catalog, error) {
	plans, err := s.db.ListPlans(ctx)
	if err != nil {
		return nil, err
	}
	prices, err := s.db.ListPlanPrices(ctx)
	if err != nil {
		return nil, err
	}
	limits, err := s.db.ListPlanLimits(ctx)
	if err != nil {
		return nil, err
	}
	return &Catalog{Plans: plans, Prices: prices, Limits: limits}, nil
}

// FoundingEligible reports whether the user may buy a founding price now: within 30 days of
// their founding grant, or (renewal) within 12 months of it after a paid founding order.
func (s *BillingService) FoundingEligible(ctx context.Context, userID uuid.UUID) (bool, *time.Time, error) {
	g, err := s.db.FoundingGrantAt(ctx, userID)
	if err != nil {
		return false, nil, err
	}
	if !g.Valid {
		return false, nil, nil
	}
	now := s.ent.Now()
	until := g.Time.Add(FoundingWindow)
	if now.Before(until) {
		return true, &until, nil
	}
	if now.Before(g.Time.Add(FoundingRenewal)) {
		orders, err := s.db.ListUserOrders(ctx, userID)
		if err != nil {
			return false, nil, err
		}
		for _, o := range orders {
			if o.Status == "paid" && strings.HasPrefix(o.PriceID, "founding_") {
				r := g.Time.Add(FoundingRenewal)
				return true, &r, nil
			}
		}
	}
	return false, nil, nil
}

// --- grants and counters (admin) ---

// GrantInput is an admin grant of plan days (optionally a manual payment).
type GrantInput struct {
	Plan       string
	Days       int
	Reason     string
	AmountVND  *int64 // set = a manual payment (source manual_payment, counts as revenue)
	PaymentRef string
	Campaign   string // e.g. "founding"
}

// Grant appends a block of plan days for the user, starting at the end of their current
// block of that plan (or now). Audited.
func (s *BillingService) Grant(ctx context.Context, actor *Actor, userID uuid.UUID, in GrantInput) (*sqlcgen.Subscription, error) {
	in.Reason = strings.TrimSpace(in.Reason)
	in.PaymentRef = strings.TrimSpace(in.PaymentRef)
	if in.Plan == "" {
		in.Plan = PlanPremium
	}
	if in.Plan != PlanPremium || in.Days < 1 || in.Days > MaxGrantDays || in.Reason == "" ||
		len(in.Reason) > 500 || len(in.PaymentRef) > 120 || (in.AmountVND != nil && (*in.AmountVND < 0 || *in.AmountVND > 100_000_000)) {
		return nil, ErrBillingBadInput
	}
	var out sqlcgen.Subscription
	err := s.db.InTx(ctx, func(tx *repository.Billing) error {
		target, err := tx.LockUserForBilling(ctx, userID)
		if err != nil {
			if repository.IsNoRows(err) {
				return ErrUserNotFound
			}
			return err
		}
		// Same rule as every admin change (P1): nobody grants to their own account, and an
		// admin cannot grant to another admin or the owner. The CLI (actor nil) may.
		if actor != nil {
			if err := mayAct(*actor, &domain.User{ID: target.ID, Role: target.Role}); err != nil {
				return err
			}
		}
		sub, err := s.appendBlock(ctx, tx, userID, in.Plan, func(start time.Time) time.Time {
			return start.Add(time.Duration(in.Days) * 24 * time.Hour)
		}, blockMeta{source: grantSource(in), campaign: in.Campaign, amount: in.AmountVND, ref: in.PaymentRef, reason: in.Reason, actor: actorID(actor)})
		if err != nil {
			return err
		}
		out = sub
		return tx.InsertAudit(ctx, domain.AuditRecord{
			ActorID: actorID(actor), Action: AuditSubscriptionGrant, TargetType: "user", TargetID: userID.String(),
			Detail: map[string]any{
				"plan": in.Plan, "days": in.Days, "reason": in.Reason, "amountVnd": in.AmountVND, "paymentRef": in.PaymentRef,
				"campaign": in.Campaign, "startsAt": sub.StartsAt.Time.UTC().Format(time.RFC3339), "endsAt": sub.EndsAt.Time.UTC().Format(time.RFC3339),
			},
			IP: actorIP(actor),
		})
	})
	if err != nil {
		return nil, err
	}
	return &out, nil
}

func grantSource(in GrantInput) string {
	if in.AmountVND != nil && *in.AmountVND > 0 {
		return "manual_payment"
	}
	return "grant"
}

func actorID(a *Actor) *uuid.UUID {
	if a == nil {
		return nil
	}
	id := a.ID
	return &id
}

func actorIP(a *Actor) string {
	if a == nil {
		return ""
	}
	return a.IP
}

type blockMeta struct {
	source, campaign, ref, reason string
	amount                        *int64
	order                         *uuid.UUID
	actor                         *uuid.UUID
}

// appendBlock inserts a block that starts at max(now, end of the user's latest block of the
// plan) and ends at end(start). Call inside a transaction holding the user lock.
func (s *BillingService) appendBlock(ctx context.Context, tx *repository.Billing, userID uuid.UUID, plan string, end func(time.Time) time.Time, m blockMeta) (sqlcgen.Subscription, error) {
	now := s.ent.Now()
	start := now
	last, err := tx.LatestPlanEnd(ctx, sqlcgen.LatestPlanEndParams{UserID: userID, PlanCode: plan})
	if err != nil {
		return sqlcgen.Subscription{}, err
	}
	if last.Valid && last.Time.After(start) {
		start = last.Time
	}
	return tx.InsertSubscription(ctx, sqlcgen.InsertSubscriptionParams{
		UserID: userID, PlanCode: plan, Source: m.source, StartsAt: repository.TS(start), EndsAt: repository.TS(end(start)),
		Campaign: repository.Text(m.campaign), OrderID: repository.UUIDParam(m.order), AmountVnd: repository.Int8(m.amount),
		PaymentRef: repository.Text(m.ref), Reason: repository.Text(m.reason), CreatedBy: repository.UUIDParam(m.actor),
		CreatedAt: repository.TS(now),
	})
}

// ResetUsage clears the user's current counters of metric (every period of their plan).
// Audited with what was cleared.
func (s *BillingService) ResetUsage(ctx context.Context, actor Actor, userID uuid.UUID, metric string) (int, error) {
	if !ValidMetric(metric) {
		return 0, ErrBillingBadInput
	}
	cleared := 0
	err := s.db.InTx(ctx, func(tx *repository.Billing) error {
		target, err := tx.LockUserForBilling(ctx, userID)
		if err != nil {
			if repository.IsNoRows(err) {
				return ErrUserNotFound
			}
			return err
		}
		if err := mayAct(actor, &domain.User{ID: target.ID, Role: target.Role}); err != nil {
			return err
		}
		st, _, err := s.ent.stateOn(ctx, tx, userID)
		if err != nil {
			return err
		}
		now := s.ent.Now()
		var detail []map[string]any
		for _, p := range []string{PeriodDay, PeriodMonth, PeriodTotal} {
			start := periodStart(p, now, st)
			n, err := tx.ResetUsage(ctx, sqlcgen.ResetUsageParams{UserID: userID, Metric: metric, Period: p, PeriodStart: repository.Date(start)})
			if err != nil {
				return err
			}
			if n > 0 {
				cleared += int(n)
				detail = append(detail, map[string]any{"period": p, "start": start.Format(time.DateOnly)})
			}
		}
		return tx.InsertAudit(ctx, domain.AuditRecord{
			ActorID: &actor.ID, Action: AuditUsageReset, TargetType: "user", TargetID: userID.String(),
			Detail: map[string]any{"metric": metric, "cleared": detail}, IP: actor.IP,
		})
	})
	return cleared, err
}

// --- plans & limits (owner) ---

// LimitChange sets one plan limit (Max nil = delete the row).
type LimitChange struct {
	Plan, Metric, Period string
	Max                  *int
}

// PriceChange sets one price.
type PriceChange struct {
	ID       string
	PriceVND int64
	Active   bool
}

// UpdatePlans applies limit and price changes in one transaction with one audit row that
// lists every change (before → after). Prices change for new orders only (orders copy the
// amount at creation).
func (s *BillingService) UpdatePlans(ctx context.Context, actor Actor, limits []LimitChange, prices []PriceChange, reason string) error {
	reason = strings.TrimSpace(reason)
	if reason == "" || len(reason) > 500 || len(limits)+len(prices) == 0 || len(limits) > 200 || len(prices) > 50 {
		return ErrBillingBadInput
	}
	return s.db.InTx(ctx, func(tx *repository.Billing) error {
		cat, err := (&BillingService{db: tx}).Catalog(ctx)
		if err != nil {
			return err
		}
		plans := map[string]bool{}
		for _, p := range cat.Plans {
			plans[p.Code] = true
		}
		before := map[string]int32{}
		for _, l := range cat.Limits {
			before[l.PlanCode+"/"+l.Metric+"/"+l.Period] = l.MaxUnits
		}
		priceBefore := map[string]sqlcgen.PlanPrice{}
		for _, p := range cat.Prices {
			priceBefore[p.ID] = p
		}
		var changes []map[string]any
		for _, l := range limits {
			if !plans[l.Plan] || !ValidMetric(l.Metric) || !ValidPeriod(l.Period) || (l.Max != nil && (*l.Max < Unlimited || *l.Max > 100000)) {
				return ErrBillingBadInput
			}
			key := l.Plan + "/" + l.Metric + "/" + l.Period
			old, had := before[key]
			ch := map[string]any{"limit": key}
			if had {
				ch["from"] = old
			}
			if l.Max == nil {
				if err := tx.DeletePlanLimit(ctx, sqlcgen.DeletePlanLimitParams{PlanCode: l.Plan, Metric: l.Metric, Period: l.Period}); err != nil {
					return err
				}
				ch["to"] = nil
			} else {
				if had && old == int32(*l.Max) {
					continue
				}
				if err := tx.UpsertPlanLimit(ctx, sqlcgen.UpsertPlanLimitParams{PlanCode: l.Plan, Metric: l.Metric, Period: l.Period, MaxUnits: int32(*l.Max)}); err != nil {
					return err
				}
				ch["to"] = *l.Max
			}
			changes = append(changes, ch)
		}
		for _, p := range prices {
			old, ok := priceBefore[p.ID]
			if !ok || p.PriceVND < 0 || p.PriceVND > 100_000_000 {
				return ErrBillingBadInput
			}
			if old.PriceVnd == p.PriceVND && old.Active == p.Active {
				continue
			}
			if _, err := tx.UpdatePlanPrice(ctx, sqlcgen.UpdatePlanPriceParams{ID: p.ID, PriceVnd: p.PriceVND, Active: p.Active}); err != nil {
				return err
			}
			changes = append(changes, map[string]any{"price": p.ID, "from": old.PriceVnd, "to": p.PriceVND, "activeFrom": old.Active, "activeTo": p.Active})
		}
		if len(changes) == 0 {
			return nil
		}
		return tx.InsertAudit(ctx, domain.AuditRecord{
			ActorID: &actor.ID, Action: AuditPlansUpdate, TargetType: "plan", TargetID: "catalog",
			Detail: map[string]any{"reason": reason, "changes": changes}, IP: actor.IP,
		})
	})
}

// --- manual orders ---

// VietQR is what the transfer page shows.
type VietQR struct {
	BankBIN, AccountNo, AccountName string
	Amount                          int64
	Content                         string // the transfer memo = the order code
	ImageURL                        string // VietQR Quick Link image
}

// VietQRFor builds the transfer data of an order.
func (s *BillingService) VietQRFor(o sqlcgen.PaymentOrder) *VietQR {
	if !s.bank.Enabled() {
		return nil
	}
	q := url.Values{}
	q.Set("amount", fmt.Sprint(o.AmountVnd))
	q.Set("addInfo", o.Code)
	q.Set("accountName", s.bank.AccountName)
	img := fmt.Sprintf("https://img.vietqr.io/image/%s-%s-compact2.png?%s",
		url.PathEscape(s.bank.BIN), url.PathEscape(s.bank.AccountNo), q.Encode())
	return &VietQR{BankBIN: s.bank.BIN, AccountNo: s.bank.AccountNo, AccountName: s.bank.AccountName,
		Amount: o.AmountVnd, Content: o.Code, ImageURL: img}
}

const orderCodeAlphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789" // no 0/O, 1/I

func newOrderCode() (string, error) {
	b := make([]byte, 6)
	for i := range b {
		n, err := rand.Int(rand.Reader, big.NewInt(int64(len(orderCodeAlphabet))))
		if err != nil {
			return "", err
		}
		b[i] = orderCodeAlphabet[n.Int64()]
	}
	return "SPK" + string(b), nil
}

// CreateOrder opens a manual order for a price (or returns the learner's open order for the
// same price, so the memo stays the same). Founding prices need FoundingEligible.
func (s *BillingService) CreateOrder(ctx context.Context, userID uuid.UUID, priceID string) (*sqlcgen.PaymentOrder, bool, error) {
	if !s.bank.Enabled() {
		return nil, false, ErrPaymentsOff
	}
	price, err := s.db.GetPlanPrice(ctx, priceID)
	if repository.IsNoRows(err) || (err == nil && !price.Active) {
		return nil, false, ErrPriceUnavailable
	}
	if err != nil {
		return nil, false, err
	}
	if price.Founding {
		ok, _, err := s.FoundingEligible(ctx, userID)
		if err != nil {
			return nil, false, err
		}
		if !ok {
			return nil, false, ErrPriceUnavailable
		}
	}
	now := s.ent.Now()
	if o, err := s.db.FindPendingOrder(ctx, sqlcgen.FindPendingOrderParams{UserID: userID, PriceID: priceID, Now: repository.TS(now)}); err == nil {
		return &o, false, nil
	} else if !repository.IsNoRows(err) {
		return nil, false, err
	}
	open, err := s.db.CountOpenOrders(ctx, sqlcgen.CountOpenOrdersParams{UserID: userID, Now: repository.TS(now)})
	if err != nil {
		return nil, false, err
	}
	if open >= MaxOpenOrders {
		return nil, false, ErrTooManyOrders
	}
	for i := 0; i < 5; i++ {
		code, err := newOrderCode()
		if err != nil {
			return nil, false, err
		}
		o, err := s.db.CreateOrder(ctx, sqlcgen.CreateOrderParams{
			Code: code, UserID: userID, PriceID: price.ID, PlanCode: price.PlanCode, Months: price.Months,
			AmountVnd: price.PriceVnd, ExpiresAt: repository.TS(now.Add(OrderTTL)), CreatedAt: repository.TS(now),
		})
		if repository.IsUniqueViolation(err) {
			continue
		}
		if err != nil {
			return nil, false, err
		}
		uid := userID
		_ = s.ent.Event(ctx, &uid, EventOrderCreated, map[string]any{"priceId": price.ID, "amountVnd": price.PriceVnd})
		return &o, true, nil
	}
	return nil, false, errors.New("could not pick a unique order code")
}

// MyOrders lists the learner's last orders.
func (s *BillingService) MyOrders(ctx context.Context, userID uuid.UUID) ([]sqlcgen.PaymentOrder, error) {
	return s.db.ListUserOrders(ctx, userID)
}

// OrderFilter filters the admin order list.
type OrderFilter struct {
	Status, Query string
	Limit, Offset int
}

// AdminOrders lists orders for the admin.
func (s *BillingService) AdminOrders(ctx context.Context, f OrderFilter) ([]sqlcgen.AdminListOrdersRow, int64, error) {
	q := strings.TrimSpace(f.Query)
	if q != "" {
		q = strings.NewReplacer(`\`, `\\`, `%`, `\%`, `_`, `\_`).Replace(q)
	}
	total, err := s.db.AdminCountOrders(ctx, sqlcgen.AdminCountOrdersParams{Status: repository.Text(f.Status), Q: repository.Text(q)})
	if err != nil {
		return nil, 0, err
	}
	rows, err := s.db.AdminListOrders(ctx, sqlcgen.AdminListOrdersParams{
		Status: repository.Text(f.Status), Q: repository.Text(q), PageSize: int32(f.Limit), PageOffset: int32(f.Offset),
	})
	return rows, total, err
}

// MarkPaid marks a manual order paid and grants its plan months, in one transaction with an
// audit row. Idempotent: an order that is already paid is returned as it is (alreadyPaid),
// with no second block (also guarded by subscriptions.order_id UNIQUE).
func (s *BillingService) MarkPaid(ctx context.Context, actor Actor, orderID uuid.UUID, paymentRef, reason string) (*sqlcgen.PaymentOrder, bool, error) {
	paymentRef, reason = strings.TrimSpace(paymentRef), strings.TrimSpace(reason)
	if len(paymentRef) > 120 || len(reason) > 500 {
		return nil, false, ErrBillingBadInput
	}
	var out sqlcgen.PaymentOrder
	already := false
	err := s.db.InTx(ctx, func(tx *repository.Billing) error {
		o, err := tx.LockOrder(ctx, orderID)
		if repository.IsNoRows(err) {
			return ErrOrderNotFound
		}
		if err != nil {
			return err
		}
		switch o.Status {
		case "paid":
			out, already = o, true
			return nil
		case "refunded":
			return ErrOrderState
		}
		if _, err := tx.LockUserForBilling(ctx, o.UserID); err != nil {
			return err
		}
		oid, amount := o.ID, o.AmountVnd
		months := int(o.Months)
		sub, err := s.appendBlock(ctx, tx, o.UserID, o.PlanCode, func(start time.Time) time.Time {
			return start.AddDate(0, months, 0)
		}, blockMeta{source: "manual_payment", amount: &amount, ref: paymentRef, reason: reason, order: &oid, actor: &actor.ID})
		if err != nil {
			return err
		}
		paid, err := tx.MarkOrderPaid(ctx, sqlcgen.MarkOrderPaidParams{
			ID: o.ID, Now: repository.TS(s.ent.Now()), PaidBy: repository.UUIDParam(&actor.ID), PaymentRef: repository.Text(paymentRef),
		})
		if err != nil {
			return err
		}
		out = paid
		return tx.InsertAudit(ctx, domain.AuditRecord{
			ActorID: &actor.ID, Action: AuditOrderPaid, TargetType: "order", TargetID: o.ID.String(),
			Detail: map[string]any{
				"code": o.Code, "user": o.UserID.String(), "priceId": o.PriceID, "amountVnd": o.AmountVnd, "from": o.Status,
				"paymentRef": paymentRef, "reason": reason, "subscription": sub.ID.String(),
				"endsAt": sub.EndsAt.Time.UTC().Format(time.RFC3339),
			},
			IP: actor.IP,
		})
	})
	if err != nil {
		return nil, false, err
	}
	return &out, already, nil
}

// CancelOrder cancels a pending order. Audited.
func (s *BillingService) CancelOrder(ctx context.Context, actor Actor, orderID uuid.UUID, reason string) (*sqlcgen.PaymentOrder, error) {
	var out sqlcgen.PaymentOrder
	err := s.db.InTx(ctx, func(tx *repository.Billing) error {
		o, err := tx.CancelOrder(ctx, orderID)
		if repository.IsNoRows(err) {
			if _, err := tx.LockOrder(ctx, orderID); repository.IsNoRows(err) {
				return ErrOrderNotFound
			}
			return ErrOrderState
		}
		if err != nil {
			return err
		}
		out = o
		return tx.InsertAudit(ctx, domain.AuditRecord{
			ActorID: &actor.ID, Action: AuditOrderCancel, TargetType: "order", TargetID: o.ID.String(),
			Detail: map[string]any{"code": o.Code, "reason": strings.TrimSpace(reason)}, IP: actor.IP,
		})
	})
	if err != nil {
		return nil, err
	}
	return &out, nil
}

// --- founding grant (CLI) ---

// FoundingResult is what GrantFounding did.
type FoundingResult struct {
	Candidates int
	Granted    int
	Emails     []string
}

// GrantFounding gives every enabled account without a founding grant `days` of Premium
// (campaign "founding", source grant, audited with no actor). dryRun only lists them.
// Idempotent: a second run skips accounts that have one.
func (s *BillingService) GrantFounding(ctx context.Context, days int, dryRun bool) (*FoundingResult, error) {
	if days < 1 || days > 366 {
		return nil, ErrBillingBadInput
	}
	cands, err := s.db.ListFoundingCandidates(ctx)
	if err != nil {
		return nil, err
	}
	res := &FoundingResult{Candidates: len(cands)}
	for _, c := range cands {
		res.Emails = append(res.Emails, c.Email)
		if dryRun {
			continue
		}
		if _, err := s.Grant(ctx, nil, c.ID, GrantInput{Plan: PlanPremium, Days: days, Reason: "founding learner (api grant-founding)", Campaign: "founding"}); err != nil {
			return res, fmt.Errorf("grant %s: %w", c.Email, err)
		}
		res.Granted++
	}
	return res, nil
}

// --- reports ---

// UserBilling is the admin view of one user's plan: entitlements, blocks and orders.
type UserBilling struct {
	Entitlements  *Entitlements
	Subscriptions []sqlcgen.Subscription
	Orders        []sqlcgen.PaymentOrder
	CostMonthVND  float64
}

// UserBilling reads the admin view of a user.
func (s *BillingService) UserBilling(ctx context.Context, userID uuid.UUID) (*UserBilling, error) {
	ent, err := s.ent.Entitlements(ctx, userID)
	if err != nil {
		return nil, err
	}
	subs, err := s.db.ListUserSubscriptionsAll(ctx, userID)
	if err != nil {
		return nil, err
	}
	orders, err := s.db.ListUserOrders(ctx, userID)
	if err != nil {
		return nil, err
	}
	now := s.ent.Now().UTC()
	month := time.Date(now.Year(), now.Month(), 1, 0, 0, 0, 0, time.UTC)
	rows, err := s.db.UsageByUser(ctx, repository.TS(month))
	if err != nil {
		return nil, err
	}
	cost := 0.0
	for _, r := range rows {
		if r.UserID.Valid && uuid.UUID(r.UserID.Bytes) == userID {
			cost += s.costs.Cost(r.Metric, r.Unit, r.Calls, r.Units)
		}
	}
	return &UserBilling{Entitlements: ent, Subscriptions: subs, Orders: orders, CostMonthVND: cost}, nil
}

// UsageDay is one day × metric of the usage report.
type UsageDay struct {
	Day     time.Time
	Metric  string
	Calls   int64
	Covered int64
	CostVND float64
}

// CostlyUser is one row of the top users by estimated cost.
type CostlyUser struct {
	UserID  uuid.UUID
	Email   string
	Calls   int64
	CostVND float64
}

// UsageReport is the Usage & cost screen.
type UsageReport struct {
	From     time.Time
	Days     []UsageDay
	Totals   map[string]float64 // metric → VND
	TotalVND float64
	Top      []CostlyUser
	Costs    Costs
}

// Usage reports usage and estimated cost of the last `days` days.
func (s *BillingService) Usage(ctx context.Context, days int) (*UsageReport, error) {
	if days < 1 || days > 180 {
		days = 30
	}
	now := s.ent.Now().UTC()
	from := time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, time.UTC).AddDate(0, 0, -(days - 1))
	rows, err := s.db.UsageDaily(ctx, repository.TS(from))
	if err != nil {
		return nil, err
	}
	rep := &UsageReport{From: from, Totals: map[string]float64{}, Costs: s.costs}
	idx := map[string]int{}
	for _, r := range rows {
		key := r.Day.Time.Format(time.DateOnly) + "|" + r.Metric
		cost := s.costs.Cost(r.Metric, r.Unit, r.Calls, r.Units)
		i, ok := idx[key]
		if !ok {
			rep.Days = append(rep.Days, UsageDay{Day: r.Day.Time, Metric: r.Metric})
			i = len(rep.Days) - 1
			idx[key] = i
		}
		rep.Days[i].Calls += r.Calls
		rep.Days[i].Covered += r.Covered
		rep.Days[i].CostVND += cost
		rep.Totals[r.Metric] += cost
		rep.TotalVND += cost
	}
	top, _, err := s.costlyUsers(ctx, from)
	if err != nil {
		return nil, err
	}
	if len(top) > 10 {
		top = top[:10]
	}
	rep.Top = top
	return rep, nil
}

func (s *BillingService) costlyUsers(ctx context.Context, from time.Time) ([]CostlyUser, float64, error) {
	rows, err := s.db.UsageByUser(ctx, repository.TS(from))
	if err != nil {
		return nil, 0, err
	}
	by := map[uuid.UUID]*CostlyUser{}
	total := 0.0
	for _, r := range rows {
		if !r.UserID.Valid {
			continue
		}
		id := uuid.UUID(r.UserID.Bytes)
		u := by[id]
		if u == nil {
			u = &CostlyUser{UserID: id, Email: r.Email.String}
			by[id] = u
		}
		c := s.costs.Cost(r.Metric, r.Unit, r.Calls, r.Units)
		u.Calls += r.Calls
		u.CostVND += c
		total += c
	}
	out := make([]CostlyUser, 0, len(by))
	for _, u := range by {
		out = append(out, *u)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].CostVND > out[j].CostVND })
	return out, total, nil
}

// Overview is the admin KPI screen (business review §7).
type Overview struct {
	KPI              sqlcgen.OverviewKPIsRow
	AICost30dVND     float64
	CostPerActiveVND float64
	CostAlerts       []CostlyUser // estimated AI cost this month > CostAlertVND
}

// CostAlertVND is the per-user monthly cost alert (business review: 200,000₫).
const CostAlertVND = 200000

// Overview computes the KPIs (SQL) and the AI cost per active user.
func (s *BillingService) Overview(ctx context.Context) (*Overview, error) {
	now := s.ent.Now()
	k, err := s.db.OverviewKPIs(ctx, repository.TS(now))
	if err != nil {
		return nil, err
	}
	_, total, err := s.costlyUsers(ctx, now.Add(-30*24*time.Hour))
	if err != nil {
		return nil, err
	}
	o := &Overview{KPI: k, AICost30dVND: total}
	if k.Active30d > 0 {
		o.CostPerActiveVND = total / float64(k.Active30d)
	}
	u := now.UTC()
	month, _, err := s.costlyUsers(ctx, time.Date(u.Year(), u.Month(), 1, 0, 0, 0, 0, time.UTC))
	if err != nil {
		return nil, err
	}
	for _, c := range month {
		if c.CostVND > CostAlertVND {
			o.CostAlerts = append(o.CostAlerts, c)
		}
	}
	return o, nil
}
