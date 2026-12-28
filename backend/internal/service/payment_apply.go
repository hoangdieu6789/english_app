package service

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net/netip"
	"regexp"
	"strconv"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgtype"

	"englishapp/backend/internal/domain"
	"englishapp/backend/internal/rbac"
	"englishapp/backend/internal/repository"
	"englishapp/backend/internal/repository/sqlcgen"
)

// SUB-001 P3: applying what payOS reports (polling, the reconcile job, the webhook, check
// now) to orders, and the owner alerts for money that needs a human.

// Alert kinds (admin_alerts.kind).
const (
	AlertMismatch     = "mismatch"
	AlertLatePayment  = "late_payment"
	AlertUnknownOrder = "unknown_order"
	AuditAlertResolve = "alert.resolve"
)

// StatusOverpaid labels an order paid with MORE than its amount (payOS reports PAID; our label
// tells the owner which way the mismatch goes). payOS's own UNDERPAID covers the other way.
const StatusOverpaid = "OVERPAID"

// LearnerOrder is one order of the learner with what the page needs.
type LearnerOrder struct {
	Order sqlcgen.PaymentOrder
	// PremiumUntil: the end of the learner's Premium run (set once the order is paid).
	PremiumUntil *time.Time
	// LinkPending: a payOS order whose link is still being made (or failed and will be retried).
	LinkPending bool
}

// GetMyOrder returns the learner's order; while it is a pending payOS order it asks payOS
// (throttled), and makes its link if it has none yet. A provider failure leaves the order
// pending (no error to the learner).
func (s *BillingService) GetMyOrder(ctx context.Context, userID, orderID uuid.UUID) (*LearnerOrder, error) {
	o, err := s.db.GetUserOrder(ctx, sqlcgen.GetUserOrderParams{ID: orderID, UserID: userID})
	if repository.IsNoRows(err) {
		return nil, ErrOrderNotFound
	}
	if err != nil {
		return nil, err
	}
	out := &LearnerOrder{}
	live := o.Status == "pending" && o.Provider == ProviderPayOS && s.provider != nil && o.CreatedAt.Time.After(s.ent.Now().Add(-s.pay.ReconcileWindow))
	if live && !o.CheckoutUrl.Valid && s.ent.Now().Before(o.ExpiresAt.Time) {
		linked, lerr := s.ensureLink(ctx, o)
		switch {
		case lerr == nil:
			o = linked
		case errors.Is(lerr, ErrLinkPending), errors.Is(lerr, ErrProviderUnavailable), errors.Is(lerr, ErrProviderRejected):
			if linked.ID == o.ID {
				o = linked
			}
		default:
			return nil, lerr
		}
	}
	if live && o.CheckoutUrl.Valid {
		o, err = s.checkOrder(ctx, o, checkOpts{via: "poll"})
		if err != nil {
			return nil, err
		}
	}
	out.Order = o
	out.LinkPending = o.Status == "pending" && o.Provider == ProviderPayOS && !o.CheckoutUrl.Valid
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
	Rejected bool   // the provider refused the call (e.g. unknown orderCode), not an outage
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
	code := claimed.ProviderOrderCode.Int64
	cctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), s.pay.CallTimeout)
	st, err := s.provider.GetStatus(cctx, code)
	cancel()
	if err != nil {
		log.Printf("payos: status of order %s (%d): %v", o.ID, code, err)
		res.Error = clipUTF8(err.Error(), 300)
		res.Rejected = errors.Is(err, ErrProviderRejected)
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
	out, outcome, err := s.applyStatus(context.WithoutCancel(ctx), claimed.ID, code, st, opt.via, src, opt.requestedBy)
	if err != nil {
		return nil, err
	}
	res.Order, res.Outcome = out, outcome
	if out.Status == "pending" {
		// Money paid on a link the order replaced (after a stale or failed attempt) counts too:
		// the same check also asks payOS about those codes (rare: only after a takeover).
		if o2, oc, ok := s.checkReplacedOf(context.WithoutCancel(ctx), claimed.ID, opt.via, src); ok {
			res.Order, res.Outcome = o2, oc
		}
	}
	return res, nil
}

// checkReplacedOf asks payOS about the order's replaced orderCodes whose status is not final
// and applies any money on them. ok = one of them changed the order.
func (s *BillingService) checkReplacedOf(ctx context.Context, orderID uuid.UUID, via, source string) (sqlcgen.PaymentOrder, string, bool) {
	codes, err := s.db.ListOrderCodes(ctx, orderID)
	if err != nil {
		log.Printf("payos: replaced codes of order %s: %v", orderID, err)
		return sqlcgen.PaymentOrder{}, "", false
	}
	for _, c := range codes {
		if !c.ReplacedAt.Valid || finalCodeStatus(c.LastStatus.String) {
			continue
		}
		o, outcome, err := s.checkReplacedCode(ctx, c.ProviderOrderCode, orderID, c.CreatedAt.Time, via, source)
		if err != nil {
			log.Printf("payos: replaced code %d of order %s: %v", c.ProviderOrderCode, orderID, err)
			continue
		}
		if outcome != "" && outcome != "pending" {
			if outcome == "paid" {
				// Paid on an old link: close the current one so it is not paid a second time.
				s.cancelLink(ctx, o, "paid on a replaced link")
			}
			return o, outcome, true
		}
	}
	return sqlcgen.PaymentOrder{}, "", false
}

// finalCodeStatus: a replaced code with this last status needs no more checks.
func finalCodeStatus(s string) bool {
	switch s {
	case PayOSPaid, PayOSCancelled, PayOSExpired, PayOSFailed, codeNotFound:
		return true
	}
	return false
}

// codeNotFound marks a replaced code payOS does not know, once no create call can still be
// making its link.
const codeNotFound = "NOT_FOUND"

// syntheticRef is the idempotency key of a transaction payOS reported without a bank
// reference: the same (orderCode, amount, time) is the same transfer.
func syntheticRef(code, amount int64, at string) string {
	h := sha256.Sum256([]byte(strconv.FormatInt(code, 10) + "|" + strconv.FormatInt(amount, 10) + "|" + at))
	return "nr:" + hex.EncodeToString(h[:16])
}

// applyStatus records the transactions payOS reported for orderCode `code` (the order's
// current code or a replaced one) and moves the order:
//   - PAID with the exact amount on a pending order → paid (plan granted once, payOrder);
//   - money with another amount on a pending order → mismatch + owner alert;
//   - NEW money on an order that is already paid or closed → late payment + owner alert (refund
//     or grant by hand); money seen before changes nothing;
//   - CANCELLED / EXPIRED / FAILED close the order only when `code` is its current code (a
//     replaced link closing says nothing about the live one).
func (s *BillingService) applyStatus(ctx context.Context, orderID uuid.UUID, code int64, st *ProviderStatus, via, source string, requestedBy *uuid.UUID) (sqlcgen.PaymentOrder, string, error) {
	var out sqlcgen.PaymentOrder
	outcome := "pending"
	status := clipUTF8(st.Status, 20)
	err := s.db.InTx(ctx, func(tx *repository.Billing) error {
		o, err := tx.LockOrder(ctx, orderID)
		if err != nil {
			return err
		}
		out = o
		current := o.ProviderOrderCode.Valid && o.ProviderOrderCode.Int64 == code
		paidTotal, fresh := int64(0), 0
		ref := ""
		for _, t := range st.Transactions {
			paidTotal += t.Amount
			if t.Reference == "" {
				t.Reference = syntheticRef(code, t.Amount, t.TransactionDateTime)
			}
			if ref == "" {
				ref = t.Reference
			}
			inserted, err := s.insertTxn(ctx, tx, o, code, t, source)
			if err != nil {
				return err
			}
			if inserted {
				fresh++
			}
		}
		if st.AmountPaid > paidTotal {
			paidTotal = st.AmountPaid
		}
		if ref == "" && paidTotal > 0 {
			ref = "link:" + clipUTF8(st.PaymentLinkID, 90)
		}
		exact := paidTotal == o.AmountVnd && (st.Amount == 0 || st.Amount == o.AmountVnd)
		switch {
		case paidTotal > 0 && o.Status != "pending":
			// Money for an order that is already paid (e.g. on a replaced link) or closed.
			if o.Status == "paid" && fresh == 0 {
				outcome = "already_paid"
				return nil
			}
			raised, err := s.raiseLate(ctx, tx, o, code, paidTotal, ref, via)
			if err != nil {
				return err
			}
			outcome = "late_payment"
			if !raised && fresh == 0 {
				outcome = "already_" + o.Status
			}
			return nil
		case status == PayOSPaid && exact:
			if _, err := tx.LockUserForBilling(ctx, o.UserID); err != nil {
				return err
			}
			paid, err := s.payOrder(ctx, tx, o, orderPayment{source: "payment", ref: ref, via: via, providerStatus: status, requestedBy: requestedBy,
				reason: "payOS " + status, code: code})
			if err != nil {
				return err
			}
			out, outcome = paid, "paid"
			return nil
		case paidTotal > 0 && (status == PayOSPaid || status == PayOSUnderpaid || paidTotal != o.AmountVnd):
			label := status
			if paidTotal > o.AmountVnd {
				label = StatusOverpaid
			}
			m, err := s.markMismatch(ctx, tx, o, code, paidTotal, ref, label, via)
			if err != nil {
				return err
			}
			out, outcome = m, "mismatch"
			return nil
		case !current:
			return nil // a replaced link without money: nothing to do to the order
		case o.Status != "pending":
			return tx.SetOrderProviderStatus(ctx, sqlcgen.SetOrderProviderStatusParams{ID: o.ID, ProviderStatus: repository.Text(status)})
		case status == PayOSCancelled || status == PayOSExpired || status == PayOSFailed:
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

// markMismatch moves a pending order to mismatch (no grant), audited, with an owner alert.
func (s *BillingService) markMismatch(ctx context.Context, tx *repository.Billing, o sqlcgen.PaymentOrder, code, amount int64, ref, label, via string) (sqlcgen.PaymentOrder, error) {
	m, err := tx.SetOrderMismatch(ctx, sqlcgen.SetOrderMismatchParams{ID: o.ID, ProviderStatus: repository.Text(label)})
	if err != nil {
		return m, err
	}
	detail := map[string]any{"code": o.Code, "user": o.UserID.String(), "orderAmountVnd": o.AmountVnd, "amountVnd": amount,
		"paymentRef": ref, "provider": o.Provider, "providerStatus": label, "providerOrderCode": code, "via": via}
	if err := tx.InsertAudit(ctx, domain.AuditRecord{Action: AuditOrderMismatch, TargetType: "order", TargetID: o.ID.String(), Detail: detail}); err != nil {
		return m, err
	}
	_, err = s.raiseAlert(ctx, tx, AlertMismatch, &o, code, amount, ref, detail)
	return m, err
}

// raiseLate records money that reached an order already paid or closed: an owner alert (one
// per bank reference) and, when the alert is new, an order.late_payment audit row.
func (s *BillingService) raiseLate(ctx context.Context, tx *repository.Billing, o sqlcgen.PaymentOrder, code, amount int64, ref, via string) (bool, error) {
	detail := map[string]any{"code": o.Code, "user": o.UserID.String(), "status": o.Status, "orderAmountVnd": o.AmountVnd,
		"amountVnd": amount, "paymentRef": ref, "provider": o.Provider, "providerOrderCode": code, "via": via}
	raised, err := s.raiseAlert(ctx, tx, AlertLatePayment, &o, code, amount, ref, detail)
	if err != nil || !raised {
		return raised, err
	}
	return true, tx.InsertAudit(ctx, domain.AuditRecord{Action: AuditOrderLatePayment, TargetType: "order", TargetID: o.ID.String(), Detail: detail})
}

// raiseAlert writes an admin_alerts row (deduplicated by kind + bank reference) and a WARN log
// line. Returns false when the same alert exists.
func (s *BillingService) raiseAlert(ctx context.Context, tx *repository.Billing, kind string, o *sqlcgen.PaymentOrder, code, amount int64, ref string, detail map[string]any) (bool, error) {
	raw, _ := json.Marshal(detail)
	p := sqlcgen.InsertAdminAlertParams{Kind: kind, AmountVnd: pgtype.Int8{Int64: amount, Valid: true}, Detail: raw, Now: repository.TS(s.ent.Now())}
	if code > 0 {
		p.ProviderOrderCode = pgtype.Int8{Int64: code, Valid: true}
	}
	if ref != "" {
		p.Reference = repository.Text(clipUTF8(ref, 100))
	}
	if o != nil {
		id := o.ID
		p.OrderID = repository.UUIDParam(&id)
	}
	n, err := tx.InsertAdminAlert(ctx, p)
	if err != nil {
		return false, err
	}
	if n > 0 {
		order := ""
		if o != nil {
			order = o.Code
		}
		log.Printf("WARN billing alert %s: order %s code %d amount %d ref %s: the owner must resolve it", kind, order, code, amount, ref)
	}
	return n > 0, nil
}

func (s *BillingService) insertTxn(ctx context.Context, tx *repository.Billing, o sqlcgen.PaymentOrder, code int64, t ProviderTxn, source string) (bool, error) {
	oid := o.ID
	_, err := tx.InsertPaymentTransaction(ctx, sqlcgen.InsertPaymentTransactionParams{
		Provider: ProviderPayOS, Reference: clipUTF8(t.Reference, 100), OrderID: repository.UUIDParam(&oid),
		ProviderOrderCode: pgtype.Int8{Int64: code, Valid: code > 0}, AmountVnd: t.Amount, TransactionAt: repository.Text(clipUTF8(t.TransactionDateTime, 40)),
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
	Checked, Paid, Closed, Expired, Errors, Replaced int
}

// Reconcile checks the pending payOS orders younger than the window (never-checked first, not
// checked in the last minute), the replaced orderCodes of the window (money paid on an old
// link is granted, or raised for a refund if the order is paid already), and gives older
// orders one last check before expiring them (also when payOS no longer knows the code). A
// provider outage leaves everything for the next run.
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
		if !o.CheckoutUrl.Valid && now.Before(o.ExpiresAt.Time) {
			if linked, err := s.ensureLink(ctx, o); err == nil {
				o = linked
			}
		}
		r, err := s.check(ctx, o, checkOpts{via: "reconcile"})
		st.count(r, err)
	}
	codes, err := s.db.ListReplacedCodesToCheck(ctx, sqlcgen.ListReplacedCodesToCheckParams{Since: repository.TS(since), Before: repository.TS(now.Add(-time.Minute))})
	if err != nil {
		return st, err
	}
	for _, c := range codes {
		st.Replaced++
		if _, _, err := s.checkReplacedCode(ctx, c.ProviderOrderCode, c.OrderID, c.CreatedAt.Time, "reconcile", "poll"); err != nil {
			st.Errors++
			log.Printf("payos reconcile: replaced code %d: %v", c.ProviderOrderCode, err)
		}
	}
	stale, err := s.db.ListStalePayOSOrders(ctx, repository.TS(since))
	if err != nil {
		return st, err
	}
	for _, o := range stale {
		r, err := s.check(ctx, o, checkOpts{via: "reconcile", force: true})
		st.count(r, err)
		if err != nil || !r.Checked || r.Order.Status != "pending" {
			continue
		}
		if r.Error != "" && !r.Rejected {
			continue // outage: try again next run
		}
		// Still pending a day later (or payOS does not know the code: the link was never
		// made): the link expired long ago. Close it here.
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
				Detail: map[string]any{"code": c.Code, "provider": c.Provider, "via": "reconcile", "reason": "pending after the reconcile window",
					"providerRejected": r.Rejected}})
		})
		if err != nil {
			st.Errors++
			continue
		}
		if !r.Rejected {
			cctx, cancel := context.WithTimeout(ctx, s.pay.CallTimeout)
			_ = s.provider.Cancel(cctx, o.ProviderOrderCode.Int64, "expired")
			cancel()
		}
	}
	return st, nil
}

// checkReplacedCode asks payOS about an orderCode the order no longer uses and applies any
// money on it. A code payOS does not know is final only once any link made for it would have
// expired (issued more than the link TTL plus the stale-claim time ago: a create call that
// hung could still make it until then); before that it is asked again.
func (s *BillingService) checkReplacedCode(ctx context.Context, code int64, orderID uuid.UUID, issuedAt time.Time, via, source string) (sqlcgen.PaymentOrder, string, error) {
	now := s.ent.Now()
	cctx, cancel := context.WithTimeout(ctx, s.pay.CallTimeout)
	st, err := s.provider.GetStatus(cctx, code)
	cancel()
	if err != nil {
		last := pgtype.Text{}
		if errors.Is(err, ErrProviderRejected) && now.Sub(issuedAt) > s.pay.LinkTTL+s.linkStaleAfter() {
			last = repository.Text(codeNotFound)
		}
		_ = s.db.SetCodeChecked(ctx, sqlcgen.SetCodeCheckedParams{ProviderOrderCode: code, Now: repository.TS(now), LastStatus: last})
		if errors.Is(err, ErrProviderRejected) {
			return sqlcgen.PaymentOrder{}, "", nil
		}
		return sqlcgen.PaymentOrder{}, "", err
	}
	o, outcome, err := s.applyStatus(ctx, orderID, code, st, via, source, nil)
	if err != nil {
		return o, outcome, err
	}
	return o, outcome, s.db.SetCodeChecked(ctx, sqlcgen.SetCodeCheckedParams{ProviderOrderCode: code, Now: repository.TS(now), LastStatus: repository.Text(clipUTF8(st.Status, 20))})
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
		} else if st.Checked > 0 || st.Expired > 0 || st.Replaced > 0 {
			log.Printf("payos reconcile: checked %d, paid %d, closed %d, expired %d, replaced codes %d, errors %d",
				st.Checked, st.Paid, st.Closed, st.Expired, st.Replaced, st.Errors)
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

// BadWebhooksPerMinute caps how many bad-signature / invalid webhook calls are stored per
// minute (all replicas); more are answered but not stored.
const BadWebhooksPerMinute = 30

// WebhookResult is what a webhook call did.
type WebhookResult struct {
	EventID int64
	Outcome string
}

// webhookTrace is what is kept of a call that is not a verified payOS webhook: the first 512
// bytes with every run of 8+ digits masked to its last 4 (account numbers), the SHA-256 of the
// whole body and its size.
func webhookTrace(body []byte, reason string) []byte {
	head := body
	if len(head) > 512 {
		head = head[:512]
	}
	sum := sha256.Sum256(body)
	masked := longDigits.ReplaceAllStringFunc(clipUTF8(string(head), 512), func(d string) string { return "****" + d[len(d)-4:] })
	raw, _ := json.Marshal(map[string]any{"trace": masked, "sha256": hex.EncodeToString(sum[:]), "bytes": len(body), "reason": reason})
	return raw
}

var longDigits = regexp.MustCompile(`[0-9]{8,}`)

// storeBad stores a short trace of a rejected call unless the per-minute cap is reached.
func (s *BillingService) storeBad(ctx context.Context, body []byte, reason string, code pgtype.Int8, ip *netip.Addr) int64 {
	now := s.ent.Now()
	n, err := s.db.CountRecentBadWebhooks(ctx, repository.TS(now.Add(-time.Minute)))
	if err != nil || n >= BadWebhooksPerMinute {
		return 0
	}
	id, err := s.db.InsertWebhookEvent(ctx, sqlcgen.InsertWebhookEventParams{Provider: ProviderPayOS, ProviderOrderCode: code,
		Payload: webhookTrace(body, reason), SignatureOk: false, RemoteIp: ip, ReceivedAt: repository.TS(now)})
	if err != nil {
		return 0
	}
	_ = s.db.FinishWebhookEvent(ctx, sqlcgen.FinishWebhookEventParams{ID: id, Outcome: repository.Text(reason), Now: repository.TS(now)})
	return id
}

// HandleWebhook stores a payOS webhook call, checks its signature and, when it is a verified
// successful payment, applies it: idempotent on the bank reference (a synthetic one when payOS
// sends none), amount checked, the plan granted through payOrder once. Any orderCode ever
// issued for an order (order_provider_codes) finds it. Errors: ErrPaymentsOff (payOS off),
// ErrWebhookInvalid (not a payOS body), ErrWebhookSignature (a short trace stored). A DB error
// returns an error so payOS retries (5xx).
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
		s.storeBad(ctx, body, "invalid", pgtype.Int8{}, ip)
		return nil, ErrWebhookInvalid
	}
	code := pgtype.Int8{Int64: ev.OrderCode, Valid: ev.OrderCode != 0}
	if !ev.SignatureOK {
		id := s.storeBad(ctx, body, "bad_signature", code, ip)
		return &WebhookResult{EventID: id, Outcome: "bad_signature"}, ErrWebhookSignature
	}
	if ev.Reference == "" {
		ev.Reference = syntheticRef(ev.OrderCode, ev.Amount, ev.Txn.TransactionDateTime)
	}
	ev.Txn.Reference = ev.Reference
	id, err := s.db.InsertWebhookEvent(ctx, sqlcgen.InsertWebhookEventParams{
		Provider: ProviderPayOS, ProviderOrderCode: code, Reference: repository.Text(ev.Reference), AmountVnd: pgtype.Int8{Int64: ev.Amount, Valid: true},
		Payload: ev.Payload, SignatureOk: true, RemoteIp: ip, ReceivedAt: repository.TS(now),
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
	if !ev.Success {
		finish("not_success", nil)
		return res, nil
	}
	outcome := ""
	err = s.db.InTx(ctx, func(tx *repository.Billing) error {
		o, err := tx.LockOrderByProviderCode(ctx, sqlcgen.LockOrderByProviderCodeParams{Provider: ProviderPayOS, ProviderOrderCode: code.Int64})
		if repository.IsNoRows(err) {
			// e.g. payOS's confirm-webhook test call (orderCode 123); verified money for a code
			// we never issued is raised to the owner.
			outcome = "unknown_order"
			if ev.Amount > 0 {
				_, err := s.raiseAlert(ctx, tx, AlertUnknownOrder, nil, ev.OrderCode, ev.Amount, ev.Reference,
					map[string]any{"providerOrderCode": ev.OrderCode, "amountVnd": ev.Amount, "paymentRef": ev.Reference, "via": "webhook"})
				return err
			}
			return nil
		}
		if err != nil {
			return err
		}
		inserted, err := s.insertTxn(ctx, tx, o, ev.OrderCode, ev.Txn, "webhook")
		if err != nil {
			return err
		}
		if !inserted {
			outcome = "duplicate"
			return nil
		}
		switch {
		case o.Status == "paid":
			// A second, different transfer to a paid order (maybe on a replaced link): refund.
			outcome = "already_paid"
			_, err := s.raiseLate(ctx, tx, o, ev.OrderCode, ev.Amount, ev.Reference, "webhook")
			return err
		case o.Status != "pending":
			outcome = "late_payment"
			_, err := s.raiseLate(ctx, tx, o, ev.OrderCode, ev.Amount, ev.Reference, "webhook")
			return err
		case ev.Amount != o.AmountVnd:
			label := PayOSUnderpaid
			if ev.Amount > o.AmountVnd {
				label = StatusOverpaid
			}
			outcome = "mismatch"
			_, err := s.markMismatch(ctx, tx, o, ev.OrderCode, ev.Amount, ev.Reference, label, "webhook")
			return err
		}
		if _, err := tx.LockUserForBilling(ctx, o.UserID); err != nil {
			return err
		}
		if _, err := s.payOrder(ctx, tx, o, orderPayment{source: "payment", ref: ev.Reference, via: "webhook", providerStatus: PayOSPaid,
			reason: "payOS webhook", code: ev.OrderCode}); err != nil {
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
	Codes        []sqlcgen.OrderProviderCode
}

// AdminOrderDetail reads an order with its provider transactions, webhook calls (of every
// orderCode it ever had) and the codes themselves.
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
	if d.Codes, err = s.db.ListOrderCodes(ctx, o.ID); err != nil {
		return nil, err
	}
	for _, c := range d.Codes {
		hooks, err := s.db.ListWebhookEventsByCode(ctx, pgtype.Int8{Int64: c.ProviderOrderCode, Valid: true})
		if err != nil {
			return nil, err
		}
		d.Webhooks = append(d.Webhooks, hooks...)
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
	if err := s.db.InsertAudit(context.WithoutCancel(ctx), domain.AuditRecord{ActorID: &actor.ID, Action: AuditOrderCheck, TargetType: "order", TargetID: o.ID.String(),
		Detail: map[string]any{"code": o.Code, "checked": r.Checked, "providerStatus": r.Status, "outcome": r.Outcome, "error": r.Error,
			"status": r.Order.Status}, IP: actor.IP}); err != nil {
		// The check itself is applied (and audited as order.paid if it granted); report the
		// missing check audit instead of hiding it.
		return nil, fmt.Errorf("audit the check: %w", err)
	}
	return r, nil
}

// AdminAlert is an open owner alert.
type AdminAlert = sqlcgen.ListOpenAdminAlertsRow

// OpenAlerts lists the open owner alerts (newest first, 50).
func (s *BillingService) OpenAlerts(ctx context.Context) ([]AdminAlert, error) {
	return s.db.ListOpenAdminAlerts(ctx)
}

// ResolveAlert closes an owner alert (owner, audited).
func (s *BillingService) ResolveAlert(ctx context.Context, actor Actor, id int64) error {
	return s.db.InTx(ctx, func(tx *repository.Billing) error {
		if err := recheckActor(ctx, tx, &actor, rbac.BillingWrite); err != nil {
			return err
		}
		a, err := tx.ResolveAdminAlert(ctx, sqlcgen.ResolveAdminAlertParams{ID: id, Now: repository.TS(s.ent.Now()), ResolvedBy: repository.UUIDParam(&actor.ID)})
		if repository.IsNoRows(err) {
			return ErrAlertNotFound
		}
		if err != nil {
			return err
		}
		return tx.InsertAudit(ctx, domain.AuditRecord{ActorID: &actor.ID, Action: AuditAlertResolve, TargetType: "alert", TargetID: strconv.FormatInt(a.ID, 10),
			Detail: map[string]any{"kind": a.Kind, "amountVnd": a.AmountVnd.Int64, "reference": a.Reference.String}, IP: actor.IP})
	})
}

// ErrAlertNotFound: no open alert with that id.
var ErrAlertNotFound = errors.New("alert not found")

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
