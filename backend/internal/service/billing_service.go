package service

import (
	"context"
	"crypto/rand"
	"errors"
	"fmt"
	"math/big"
	"net/url"
	"regexp"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgtype"

	"englishapp/backend/internal/domain"
	"englishapp/backend/internal/rbac"
	"englishapp/backend/internal/repository"
	"englishapp/backend/internal/repository/sqlcgen"
)

// BillingService: plans & prices, grants, counter resets, manual VietQR orders, the founding
// grant and the admin reports (SUB-001 P2). Every admin write is one transaction with its
// audit row.

// Audit actions of P2.
const (
	AuditSubscriptionGrant  = "subscription.grant"
	AuditSubscriptionRevoke = "subscription.revoke"
	AuditUsageReset         = "usage.reset"
	AuditPlansUpdate        = "plans.update"
	AuditOrderPaid          = "order.paid"
	AuditOrderMismatch      = "order.mismatch"
	AuditOrderCancel        = "order.cancel"
	AuditTermsAccept        = "terms.accept"
)

// Errors of the billing service (handlers map them to answers).
var (
	ErrBillingBadInput  = errors.New("invalid input")
	ErrPaymentsOff      = errors.New("payments are not configured")
	ErrPriceUnavailable = errors.New("price not available")
	ErrTooManyOrders    = errors.New("too many open orders")
	ErrOrderNotFound    = errors.New("order not found")
	ErrOrderState       = errors.New("order cannot change in this state")
	// ErrOrderClosed: a canceled or expired order is never marked paid; the owner records the
	// transfer as a grant with the amount instead.
	ErrOrderClosed = errors.New("the order is canceled or expired: record the payment as a grant with the amount")
	// ErrOrderMismatch: mark paid without the bank reference or with another amount.
	ErrOrderMismatch = errors.New("payment reference missing or amount differs from the order")
	// ErrSubscriptionNotFound: no such block (or it is already revoked).
	ErrSubscriptionNotFound = errors.New("subscription not found")
	// ErrFoundingDone: the founding grant already ran (use --again to run it once more).
	ErrFoundingDone = errors.New("the founding grant already ran; use --again to grant the accounts it missed")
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
// BANK_ACCOUNT_NAME, BANK_NAME). Any of the first three empty or invalid = payments off.
type BankConfig struct {
	BIN, AccountNo, AccountName string
	BankName                    string // shown on /upgrade (e.g. "Vietcombank"); optional
}

// Enabled reports whether the account is set and valid.
func (b BankConfig) Enabled() bool { return b.Validate() == nil }

var (
	reBankBIN  = regexp.MustCompile(`^[0-9]{6}$`)
	reBankAcc  = regexp.MustCompile(`^[0-9]{4,19}$`)
	reBankName = regexp.MustCompile(`^[A-Z][A-Z .]{1,49}$`)
)

// Validate checks the account: BIN 6 digits (NAPAS), account number digits only, account
// name ASCII upper case (as banks print it, no diacritics), bank name ≤ 60 characters.
func (b BankConfig) Validate() error {
	switch {
	case b.BIN == "" && b.AccountNo == "" && b.AccountName == "":
		return errors.New("not configured")
	case !reBankBIN.MatchString(b.BIN):
		return errors.New("BANK_BIN must be the 6-digit NAPAS code")
	case !reBankAcc.MatchString(b.AccountNo):
		return errors.New("BANK_ACCOUNT_NO must be 4-19 digits")
	case !reBankName.MatchString(b.AccountName):
		return errors.New("BANK_ACCOUNT_NAME must be ASCII upper case letters and spaces (no diacritics)")
	case utf8.RuneCountInString(b.BankName) > 60: // characters: "Ngân hàng …" is fine
		return errors.New("BANK_NAME is too long")
	}
	return nil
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

// BillingService is the P2 admin and payment logic (P3: plus the payOS provider).
type BillingService struct {
	db    *repository.Billing
	ent   *EntitlementService
	bank  BankConfig
	costs Costs
	// P3: payOS (nil = off; manual VietQR stays the way to pay when BANK_* is set).
	provider PaymentProvider
	pay      PaymentOptions
	// answeredAt: when payOS last answered a status call in this process (UnixNano, 0 = never);
	// the end of a reconcile run resolves a quiet outage alert only after such an answer.
	answeredAt atomic.Int64
	// bg: background payOS cancels after a webhook answer (cancelOpenCodesLater; Wait).
	// bgCtx (UseBackground; nil = never cancelled) is the process's background context: the
	// runs derive from it, and none starts once it is cancelled (shutdown). bgMu orders that
	// check + bg.Add against Wait, so Add never races a Wait that already began.
	bg    sync.WaitGroup
	bgMu  sync.Mutex
	bgCtx context.Context
}

// NewBillingService returns the service.
func NewBillingService(db *repository.Billing, ent *EntitlementService, bank BankConfig, costs Costs) *BillingService {
	return &BillingService{db: db, ent: ent, bank: bank, costs: costs, pay: DefaultPaymentOptions()}
}

// Bank is the transfer account (Enabled() false = the feature is off).
func (s *BillingService) Bank() BankConfig { return s.bank }

// PaymentsEnabled: learners can pay (payOS on, or the manual VietQR account set).
func (s *BillingService) PaymentsEnabled() bool { return s.provider != nil || s.bank.Enabled() }

// PaymentMode is "payos" when payOS is on, "manual" when only VietQR is set, "" when off.
func (s *BillingService) PaymentMode() string {
	switch {
	case s.provider != nil:
		return ProviderPayOS
	case s.bank.Enabled():
		return "manual"
	}
	return ""
}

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
		// Granting days needs admin.users.grant; recording money (amount > 0) is a payment
		// and needs admin.billing.write (owner) like marking an order paid.
		perms := []rbac.Permission{rbac.UsersGrant}
		if in.AmountVND != nil && *in.AmountVND > 0 {
			perms = append(perms, rbac.BillingWrite)
		}
		if err := recheckActor(ctx, tx, actor, perms...); err != nil {
			return err
		}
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

// recheckActor re-reads the acting staff member FOR SHARE inside the transaction (P1 rule)
// and checks every permission with the role found there: a demoted or disabled admin gets
// ErrOutranked even with a request already past the route middleware. nil actor = the CLI.
func recheckActor(ctx context.Context, tx *repository.Billing, a *Actor, perms ...rbac.Permission) error {
	if a == nil {
		return nil
	}
	row, err := tx.AdminLockActor(ctx, a.ID)
	if repository.IsNoRows(err) {
		return ErrOutranked
	}
	if err != nil {
		return err
	}
	if row.DisabledAt.Valid {
		return ErrOutranked
	}
	for _, p := range perms {
		if !rbac.Can(rbac.Role(row.Role), p) {
			return ErrOutranked
		}
	}
	a.Role = rbac.Role(row.Role)
	return nil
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
		if err := recheckActor(ctx, tx, &actor, rbac.UsersWrite); err != nil {
			return err
		}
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
		if err := recheckActor(ctx, tx, &actor, rbac.PlansWrite); err != nil {
			return err
		}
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
	BankName                        string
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
	return &VietQR{BankBIN: s.bank.BIN, AccountNo: s.bank.AccountNo, AccountName: s.bank.AccountName, BankName: s.bank.BankName,
		Amount: o.AmountVnd, Content: o.Code, ImageURL: img}
}

// TermsAccepted reports whether the learner accepted the terms (needed before an order).
func (s *BillingService) TermsAccepted(ctx context.Context, userID uuid.UUID) (bool, error) {
	t, err := s.db.UserTermsAcceptedAt(ctx, userID)
	if repository.IsNoRows(err) {
		return false, nil
	}
	return t.Valid, err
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
// same price, so the memo stays the same). Founding prices need FoundingEligible. One
// transaction with the user row locked FOR UPDATE, so "one pending order per price" and
// MaxOpenOrders hold under parallel requests. Refused for a disabled account
// (ErrAccountDisabled) and before the terms are accepted (ErrTermsRequired).
func (s *BillingService) CreateOrder(ctx context.Context, userID uuid.UUID, priceID string) (*sqlcgen.PaymentOrder, bool, error) {
	return s.createOrder(ctx, userID, priceID, 0)
}

func (s *BillingService) createOrder(ctx context.Context, userID uuid.UUID, priceID string, retry int) (*sqlcgen.PaymentOrder, bool, error) {
	mode := s.PaymentMode()
	if mode == "" {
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
	var out sqlcgen.PaymentOrder
	created := false
	err = s.db.InTx(ctx, func(tx *repository.Billing) error {
		u, err := tx.LockUserForBilling(ctx, userID)
		if repository.IsNoRows(err) {
			return ErrAccountDisabled
		}
		if err != nil {
			return err
		}
		if u.DisabledAt.Valid {
			return ErrAccountDisabled
		}
		if !u.TermsAcceptedAt.Valid {
			return ErrTermsRequired
		}
		if o, err := tx.FindPendingOrder(ctx, sqlcgen.FindPendingOrderParams{UserID: userID, PriceID: priceID, Now: repository.TS(now), Provider: mode}); err == nil {
			out = o
			return nil
		} else if !repository.IsNoRows(err) {
			return err
		}
		open, err := tx.CountOpenOrders(ctx, sqlcgen.CountOpenOrdersParams{UserID: userID, Now: repository.TS(now)})
		if err != nil {
			return err
		}
		if open >= MaxOpenOrders {
			return ErrTooManyOrders
		}
		code, err := newOrderCode()
		if err != nil {
			return err
		}
		var o sqlcgen.PaymentOrder
		if mode == ProviderPayOS {
			pcode, perr := newProviderOrderCode()
			if perr != nil {
				return perr
			}
			o, err = tx.CreateProviderOrder(ctx, sqlcgen.CreateProviderOrderParams{
				Code: code, UserID: userID, PriceID: price.ID, PlanCode: price.PlanCode, Months: price.Months,
				AmountVnd: price.PriceVnd, ExpiresAt: repository.TS(now.Add(s.pay.LinkTTL)), CreatedAt: repository.TS(now),
				Provider: ProviderPayOS, ProviderOrderCode: pgtype.Int8{Int64: pcode, Valid: true},
			})
			if err == nil {
				err = tx.InsertOrderProviderCode(ctx, sqlcgen.InsertOrderProviderCodeParams{
					ProviderOrderCode: pcode, OrderID: o.ID, Provider: ProviderPayOS, Now: repository.TS(now)})
			}
		} else {
			o, err = tx.CreateOrder(ctx, sqlcgen.CreateOrderParams{
				Code: code, UserID: userID, PriceID: price.ID, PlanCode: price.PlanCode, Months: price.Months,
				AmountVnd: price.PriceVnd, ExpiresAt: repository.TS(now.Add(OrderTTL)), CreatedAt: repository.TS(now),
			})
		}
		if repository.IsUniqueViolation(err) {
			return errOrderCodeTaken // a code collision aborts the transaction: retry outside
		}
		if err != nil {
			return err
		}
		out, created = o, true
		return nil
	})
	if errors.Is(err, errOrderCodeTaken) && retry < 3 {
		return s.createOrder(ctx, userID, priceID, retry+1)
	}
	if err != nil {
		return nil, false, err
	}
	if created {
		uid := userID
		_ = s.ent.Event(ctx, &uid, EventOrderCreated, map[string]any{"priceId": price.ID, "amountVnd": price.PriceVnd, "provider": mode})
	}
	// payOS: the link is made after the commit (no network call while the user row is
	// locked). A reused order whose link failed before gets a new try. ErrLinkPending (another
	// request is making the link) is returned WITH the order: the caller answers 202.
	if out.Provider == ProviderPayOS && !out.CheckoutUrl.Valid {
		linked, err := s.ensureLink(ctx, out)
		if errors.Is(err, ErrLinkPending) {
			return &linked, created, err
		}
		if err != nil {
			return nil, created, err
		}
		out = linked
	}
	return &out, created, nil
}

var errOrderCodeTaken = errors.New("order code taken")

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
// audit row. Owner only (admin.billing.write, re-checked in the transaction). The bank
// transaction reference is required and amountVND must equal the order amount: otherwise
// ErrOrderMismatch, with an order.mismatch audit row (committed). A canceled or expired order
// is refused (ErrOrderClosed: record the transfer as a grant with the amount instead).
// Idempotent: an order that is already paid is returned as it is (alreadyPaid), with no
// second block (also guarded by subscriptions.order_id UNIQUE).
func (s *BillingService) MarkPaid(ctx context.Context, actor Actor, orderID uuid.UUID, paymentRef string, amountVND int64, reason string) (*sqlcgen.PaymentOrder, bool, error) {
	paymentRef, reason = strings.TrimSpace(paymentRef), strings.TrimSpace(reason)
	if len(paymentRef) > 120 || len(reason) > 500 {
		return nil, false, ErrBillingBadInput
	}
	var out sqlcgen.PaymentOrder
	already, mismatch, granted := false, false, false
	err := s.db.InTx(ctx, func(tx *repository.Billing) error {
		if err := recheckActor(ctx, tx, &actor, rbac.BillingWrite); err != nil {
			return err
		}
		o, err := tx.LockOrder(ctx, orderID)
		if repository.IsNoRows(err) {
			return ErrOrderNotFound
		}
		if err != nil {
			return err
		}
		now := s.ent.Now()
		switch {
		case o.Status == "paid":
			out, already = o, true
			return nil
		case o.Status == "canceled" || o.Status == "expired" || (o.Status == "pending" && !now.Before(o.ExpiresAt.Time)):
			return ErrOrderClosed
		case o.Status != "pending" && o.Status != "mismatch":
			return ErrOrderState
		}
		if paymentRef == "" || amountVND != o.AmountVnd {
			// Commit the audit row, then answer 409 (the order stays as it is).
			mismatch = true
			return tx.InsertAudit(ctx, domain.AuditRecord{
				ActorID: &actor.ID, Action: AuditOrderMismatch, TargetType: "order", TargetID: o.ID.String(),
				Detail: map[string]any{"code": o.Code, "user": o.UserID.String(), "orderAmountVnd": o.AmountVnd,
					"amountVnd": amountVND, "paymentRef": paymentRef, "reason": reason},
				IP: actor.IP,
			})
		}
		if _, err := tx.LockUserForBilling(ctx, o.UserID); err != nil {
			return err
		}
		paid, err := s.payOrder(ctx, tx, o, orderPayment{source: "manual_payment", ref: paymentRef, reason: reason, actor: &actor.ID, ip: actor.IP, via: "mark_paid"})
		if err != nil {
			return err
		}
		out, granted = paid, true
		return nil
	})
	if err != nil {
		return nil, false, err
	}
	if mismatch {
		return nil, false, ErrOrderMismatch
	}
	if granted {
		// A pending (or mismatch) payOS order paid by hand: close every link of it that could
		// still take money, the current one and replaced ones whose earlier cancel failed (best
		// effort, after the commit; money beyond the order amount is raised as a late payment).
		s.cancelOpenCodes(ctx, out, 0, "paid by hand")
	}
	return &out, already, nil
}

// orderPayment is how an order got paid (P2 mark paid, or payOS seen by polling / webhook /
// check now).
type orderPayment struct {
	source         string // subscriptions.source: manual_payment (owner) or payment (provider)
	ref            string // bank transaction reference
	reason         string
	actor          *uuid.UUID // nil = system (payOS confirmed it)
	ip             string
	via            string // mark_paid, poll, reconcile, webhook, check_now
	providerStatus string
	requestedBy    *uuid.UUID // check now: the owner who asked
	code           int64      // payOS orderCode the money came on (current or replaced)
}

// payOrder marks a locked pending/mismatch order paid and appends its plan months, with the
// order.paid audit row: the one path for P2 mark paid and every P3 payOS confirmation. Call
// inside a transaction holding the order row (LockOrder / LockOrderByProviderCode) and the
// user row (LockUserForBilling). subscriptions.order_id UNIQUE is the last guard against a
// second block.
func (s *BillingService) payOrder(ctx context.Context, tx *repository.Billing, o sqlcgen.PaymentOrder, p orderPayment) (sqlcgen.PaymentOrder, error) {
	now := s.ent.Now()
	oid, amount := o.ID, o.AmountVnd
	months := int(o.Months)
	sub, err := s.appendBlock(ctx, tx, o.UserID, o.PlanCode, func(start time.Time) time.Time {
		return start.AddDate(0, months, 0)
	}, blockMeta{source: p.source, amount: &amount, ref: p.ref, reason: p.reason, order: &oid, actor: p.actor})
	if err != nil {
		return sqlcgen.PaymentOrder{}, err
	}
	paid, err := tx.MarkOrderPaid(ctx, sqlcgen.MarkOrderPaidParams{
		ID: o.ID, Now: repository.TS(now), PaidBy: repository.UUIDParam(p.actor), PaymentRef: repository.Text(clipUTF8(p.ref, 120)),
	})
	if err != nil {
		return sqlcgen.PaymentOrder{}, err
	}
	if p.providerStatus != "" {
		if err := tx.SetOrderProviderStatus(ctx, sqlcgen.SetOrderProviderStatusParams{ID: o.ID, ProviderStatus: repository.Text(p.providerStatus)}); err != nil {
			return sqlcgen.PaymentOrder{}, err
		}
		paid.ProviderStatus, paid.ProviderError = repository.Text(p.providerStatus), pgtype.Text{}
	}
	detail := map[string]any{
		"code": o.Code, "user": o.UserID.String(), "priceId": o.PriceID, "amountVnd": o.AmountVnd, "from": o.Status,
		"paymentRef": p.ref, "reason": p.reason, "subscription": sub.ID.String(),
		"endsAt": sub.EndsAt.Time.UTC().Format(time.RFC3339), "provider": o.Provider, "via": p.via,
	}
	if o.ProviderOrderCode.Valid {
		detail["providerOrderCode"] = o.ProviderOrderCode.Int64
	}
	if p.code > 0 && p.code != o.ProviderOrderCode.Int64 {
		detail["paidOnReplacedCode"] = p.code
	}
	if p.requestedBy != nil {
		detail["requestedBy"] = p.requestedBy.String()
	}
	if err := tx.InsertAudit(ctx, domain.AuditRecord{
		ActorID: p.actor, Action: AuditOrderPaid, TargetType: "order", TargetID: o.ID.String(), Detail: detail, IP: p.ip,
	}); err != nil {
		return sqlcgen.PaymentOrder{}, err
	}
	return paid, nil
}

// CancelOrder cancels a pending order. Owner only; audited.
func (s *BillingService) CancelOrder(ctx context.Context, actor Actor, orderID uuid.UUID, reason string) (*sqlcgen.PaymentOrder, error) {
	var out sqlcgen.PaymentOrder
	err := s.db.InTx(ctx, func(tx *repository.Billing) error {
		if err := recheckActor(ctx, tx, &actor, rbac.BillingWrite); err != nil {
			return err
		}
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
	s.cancelLink(ctx, out, "canceled by the owner")
	return &out, nil
}

// --- founding grant (CLI) ---

// FoundingResult is what GrantFounding did.
type FoundingResult struct {
	Candidates int
	Cutoff     time.Time // accounts created before this
	Granted    int
	Emails     []string
}

// FoundingOptions are the flags of `api grant-founding`.
type FoundingOptions struct {
	Days   int
	DryRun bool
	// Again runs the grant once more after a first run (for accounts it missed); without it
	// a second run is refused (ErrFoundingDone).
	Again bool
	// CreatedBefore is the sign-up cutoff of the first run (nil = now). It is stored by the
	// first real run and every later run uses the stored one: accounts made after the launch
	// are never founding learners.
	CreatedBefore *time.Time
}

// FoundingCutoffKey is the billing_settings key of the stored cutoff.
const FoundingCutoffKey = "founding_cutoff"

// GrantFounding gives every enabled account created before the cutoff and without a founding
// grant `days` of Premium (campaign "founding", source grant, audited with no actor).
// DryRun only lists them.
func (s *BillingService) GrantFounding(ctx context.Context, o FoundingOptions) (*FoundingResult, error) {
	if o.Days < 1 || o.Days > 366 {
		return nil, ErrBillingBadInput
	}
	n, err := s.db.CountFoundingGrants(ctx)
	if err != nil {
		return nil, err
	}
	if n > 0 && !o.Again {
		return nil, ErrFoundingDone
	}
	cutoff := s.ent.Now()
	if o.CreatedBefore != nil {
		cutoff = *o.CreatedBefore
	}
	stored, err := s.db.GetBillingSetting(ctx, FoundingCutoffKey)
	switch {
	case err == nil:
		if t, perr := time.Parse(time.RFC3339Nano, stored); perr == nil {
			cutoff = t // the first run's cutoff wins
		}
	case !repository.IsNoRows(err):
		return nil, err
	case !o.DryRun:
		v, err := s.db.SetBillingSettingOnce(ctx, sqlcgen.SetBillingSettingOnceParams{Key: FoundingCutoffKey, Value: cutoff.UTC().Format(time.RFC3339Nano)})
		if err != nil {
			return nil, err
		}
		if t, perr := time.Parse(time.RFC3339Nano, v); perr == nil {
			cutoff = t
		}
	}
	cands, err := s.db.ListFoundingCandidates(ctx, repository.TS(cutoff))
	if err != nil {
		return nil, err
	}
	res := &FoundingResult{Candidates: len(cands), Cutoff: cutoff}
	for _, c := range cands {
		res.Emails = append(res.Emails, c.Email)
		if o.DryRun {
			continue
		}
		if _, err := s.Grant(ctx, nil, c.ID, GrantInput{Plan: PlanPremium, Days: o.Days, Reason: "founding learner (api grant-founding)", Campaign: "founding"}); err != nil {
			return res, fmt.Errorf("grant %s: %w", c.Email, err)
		}
		res.Granted++
	}
	return res, nil
}

// RevokeSubscription cancels one plan block at once (owner, admin.billing.write; no grace:
// the resolver skips canceled blocks). For refunds and mistakes. Audited with the reason.
func (s *BillingService) RevokeSubscription(ctx context.Context, actor Actor, userID, subID uuid.UUID, reason string) (*sqlcgen.Subscription, error) {
	reason = strings.TrimSpace(reason)
	if reason == "" || len(reason) > 500 {
		return nil, ErrBillingBadInput
	}
	var out sqlcgen.Subscription
	err := s.db.InTx(ctx, func(tx *repository.Billing) error {
		if err := recheckActor(ctx, tx, &actor, rbac.BillingWrite); err != nil {
			return err
		}
		target, err := tx.LockUserForBilling(ctx, userID)
		if repository.IsNoRows(err) {
			return ErrUserNotFound
		}
		if err != nil {
			return err
		}
		if err := mayAct(actor, &domain.User{ID: target.ID, Role: target.Role}); err != nil {
			return err
		}
		sub, err := tx.GetSubscription(ctx, subID)
		if repository.IsNoRows(err) || (err == nil && sub.UserID != userID) {
			return ErrSubscriptionNotFound
		}
		if err != nil {
			return err
		}
		rev, err := tx.RevokeSubscription(ctx, sqlcgen.RevokeSubscriptionParams{ID: subID, Now: repository.TS(s.ent.Now()), CanceledBy: repository.UUIDParam(&actor.ID)})
		if repository.IsNoRows(err) {
			return ErrSubscriptionNotFound // already revoked
		}
		if err != nil {
			return err
		}
		out = rev
		return tx.InsertAudit(ctx, domain.AuditRecord{
			ActorID: &actor.ID, Action: AuditSubscriptionRevoke, TargetType: "user", TargetID: userID.String(),
			Detail: map[string]any{"subscription": subID.String(), "plan": sub.PlanCode, "source": sub.Source,
				"startsAt": sub.StartsAt.Time.UTC().Format(time.RFC3339), "endsAt": sub.EndsAt.Time.UTC().Format(time.RFC3339),
				"amountVnd": repository.Int8Ptr(sub.AmountVnd), "reason": reason},
			IP: actor.IP,
		})
	})
	if err != nil {
		return nil, err
	}
	return &out, nil
}

// AcceptTerms records the learner's consent to the current terms (needed before paying):
// time + version on the user row, and a terms.accept audit row with the learner as actor.
func (s *BillingService) AcceptTerms(ctx context.Context, userID uuid.UUID, version, ip string) error {
	if version != TermsVersion {
		return ErrBillingBadInput
	}
	return s.db.InTx(ctx, func(tx *repository.Billing) error {
		n, err := tx.AcceptTerms(ctx, sqlcgen.AcceptTermsParams{ID: userID, Now: repository.TS(s.ent.Now()), Version: version})
		if err != nil {
			return err
		}
		if n == 0 {
			return ErrAccountDisabled
		}
		uid := userID
		return tx.InsertAudit(ctx, domain.AuditRecord{
			ActorID: &uid, Action: AuditTermsAccept, TargetType: "user", TargetID: userID.String(),
			Detail: map[string]any{"version": version, "via": "upgrade"}, IP: ip,
		})
	})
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
