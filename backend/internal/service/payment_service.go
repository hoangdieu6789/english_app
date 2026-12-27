package service

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"math/big"
	"net/netip"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgtype"

	"englishapp/backend/internal/domain"
	"englishapp/backend/internal/rbac"
	"englishapp/backend/internal/repository"
	"englishapp/backend/internal/repository/sqlcgen"
)

// SUB-001 P3: payOS, polling-first. The learner's order page polls GET /api/billing/orders/:id;
// while the order is pending we ask payOS at most every PollEvery per order (a DB claim, so
// parallel polls and replicas make one call). A paid link with the order's exact amount
// grants the plan through payOrder (the same path as the P2 mark paid), once. A reconcile
// job covers closed tabs; the webhook (when the server is public) only makes it faster.

// Audit actions of P3.
const (
	AuditOrderExpire      = "order.expire"
	AuditOrderLatePayment = "order.late_payment"
	AuditOrderCheck       = "order.check"
)

// PaymentOptions tune the payOS flow.
type PaymentOptions struct {
	// FrontendOrigin builds the return/cancel URLs (they are only UX: they change nothing).
	FrontendOrigin string
	// PollEvery: the shortest time between two payOS status calls for one order.
	PollEvery time.Duration
	// LinkTTL: how long a payOS link (and its order) can be paid.
	LinkTTL time.Duration
	// ReconcileWindow: the job checks pending payOS orders younger than this; older ones get
	// one last check and are then expired.
	ReconcileWindow time.Duration
	// CallTimeout bounds one provider call made for a request.
	CallTimeout time.Duration
}

// DefaultPaymentOptions: poll payOS at most every 5 s per order, 15-minute links (plan §6),
// 24 h reconcile window.
func DefaultPaymentOptions() PaymentOptions {
	return PaymentOptions{FrontendOrigin: "http://localhost:3000", PollEvery: 5 * time.Second, LinkTTL: 15 * time.Minute,
		ReconcileWindow: 24 * time.Hour, CallTimeout: 8 * time.Second}
}

// ReconcileEvery is the reconcile job interval (plan: every 10 minutes).
const ReconcileEvery = 10 * time.Minute

// Errors of the payOS flow.
var (
	// ErrWebhookSignature: a webhook whose signature does not match (stored, answered 401).
	ErrWebhookSignature = errors.New("webhook signature does not match")
)

// UsePayments turns payOS on with provider p (nil = off).
func (s *BillingService) UsePayments(p PaymentProvider, o PaymentOptions) {
	d := DefaultPaymentOptions()
	if o.PollEvery <= 0 {
		o.PollEvery = d.PollEvery
	}
	if o.LinkTTL <= 0 {
		o.LinkTTL = d.LinkTTL
	}
	if o.ReconcileWindow <= 0 {
		o.ReconcileWindow = d.ReconcileWindow
	}
	if o.CallTimeout <= 0 {
		o.CallTimeout = d.CallTimeout
	}
	if o.FrontendOrigin == "" {
		o.FrontendOrigin = d.FrontendOrigin
	}
	o.FrontendOrigin = strings.TrimRight(o.FrontendOrigin, "/")
	s.provider, s.pay = p, o
}

// Provider is the payment provider (nil = payOS off).
func (s *BillingService) Provider() PaymentProvider { return s.provider }

// newProviderOrderCode is a random 12-digit payOS orderCode (unique index; a collision is
// retried like the SPK code).
func newProviderOrderCode() (int64, error) {
	n, err := rand.Int(rand.Reader, big.NewInt(900_000_000_000))
	if err != nil {
		return 0, err
	}
	return 100_000_000_000 + n.Int64(), nil
}

// orderURL is the learner's order page (return / cancel URL of the link).
func (s *BillingService) orderURL(o sqlcgen.PaymentOrder, cancel bool) string {
	u := s.pay.FrontendOrigin + "/upgrade/orders/" + o.ID.String()
	if cancel {
		return u + "?cancel=1"
	}
	return u
}

// itemName is the line shown on the payOS page.
func itemName(o sqlcgen.PaymentOrder) string {
	return fmt.Sprintf("SpeakUp Premium %d thang", o.Months)
}

// ensureLink makes the payOS link of a pending order that has none. A previous failed try
// may have made a link we never saw (timeout), so a retry uses a new orderCode and cancels
// the old one (best effort).
func (s *BillingService) ensureLink(ctx context.Context, o sqlcgen.PaymentOrder) (sqlcgen.PaymentOrder, error) {
	if s.provider == nil {
		return o, ErrPaymentsOff
	}
	if o.ProviderChecks > 0 || o.ProviderError.Valid {
		old := o.ProviderOrderCode.Int64
		code, err := newProviderOrderCode()
		if err != nil {
			return o, err
		}
		renewed, err := s.db.RenewProviderOrderCode(ctx, sqlcgen.RenewProviderOrderCodeParams{ID: o.ID, ProviderOrderCode: pgtype.Int8{Int64: code, Valid: true}})
		if err != nil {
			return o, fmt.Errorf("renew order code: %w", err)
		}
		o = renewed
		cctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), s.pay.CallTimeout)
		_ = s.provider.Cancel(cctx, old, "replaced")
		cancel()
	}
	// Count the try (and mark it, so a failure is retried with a new orderCode).
	if err := s.db.SetOrderProviderError(ctx, sqlcgen.SetOrderProviderErrorParams{ID: o.ID, ProviderError: repository.Text("creating the payment link")}); err != nil {
		return o, err
	}
	cctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), s.pay.CallTimeout)
	defer cancel()
	link, err := s.provider.CreateLink(cctx, LinkRequest{
		OrderCode: o.ProviderOrderCode.Int64, Amount: o.AmountVnd, Description: o.Code,
		ReturnURL: s.orderURL(o, false), CancelURL: s.orderURL(o, true),
		Items:     []LinkItem{{Name: itemName(o), Quantity: 1, Price: o.AmountVnd}},
		ExpiresAt: o.ExpiresAt.Time,
	})
	if err != nil {
		log.Printf("payos: create link for order %s: %v", o.ID, err)
		_ = s.db.SetOrderProviderError(context.WithoutCancel(ctx), sqlcgen.SetOrderProviderErrorParams{ID: o.ID, ProviderError: repository.Text(clipUTF8(err.Error(), 300))})
		return o, ErrProviderUnavailable
	}
	payTo, _ := json.Marshal(link.PayTo)
	linked, err := s.db.SetOrderLink(context.WithoutCancel(ctx), sqlcgen.SetOrderLinkParams{
		ID: o.ID, ProviderRef: repository.Text(clipUTF8(link.PaymentLinkID, 100)), CheckoutUrl: repository.Text(clipUTF8(link.CheckoutURL, 500)),
		QrCode: repository.Text(clipUTF8(link.QRCode, 1000)), PayTo: payTo, ProviderStatus: repository.Text(clipUTF8(link.Status, 20)),
	})
	if err != nil {
		return o, err
	}
	return linked, nil
}

// LearnerOrder is one order of the learner with what the page needs.
type LearnerOrder struct {
	Order sqlcgen.PaymentOrder
	// PremiumUntil: the end of the learner's Premium run (set once the order is paid).
	PremiumUntil *time.Time
}

// GetMyOrder returns the learner's order; while it is a pending payOS order it asks payOS
// (throttled). A provider failure leaves the order pending (no error to the learner).
func (s *BillingService) GetMyOrder(ctx context.Context, userID, orderID uuid.UUID) (*LearnerOrder, error) {
	o, err := s.db.GetUserOrder(ctx, sqlcgen.GetUserOrderParams{ID: orderID, UserID: userID})
	if repository.IsNoRows(err) {
		return nil, ErrOrderNotFound
	}
	if err != nil {
		return nil, err
	}
	if o.Status == "pending" && o.Provider == ProviderPayOS && s.provider != nil && o.CreatedAt.Time.After(s.ent.Now().Add(-s.pay.ReconcileWindow)) {
		o, err = s.checkOrder(ctx, o, checkOpts{via: "poll"})
		if err != nil {
			return nil, err
		}
	}
	out := &LearnerOrder{Order: o}
	if o.Status == "paid" {
		st, _, err := s.ent.State(ctx, userID)
		if err == nil && st.Code == PlanPremium {
			out.PremiumUntil = st.EndsAt
		}
	}
	return out, nil
}

type checkOpts struct {
	via         string // poll, reconcile, check_now
	force       bool   // check now: ignore the throttle (1 s floor)
	requestedBy *uuid.UUID
	source      string // transaction source: poll | check
}

// CheckResult says what a status check did (admin check now).
type CheckResult struct {
	Order    sqlcgen.PaymentOrder
	Checked  bool   // the provider was asked
	Error    string // provider error (order unchanged)
	Status   string // provider status
	Outcome  string // paid, mismatch, closed, pending, late_payment, already_paid
	Throttle bool   // another check ran within PollEvery: the stored state was returned
}

// checkOrder asks the provider about a pending payOS order (if this caller wins the throttle
// claim) and applies the answer. Returns the order as stored afterwards.
func (s *BillingService) checkOrder(ctx context.Context, o sqlcgen.PaymentOrder, opt checkOpts) (sqlcgen.PaymentOrder, error) {
	r, err := s.check(ctx, o, opt)
	if err != nil {
		return o, err
	}
	return r.Order, nil
}

func (s *BillingService) check(ctx context.Context, o sqlcgen.PaymentOrder, opt checkOpts) (*CheckResult, error) {
	res := &CheckResult{Order: o}
	if s.provider == nil || o.Provider != ProviderPayOS || o.Status != "pending" || !o.ProviderOrderCode.Valid {
		return res, nil
	}
	now := s.ent.Now()
	every := s.pay.PollEvery
	if opt.force {
		every = time.Second
	}
	claimed, err := s.db.ClaimProviderCheck(ctx, sqlcgen.ClaimProviderCheckParams{ID: o.ID, Now: repository.TS(now), Before: repository.TS(now.Add(-every))})
	if repository.IsNoRows(err) {
		cur, gerr := s.db.GetOrder(ctx, o.ID)
		if gerr != nil {
			return nil, gerr
		}
		res.Order, res.Throttle = cur, true
		return res, nil
	}
	if err != nil {
		return nil, err
	}
	res.Checked = true
	cctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), s.pay.CallTimeout)
	st, err := s.provider.GetStatus(cctx, claimed.ProviderOrderCode.Int64)
	cancel()
	if err != nil {
		log.Printf("payos: status of order %s (%d): %v", o.ID, claimed.ProviderOrderCode.Int64, err)
		res.Error = clipUTF8(err.Error(), 300)
		_ = s.db.SetOrderProviderError(context.WithoutCancel(ctx), sqlcgen.SetOrderProviderErrorParams{ID: o.ID, ProviderError: repository.Text(res.Error)})
		claimed.ProviderError = repository.Text(res.Error)
		res.Order = claimed
		return res, nil // provider down: the order stays pending
	}
	res.Status = st.Status
	src := opt.source
	if src == "" {
		src = "poll"
	}
	out, outcome, err := s.applyStatus(context.WithoutCancel(ctx), claimed.ID, st, opt.via, src, opt.requestedBy)
	if err != nil {
		return nil, err
	}
	res.Order, res.Outcome = out, outcome
	return res, nil
}

// applyStatus records the transactions of a provider answer and moves the order: PAID with
// the exact amount → paid (plan granted once); money with another amount → mismatch;
// CANCELLED / EXPIRED / FAILED without money → canceled / expired; else the status is stored.
func (s *BillingService) applyStatus(ctx context.Context, orderID uuid.UUID, st *ProviderStatus, via, source string, requestedBy *uuid.UUID) (sqlcgen.PaymentOrder, string, error) {
	var out sqlcgen.PaymentOrder
	outcome := "pending"
	status := clipUTF8(st.Status, 20)
	err := s.db.InTx(ctx, func(tx *repository.Billing) error {
		o, err := tx.LockOrder(ctx, orderID)
		if err != nil {
			return err
		}
		out = o
		paidTotal := int64(0)
		ref := ""
		for _, t := range st.Transactions {
			paidTotal += t.Amount
			if t.Reference == "" {
				continue
			}
			if ref == "" {
				ref = t.Reference
			}
			if _, err := s.insertTxn(ctx, tx, o, t, source); err != nil {
				return err
			}
		}
		if st.AmountPaid > paidTotal {
			paidTotal = st.AmountPaid
		}
		if ref == "" {
			ref = st.PaymentLinkID
		}
		if o.Status == "paid" {
			outcome = "already_paid"
			return nil
		}
		switch {
		case status == PayOSPaid && paidTotal == o.AmountVnd && (st.Amount == 0 || st.Amount == o.AmountVnd):
			if o.Status != "pending" {
				outcome = "late_payment"
				return s.auditLate(ctx, tx, o, paidTotal, ref, via)
			}
			if _, err := tx.LockUserForBilling(ctx, o.UserID); err != nil {
				return err
			}
			paid, err := s.payOrder(ctx, tx, o, orderPayment{source: "payment", ref: ref, via: via, providerStatus: status, requestedBy: requestedBy,
				reason: "payOS " + status})
			if err != nil {
				return err
			}
			out, outcome = paid, "paid"
			return nil
		case paidTotal > 0 && (status == PayOSPaid || status == PayOSUnderpaid || paidTotal != o.AmountVnd):
			if o.Status != "pending" {
				outcome = "late_payment"
				return s.auditLate(ctx, tx, o, paidTotal, ref, via)
			}
			m, err := tx.SetOrderMismatch(ctx, sqlcgen.SetOrderMismatchParams{ID: o.ID, ProviderStatus: repository.Text(status)})
			if err != nil {
				return err
			}
			out, outcome = m, "mismatch"
			return tx.InsertAudit(ctx, domain.AuditRecord{Action: AuditOrderMismatch, TargetType: "order", TargetID: o.ID.String(),
				Detail: map[string]any{"code": o.Code, "user": o.UserID.String(), "orderAmountVnd": o.AmountVnd, "amountVnd": paidTotal,
					"paymentRef": ref, "provider": o.Provider, "providerStatus": status, "via": via}})
		case status == PayOSCancelled || status == PayOSExpired || status == PayOSFailed:
			if o.Status != "pending" {
				return tx.SetOrderProviderStatus(ctx, sqlcgen.SetOrderProviderStatusParams{ID: o.ID, ProviderStatus: repository.Text(status)})
			}
			to, action := "expired", AuditOrderExpire
			if status != PayOSExpired {
				to, action = "canceled", AuditOrderCancel
			}
			c, err := tx.CloseProviderOrder(ctx, sqlcgen.CloseProviderOrderParams{ID: o.ID, Status: to, Now: repository.TS(s.ent.Now()), ProviderStatus: repository.Text(status)})
			if err != nil {
				return err
			}
			out, outcome = c, "closed"
			return tx.InsertAudit(ctx, domain.AuditRecord{Action: action, TargetType: "order", TargetID: o.ID.String(),
				Detail: map[string]any{"code": o.Code, "provider": o.Provider, "providerStatus": status, "via": via}})
		default:
			if err := tx.SetOrderProviderStatus(ctx, sqlcgen.SetOrderProviderStatusParams{ID: o.ID, ProviderStatus: repository.Text(status)}); err != nil {
				return err
			}
			out.ProviderStatus, out.ProviderError = repository.Text(status), pgtype.Text{}
			return nil
		}
	})
	return out, outcome, err
}

func (s *BillingService) auditLate(ctx context.Context, tx *repository.Billing, o sqlcgen.PaymentOrder, amount int64, ref, via string) error {
	log.Printf("payos: money for order %s in state %s (amount %d, ref %s): the owner must resolve it", o.ID, o.Status, amount, ref)
	return tx.InsertAudit(ctx, domain.AuditRecord{Action: AuditOrderLatePayment, TargetType: "order", TargetID: o.ID.String(),
		Detail: map[string]any{"code": o.Code, "user": o.UserID.String(), "status": o.Status, "orderAmountVnd": o.AmountVnd,
			"amountVnd": amount, "paymentRef": ref, "provider": o.Provider, "via": via}})
}

func (s *BillingService) insertTxn(ctx context.Context, tx *repository.Billing, o sqlcgen.PaymentOrder, t ProviderTxn, source string) (bool, error) {
	oid := o.ID
	_, err := tx.InsertPaymentTransaction(ctx, sqlcgen.InsertPaymentTransactionParams{
		Provider: ProviderPayOS, Reference: clipUTF8(t.Reference, 100), OrderID: repository.UUIDParam(&oid),
		ProviderOrderCode: o.ProviderOrderCode, AmountVnd: t.Amount, TransactionAt: repository.Text(clipUTF8(t.TransactionDateTime, 40)),
		CounterAccountName: repository.Text(clipUTF8(t.CounterAccountName, 120)), CounterAccountLast4: repository.Text(last4(t.CounterAccountLast4)),
		CounterBank: repository.Text(clipUTF8(t.CounterBank, 120)), Source: source,
	})
	if repository.IsNoRows(err) {
		return false, nil // recorded before
	}
	return err == nil, err
}

// ---------- reconcile job ----------

// ReconcileStats is one run of the reconcile job.
type ReconcileStats struct {
	Checked, Paid, Closed, Expired, Errors int
}

// Reconcile checks the pending payOS orders younger than the window (not checked in the last
// minute) and gives older ones one last check before expiring them. A provider failure
// leaves the order for the next run.
func (s *BillingService) Reconcile(ctx context.Context) (ReconcileStats, error) {
	var st ReconcileStats
	if s.provider == nil {
		return st, nil
	}
	now := s.ent.Now()
	since := now.Add(-s.pay.ReconcileWindow)
	orders, err := s.db.ListPayOSOrdersToCheck(ctx, sqlcgen.ListPayOSOrdersToCheckParams{Since: repository.TS(since), Before: repository.TS(now.Add(-time.Minute))})
	if err != nil {
		return st, err
	}
	for _, o := range orders {
		r, err := s.check(ctx, o, checkOpts{via: "reconcile"})
		st.count(r, err)
	}
	stale, err := s.db.ListStalePayOSOrders(ctx, repository.TS(since))
	if err != nil {
		return st, err
	}
	for _, o := range stale {
		r, err := s.check(ctx, o, checkOpts{via: "reconcile", force: true})
		st.count(r, err)
		if err != nil || r.Error != "" || !r.Checked || r.Order.Status != "pending" {
			continue
		}
		// Still pending a day later: the link expired long ago. Close it here.
		err = s.db.InTx(ctx, func(tx *repository.Billing) error {
			c, err := tx.CloseProviderOrder(ctx, sqlcgen.CloseProviderOrderParams{ID: o.ID, Status: "expired", Now: repository.TS(s.ent.Now()), ProviderStatus: r.Order.ProviderStatus})
			if repository.IsNoRows(err) {
				return nil
			}
			if err != nil {
				return err
			}
			st.Expired++
			return tx.InsertAudit(ctx, domain.AuditRecord{Action: AuditOrderExpire, TargetType: "order", TargetID: c.ID.String(),
				Detail: map[string]any{"code": c.Code, "provider": c.Provider, "via": "reconcile", "reason": "pending after the reconcile window"}})
		})
		if err != nil {
			st.Errors++
			continue
		}
		cctx, cancel := context.WithTimeout(ctx, s.pay.CallTimeout)
		_ = s.provider.Cancel(cctx, o.ProviderOrderCode.Int64, "expired")
		cancel()
	}
	return st, nil
}

func (st *ReconcileStats) count(r *CheckResult, err error) {
	switch {
	case err != nil:
		st.Errors++
		log.Printf("payos reconcile: %v", err)
		return
	case r == nil || !r.Checked:
		return
	}
	st.Checked++
	switch {
	case r.Error != "":
		st.Errors++
	case r.Outcome == "paid":
		st.Paid++
	case r.Outcome == "closed":
		st.Closed++
	}
}

// RunReconcile runs Reconcile now and then every interval until ctx ends.
func (s *BillingService) RunReconcile(ctx context.Context, every time.Duration) {
	t := time.NewTicker(every)
	defer t.Stop()
	for {
		if st, err := s.Reconcile(ctx); err != nil {
			log.Printf("payos reconcile: %v", err)
		} else if st.Checked > 0 || st.Expired > 0 {
			log.Printf("payos reconcile: checked %d, paid %d, closed %d, expired %d, errors %d", st.Checked, st.Paid, st.Closed, st.Expired, st.Errors)
		}
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		}
	}
}

// CleanupWebhookEvents deletes webhook calls with a bad signature older than 30 days.
func (s *BillingService) CleanupWebhookEvents(ctx context.Context) {
	if n, err := s.db.DeleteOldBadWebhookEvents(ctx, repository.TS(s.ent.Now().AddDate(0, 0, -30))); err != nil {
		log.Printf("payos: clean-up webhook events: %v", err)
	} else if n > 0 {
		log.Printf("payos: deleted %d old webhook calls with a bad signature", n)
	}
}

// ---------- webhook ----------

// WebhookResult is what a webhook call did.
type WebhookResult struct {
	EventID int64
	Outcome string
}

// HandleWebhook stores a payOS webhook call, checks its signature and, when it is a verified
// successful payment, applies it: idempotent on the bank reference, amount checked, the plan
// granted through payOrder once. Errors: ErrPaymentsOff (payOS off), ErrWebhookInvalid (not
// a payOS body), ErrWebhookSignature (stored, nothing else). A DB error returns an error so
// payOS retries (5xx).
func (s *BillingService) HandleWebhook(ctx context.Context, body []byte, remoteIP string) (*WebhookResult, error) {
	if s.provider == nil {
		return nil, ErrPaymentsOff
	}
	now := s.ent.Now()
	var ip *netip.Addr
	if a, err := netip.ParseAddr(remoteIP); err == nil {
		ip = &a
	}
	ev, perr := s.provider.ParseWebhook(body)
	if perr != nil {
		// Not a payOS body: keep a short trace (no raw body: it may be anything).
		raw, _ := json.Marshal(map[string]any{"invalid": true, "bytes": len(body)})
		id, err := s.db.InsertWebhookEvent(ctx, sqlcgen.InsertWebhookEventParams{Provider: ProviderPayOS, Payload: raw, SignatureOk: false, RemoteIp: ip, ReceivedAt: repository.TS(now)})
		if err == nil {
			_ = s.db.FinishWebhookEvent(ctx, sqlcgen.FinishWebhookEventParams{ID: id, Outcome: repository.Text("invalid"), Now: repository.TS(now)})
		}
		return nil, ErrWebhookInvalid
	}
	code := pgtype.Int8{Int64: ev.OrderCode, Valid: ev.OrderCode != 0}
	amount := pgtype.Int8{Int64: ev.Amount, Valid: true}
	id, err := s.db.InsertWebhookEvent(ctx, sqlcgen.InsertWebhookEventParams{
		Provider: ProviderPayOS, ProviderOrderCode: code, Reference: repository.Text(ev.Reference), AmountVnd: amount,
		Payload: ev.Payload, SignatureOk: ev.SignatureOK, RemoteIp: ip, ReceivedAt: repository.TS(now),
	})
	if err != nil {
		return nil, err
	}
	res := &WebhookResult{EventID: id}
	finish := func(outcome string, ferr error) {
		res.Outcome = outcome
		p := sqlcgen.FinishWebhookEventParams{ID: id, Outcome: repository.Text(outcome), Now: repository.TS(s.ent.Now())}
		if ferr != nil {
			p.Error = repository.Text(clipUTF8(ferr.Error(), 300))
		}
		if err := s.db.FinishWebhookEvent(context.WithoutCancel(ctx), p); err != nil {
			log.Printf("payos webhook %d: %v", id, err)
		}
	}
	if !ev.SignatureOK {
		finish("bad_signature", nil)
		return res, ErrWebhookSignature
	}
	if !ev.Success {
		finish("not_success", nil)
		return res, nil
	}
	outcome := ""
	err = s.db.InTx(ctx, func(tx *repository.Billing) error {
		o, err := tx.LockOrderByProviderCode(ctx, sqlcgen.LockOrderByProviderCodeParams{Provider: ProviderPayOS, ProviderOrderCode: code})
		if repository.IsNoRows(err) {
			outcome = "unknown_order" // e.g. the payOS confirm-webhook test call (orderCode 123)
			return nil
		}
		if err != nil {
			return err
		}
		if ev.Reference != "" {
			inserted, err := s.insertTxn(ctx, tx, o, ev.Txn, "webhook")
			if err != nil {
				return err
			}
			if !inserted {
				outcome = "duplicate"
				return nil
			}
		}
		switch {
		case o.Status == "paid":
			// A second, different transfer to a paid order: money to give back.
			outcome = "already_paid"
			return s.auditLate(ctx, tx, o, ev.Amount, ev.Reference, "webhook")
		case ev.Amount != o.AmountVnd:
			if o.Status != "pending" {
				outcome = "late_payment"
				return s.auditLate(ctx, tx, o, ev.Amount, ev.Reference, "webhook")
			}
			if _, err := tx.SetOrderMismatch(ctx, sqlcgen.SetOrderMismatchParams{ID: o.ID, ProviderStatus: repository.Text(PayOSUnderpaid)}); err != nil {
				return err
			}
			outcome = "mismatch"
			return tx.InsertAudit(ctx, domain.AuditRecord{Action: AuditOrderMismatch, TargetType: "order", TargetID: o.ID.String(),
				Detail: map[string]any{"code": o.Code, "user": o.UserID.String(), "orderAmountVnd": o.AmountVnd, "amountVnd": ev.Amount,
					"paymentRef": ev.Reference, "provider": o.Provider, "via": "webhook"}})
		case o.Status != "pending":
			outcome = "late_payment"
			return s.auditLate(ctx, tx, o, ev.Amount, ev.Reference, "webhook")
		}
		if _, err := tx.LockUserForBilling(ctx, o.UserID); err != nil {
			return err
		}
		if _, err := s.payOrder(ctx, tx, o, orderPayment{source: "payment", ref: ev.Reference, via: "webhook", providerStatus: PayOSPaid, reason: "payOS webhook"}); err != nil {
			return err
		}
		outcome = "paid"
		return nil
	})
	if err != nil {
		finish("error", err)
		return res, err
	}
	finish(outcome, nil)
	return res, nil
}

// ---------- admin ----------

// OrderDetail is the admin view of one order.
type OrderDetail struct {
	Order        sqlcgen.PaymentOrder
	Email        string
	Transactions []sqlcgen.PaymentTransaction
	Webhooks     []sqlcgen.PaymentWebhookEvent
}

// AdminOrderDetail reads an order with its provider transactions and webhook calls.
func (s *BillingService) AdminOrderDetail(ctx context.Context, orderID uuid.UUID) (*OrderDetail, error) {
	o, err := s.db.GetOrder(ctx, orderID)
	if repository.IsNoRows(err) {
		return nil, ErrOrderNotFound
	}
	if err != nil {
		return nil, err
	}
	d := &OrderDetail{Order: o}
	if d.Transactions, err = s.db.ListOrderTransactions(ctx, repository.UUIDParam(&o.ID)); err != nil {
		return nil, err
	}
	if o.ProviderOrderCode.Valid {
		if d.Webhooks, err = s.db.ListWebhookEventsByCode(ctx, o.ProviderOrderCode); err != nil {
			return nil, err
		}
	}
	if email, err := s.db.UserEmail(ctx, o.UserID); err == nil {
		d.Email = email
	}
	return d, nil
}

// CheckNow: the owner asks payOS about a pending payOS order now (1 s throttle floor).
// Audited (order.check); a payment found is granted as system (order.paid, via check_now).
func (s *BillingService) CheckNow(ctx context.Context, actor Actor, orderID uuid.UUID) (*CheckResult, error) {
	if s.provider == nil {
		return nil, ErrPaymentsOff
	}
	var o sqlcgen.PaymentOrder
	err := s.db.InTx(ctx, func(tx *repository.Billing) error {
		if err := recheckActor(ctx, tx, &actor, rbac.BillingWrite); err != nil {
			return err
		}
		var err error
		o, err = tx.GetOrder(ctx, orderID)
		if repository.IsNoRows(err) {
			return ErrOrderNotFound
		}
		return err
	})
	if err != nil {
		return nil, err
	}
	if o.Provider != ProviderPayOS {
		return nil, ErrOrderState
	}
	r, err := s.check(ctx, o, checkOpts{via: "check_now", force: true, requestedBy: &actor.ID, source: "check"})
	if err != nil {
		return nil, err
	}
	_ = s.db.InsertAudit(context.WithoutCancel(ctx), domain.AuditRecord{ActorID: &actor.ID, Action: AuditOrderCheck, TargetType: "order", TargetID: o.ID.String(),
		Detail: map[string]any{"code": o.Code, "checked": r.Checked, "providerStatus": r.Status, "outcome": r.Outcome, "error": r.Error,
			"status": r.Order.Status}, IP: actor.IP})
	return r, nil
}

// cancelLink cancels the payOS link of an order closed here (best effort, after the commit).
func (s *BillingService) cancelLink(ctx context.Context, o sqlcgen.PaymentOrder, reason string) {
	if s.provider == nil || o.Provider != ProviderPayOS || !o.ProviderOrderCode.Valid {
		return
	}
	cctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), s.pay.CallTimeout)
	defer cancel()
	if err := s.provider.Cancel(cctx, o.ProviderOrderCode.Int64, reason); err != nil {
		log.Printf("payos: cancel link of order %s: %v", o.ID, err)
	}
}
