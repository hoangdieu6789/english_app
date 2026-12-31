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
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgtype"

	"englishapp/backend/internal/domain"
	"englishapp/backend/internal/rbac"
	"englishapp/backend/internal/repository"
	"englishapp/backend/internal/repository/sqlcgen"
	"englishapp/backend/internal/safego"
)

// SUB-001 P3: applying what payOS reports (polling, the reconcile job, the webhook, check
// now) to orders, and the owner alerts for money that needs a human.

// Alert kinds (admin_alerts.kind).
const (
	AlertMismatch     = "mismatch"
	AlertLatePayment  = "late_payment"
	AlertUnknownOrder = "unknown_order"
	// AlertDuplicateRef: payOS reported a bank reference for this order that is already
	// recorded for ANOTHER order. One transfer is never granted twice: nothing is granted.
	AlertDuplicateRef = "duplicate_reference"
	// AlertProviderUnavailable: payOS status calls for an order keep failing (wrong keys,
	// outage) well after its link expired; the order stays pending until payOS answers.
	AlertProviderUnavailable = "provider_unavailable"
	// AlertExpiredUnknown: an order was expired because payOS does not know its code
	// ("payment link not found").
	AlertExpiredUnknown = "expired_unknown"
	// AlertAnswerRefused: payOS answers for ONE order fail the data checks (a payer memo with
	// "&key=" in it): the order stays pending, the owner checks it in payOS and marks it paid
	// by hand. One alert per order.
	AlertAnswerRefused = "answer_refused"
	// AlertPossibleDoublePayment: an order paid BY HAND (the owner typed a payment reference,
	// e.g. a cash receipt) got payOS money whose bank reference is not that one, while no payOS
	// money under the owner's reference covers the order yet. It may be the learner's own
	// transfer (then nothing to do) or a second payment (refund it): a person checks.
	AlertPossibleDoublePayment = "possible_double_payment"
	// AlertOrderCheckFailing: payOS status checks for ONE order kept failing over
	// OrderFailRunsAlert reconcile runs in a row while payOS answered for other calls.
	AlertOrderCheckFailing = "order_check_failing"
	AuditAlertResolve      = "alert.resolve"
)

// OrderFailRunsAlert: reconcile runs in a row whose check of one order failed while payOS
// answered the other calls of the same run (a healthy run, see healthyRun), before that order
// gets its own alert (AlertOrderCheckFailing) instead of counting on the outage alert.
const OrderFailRunsAlert = 3

// healthyRun: payOS answered the run's calls but for a few failures (at most one failed check
// per HealthyRunAnswers answered calls). Only then is a failure an order's own trouble: in an
// outage (nothing answered) or while payOS flaps (many failures among answers) every failure
// counts on the ONE outage alert, so flapping never adds per-order alerts.
func healthyRun(failed, answered int) bool {
	return answered > 0 && failed*HealthyRunAnswers <= answered
}

// HealthyRunAnswers: answered calls per tolerated failed check in a healthy run.
const HealthyRunAnswers = 5

// OutageQuietPeriod: the open outage alert resolves itself only when no status call failed for
// this long (two reconcile intervals) and payOS answered since the last failure. Checked at the
// end of a reconcile run, never on a single successful call, so flapping keeps ONE open alert
// whose count grows.
const OutageQuietPeriod = 2 * ReconcileEvery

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
	// DataRefused: payOS answered, but the data failed the checks (one order, not an outage).
	DataRefused bool
	Status      string // provider status
	Outcome     string // paid, mismatch, closed, pending, late_payment, already_paid, duplicate_reference
	Throttle    bool   // another check ran within PollEvery: the stored state was returned
	// AmountPaid: what payOS reports as paid (read-only check of a mismatch order).
	AmountPaid int64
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
	if err == nil || errors.Is(err, ErrProviderNotFound) {
		s.noteAnswered()
		if claimed.ProviderFailRuns > 0 {
			if rerr := s.db.ResetOrderFailRuns(context.WithoutCancel(ctx), claimed.ID); rerr != nil {
				log.Printf("payos: reset failed runs of order %s: %v", claimed.ID, rerr)
			}
		}
	}
	if err != nil {
		res.Error = clipUTF8(err.Error(), 300)
		// Only "payment link not found" means payOS does not know the code; anything else
		// (401/403 wrong keys, 5xx, timeouts, unknown codes) leaves the order pending.
		res.Rejected = errors.Is(err, ErrProviderNotFound)
		res.DataRefused = errors.Is(err, ErrProviderDataRefused)
		if res.Rejected {
			log.Printf("payos: status of order %s (%d): %v", o.ID, code, err)
		} else {
			log.Printf("WARN payos: status of order %s (%d) failed, order stays pending: %v", o.ID, code, err)
		}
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
	if outcome == "paid" {
		// Replaced links that may still take money (an earlier cancel failed) are closed.
		s.cancelOpenCodes(ctx, out, code, "paid on another link")
	}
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
		paidTotal := int64(0)
		ref := ""
		var fresh []ProviderTxn // transactions recorded for the first time by this call
		var foreign []foreignTxn
		for _, t := range st.Transactions {
			paidTotal += t.Amount
			if t.Reference == "" {
				t.Reference = syntheticRef(code, t.Amount, t.TransactionDateTime)
			}
			if ref == "" {
				ref = t.Reference
			}
			inserted, other, err := s.insertTxn(ctx, tx, o, code, t, source)
			if err != nil {
				return err
			}
			if other != nil {
				foreign = append(foreign, foreignTxn{txn: t, other: *other})
			}
			if inserted {
				fresh = append(fresh, t)
			}
		}
		if len(foreign) > 0 {
			// A bank reference this answer reports is already recorded for ANOTHER order: one
			// transfer can never pay two orders. Nothing is granted or changed; the owner looks.
			for _, f := range foreign {
				if err := s.raiseDuplicateRef(ctx, tx, o, code, f.txn, f.other, via); err != nil {
					return err
				}
			}
			outcome = AlertDuplicateRef
			return nil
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
			// Money for an order that is already paid (e.g. on a replaced link, or a second
			// transfer after the grant), in mismatch (a top-up) or closed: one alert per NEW
			// bank transaction, keyed by that transaction's own reference.
			if (o.Status == "paid" || o.Status == "mismatch") && len(fresh) == 0 {
				outcome = "already_" + o.Status
				return nil
			}
			raised, late := false, len(fresh) > 0
			if len(fresh) > 0 {
				var err error
				if raised, late, err = s.lateFresh(ctx, tx, o, code, fresh, via); err != nil {
					return err
				}
			} else {
				// A closed order whose money was recorded before (e.g. the order closed after
				// the transaction was stored): one alert for it (deduplicated).
				r, err := s.raiseLate(ctx, tx, o, code, paidTotal, ref, via, nil)
				if err != nil {
					return err
				}
				raised = r
			}
			outcome = "late_payment"
			if !late || (!raised && len(fresh) == 0) {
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
// per bank reference) and, when the alert is new, an order.late_payment audit row. extra adds
// detail fields.
func (s *BillingService) raiseLate(ctx context.Context, tx *repository.Billing, o sqlcgen.PaymentOrder, code, amount int64, ref, via string, extra map[string]any) (bool, error) {
	return s.raiseLateKind(ctx, tx, AlertLatePayment, o, code, amount, ref, via, extra)
}

// raiseLateKind is raiseLate with the alert kind (late_payment or possible_double_payment);
// both write the order.late_payment audit row (its detail names the kind).
func (s *BillingService) raiseLateKind(ctx context.Context, tx *repository.Billing, kind string, o sqlcgen.PaymentOrder, code, amount int64, ref, via string, extra map[string]any) (bool, error) {
	detail := map[string]any{"code": o.Code, "user": o.UserID.String(), "status": o.Status, "orderAmountVnd": o.AmountVnd,
		"amountVnd": amount, "paymentRef": ref, "provider": o.Provider, "providerOrderCode": code, "via": via}
	for k, v := range extra {
		detail[k] = v
	}
	if kind != AlertLatePayment {
		detail["kind"] = kind
	}
	raised, err := s.raiseAlert(ctx, tx, kind, &o, code, amount, ref, detail)
	if err != nil || !raised {
		return raised, err
	}
	return true, tx.InsertAudit(ctx, domain.AuditRecord{Action: AuditOrderLatePayment, TargetType: "order", TargetID: o.ID.String(), Detail: detail})
}

// lateFresh raises the late-payment alerts for provider transactions recorded for the first
// time (fresh) on an order that is not pending. An order paid BY HAND (mark paid during a
// payOS outage, say) was granted on the owner's manual payment, whose bank reference the owner
// typed (payment_ref):
//   - a transfer with THAT reference is the granting payment: recorded, no alert, up to the
//     order amount (more is late);
//   - a transfer with another reference, for money up to the order amount not yet covered by
//     payOS money, may be a second payment (a cash receipt typed, plus the learner's payOS
//     transfer): a possible_double_payment alert, the owner checks;
//   - money beyond the order amount is late.
//
// Every other order: all fresh money is late. raised = a new alert; late = some money was late
// (or may be a double payment).
func (s *BillingService) lateFresh(ctx context.Context, tx *repository.Billing, o sqlcgen.PaymentOrder, code int64, fresh []ProviderTxn, via string) (raised, late bool, err error) {
	byHand := false
	manualRef := ""
	// roomRef: what transfers with the owner's reference may still cover silently; roomAny:
	// the part of the order amount no payOS money covers yet (another reference within it
	// may be a double payment, beyond it is late).
	roomRef, roomAny := int64(0), int64(0)
	if o.Status == "paid" {
		if byHand, err = tx.OrderPaidByHand(ctx, repository.UUIDParam(&o.ID)); err != nil {
			return false, false, err
		}
		if byHand {
			manualRef = strings.TrimSpace(o.PaymentRef.String)
			rows, err := tx.ListOrderTransactions(ctx, repository.UUIDParam(&o.ID))
			if err != nil {
				return false, false, err
			}
			isFresh := make(map[string]bool, len(fresh))
			for _, t := range fresh {
				isFresh[clipUTF8(t.Reference, 100)] = true
			}
			matched, all := int64(0), int64(0) // payOS money recorded before this call
			for _, r := range rows {
				if isFresh[r.Reference] {
					continue
				}
				all += r.AmountVnd
				if sameRef(r.Reference, manualRef) {
					matched += r.AmountVnd
				}
			}
			roomRef, roomAny = max(0, o.AmountVnd-matched), max(0, o.AmountVnd-all)
			// The owner's reference first: it covers the order before another transfer is judged.
			fresh = append([]ProviderTxn(nil), fresh...)
			sort.SliceStable(fresh, func(i, j int) bool {
				return sameRef(fresh[i].Reference, manualRef) && !sameRef(fresh[j].Reference, manualRef)
			})
		}
	}
	for _, t := range fresh {
		amount := t.Amount
		kind := AlertLatePayment
		var extra map[string]any
		if byHand {
			extra = map[string]any{"paidByHand": true, "transactionAmountVnd": t.Amount, "manualPaymentRef": manualRef}
			if sameRef(t.Reference, manualRef) {
				covered := min(amount, roomRef)
				roomRef -= covered
				roomAny = max(0, roomAny-covered)
				amount -= covered
				if amount == 0 {
					log.Printf("payos: order %s was paid by hand with reference %s: transaction %s (%d VND) recorded as that payment, not late", o.Code, manualRef, t.Reference, t.Amount)
					continue
				}
			} else if roomAny > 0 {
				// Not the reference the owner typed, for money the order amount still covers:
				// the learner's own transfer under another reference, or a second payment.
				covered := min(amount, roomAny)
				roomAny -= covered
				kind = AlertPossibleDoublePayment
				extra["refMismatch"] = true
			}
		}
		late = true
		r, err := s.raiseLateKind(ctx, tx, kind, o, code, amount, t.Reference, via, extra)
		if err != nil {
			return raised, late, err
		}
		raised = raised || r
	}
	return raised, late, nil
}

// sameRef: a provider bank reference equals the reference the owner typed (case and outer
// spaces ignored; an empty manual reference matches nothing).
func sameRef(ref, manual string) bool {
	return manual != "" && strings.EqualFold(strings.TrimSpace(ref), manual)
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

// foreignTxn: a transaction whose bank reference is recorded for another order.
type foreignTxn struct {
	txn   ProviderTxn
	other uuid.UUID
}

// insertTxn records a provider transaction for order o. inserted = new row; other = the
// reference is already recorded for a DIFFERENT order (the caller must not grant).
func (s *BillingService) insertTxn(ctx context.Context, tx *repository.Billing, o sqlcgen.PaymentOrder, code int64, t ProviderTxn, source string) (bool, *uuid.UUID, error) {
	oid := o.ID
	ref := clipUTF8(t.Reference, 100)
	_, err := tx.InsertPaymentTransaction(ctx, sqlcgen.InsertPaymentTransactionParams{
		Provider: ProviderPayOS, Reference: ref, OrderID: repository.UUIDParam(&oid),
		ProviderOrderCode: pgtype.Int8{Int64: code, Valid: code > 0}, AmountVnd: t.Amount, TransactionAt: repository.Text(clipUTF8(t.TransactionDateTime, 40)),
		CounterAccountName: repository.Text(clipUTF8(t.CounterAccountName, 120)), CounterAccountLast4: repository.Text(last4(t.CounterAccountLast4)),
		CounterBank: repository.Text(clipUTF8(t.CounterBank, 120)), Source: source,
	})
	if repository.IsNoRows(err) {
		// Recorded before: by this order (a replay / a second poll) or by another one.
		prev, err := tx.GetTransactionByRef(ctx, sqlcgen.GetTransactionByRefParams{Provider: ProviderPayOS, Reference: ref})
		if err != nil {
			return false, nil, err
		}
		if !prev.OrderID.Valid || uuid.UUID(prev.OrderID.Bytes) != o.ID {
			other := uuid.UUID(prev.OrderID.Bytes)
			return false, &other, nil
		}
		return false, nil, nil
	}
	return err == nil, nil, err
}

// raiseDuplicateRef: payOS reported, for order o (orderCode code), a bank reference already
// recorded for order other. Nothing is granted; an owner alert (one per reference) and a
// WARN log line say which orders share it.
func (s *BillingService) raiseDuplicateRef(ctx context.Context, tx *repository.Billing, o sqlcgen.PaymentOrder, code int64, t ProviderTxn, other uuid.UUID, via string) error {
	detail := map[string]any{"code": o.Code, "user": o.UserID.String(), "status": o.Status, "orderAmountVnd": o.AmountVnd,
		"amountVnd": t.Amount, "paymentRef": t.Reference, "provider": o.Provider, "providerOrderCode": code,
		"recordedForOrder": other.String(), "via": via}
	// The owner checks BOTH orders (the alert names the other one by its code too).
	if oc, err := tx.GetOrderCode(ctx, other); err == nil {
		detail["recordedForOrderCode"] = oc
	} else if !repository.IsNoRows(err) {
		return err
	}
	_, err := s.raiseAlert(ctx, tx, AlertDuplicateRef, &o, code, t.Amount, t.Reference, detail)
	return err
}

// ---------- reconcile job ----------

// ReconcileStats is one run of the reconcile job.
type ReconcileStats struct {
	Checked, Paid, Closed, Expired, Errors, Replaced, Watched int
}

// alertProviderDown counts a failed payOS status call (wrong API keys, outage, unknown error
// codes) for an order well past its link expiry on the ONE open outage alert: the first
// failure opens it, later ones add to its count and keep the last error, order and time. The
// order stays pending until payOS answers. The alert resolves itself at the end of a reconcile
// run once payOS answers and nothing failed for OutageQuietPeriod (resolveQuietOutage), so a
// long or flapping outage with many abandoned checkouts is one line for the owner and never
// pushes money alerts out of the list.
func (s *BillingService) alertProviderDown(ctx context.Context, o sqlcgen.PaymentOrder, errText string) {
	now := s.ent.Now()
	raw, _ := json.Marshal(map[string]any{"lastError": errText, "lastOrderCode": o.Code, "lastProviderOrderCode": o.ProviderOrderCode.Int64,
		"via": "reconcile"})
	r, err := s.db.UpsertProviderOutageAlert(context.WithoutCancel(ctx), sqlcgen.UpsertProviderOutageAlertParams{Detail: raw, Now: repository.TS(now)})
	if err != nil {
		log.Printf("payos: outage alert (order %s): %v", o.ID, err)
		return
	}
	if r.Occurrences == 1 {
		log.Printf("WARN billing alert %s: payOS status calls fail (%s): the owner must check the payOS keys", AlertProviderUnavailable, errText)
	}
}

// alertCheckFailed tells the owner about a status check that keeps failing for an order past
// its link expiry: a refused answer (one order) gets its own alert for that order at once;
// any other failure counts on the outage alert, unless the run was healthy (healthyRun) and
// this order's check failed OrderFailRunsAlert healthy runs in a row: then it is this order's
// trouble (order_check_failing alert), not an outage. runs = the order's failed healthy runs in
// a row.
func (s *BillingService) alertCheckFailed(ctx context.Context, r *CheckResult, runs int32, healthy bool) {
	o := r.Order
	kind, ref := AlertAnswerRefused, "refused:"+o.Code
	switch {
	case r.DataRefused:
	case healthy && runs >= OrderFailRunsAlert:
		kind, ref = AlertOrderCheckFailing, "check_failing:"+o.Code
	default:
		s.alertProviderDown(ctx, o, r.Error)
		return
	}
	detail := map[string]any{"code": o.Code, "user": o.UserID.String(), "providerOrderCode": o.ProviderOrderCode.Int64,
		"error": r.Error, "via": "reconcile"}
	if kind == AlertOrderCheckFailing {
		detail["failedRuns"] = runs
	}
	err := s.db.InTx(context.WithoutCancel(ctx), func(tx *repository.Billing) error {
		_, err := s.raiseAlert(ctx, tx, kind, &o, o.ProviderOrderCode.Int64, 0, ref, detail)
		return err
	})
	if err != nil {
		log.Printf("payos: %s alert for order %s: %v", kind, o.ID, err)
	}
}

// noteAnswered records that payOS answered a status call with a verified answer (or its
// "payment link not found", which also needs working keys). It never resolves the outage
// alert by itself (see resolveQuietOutage).
func (s *BillingService) noteAnswered() {
	s.answeredAt.Store(s.ent.Now().UnixNano())
}

// resolveQuietOutage runs at the end of a reconcile run: the open outage alert is resolved by
// the system (alert.resolve audit row, actor NULL) when its last failure is older than
// OutageQuietPeriod and payOS answered after that failure. A run with failures (flapping) or
// without any answer since (keys still wrong, nothing old enough to count) keeps it open.
func (s *BillingService) resolveQuietOutage(ctx context.Context) {
	at := s.answeredAt.Load()
	if at == 0 {
		return
	}
	ctx = context.WithoutCancel(ctx)
	now := s.ent.Now()
	rows, err := s.db.ResolveProviderOutageAlert(ctx, sqlcgen.ResolveProviderOutageAlertParams{Now: repository.TS(now),
		QuietBefore: repository.TS(now.Add(-OutageQuietPeriod)), AnsweredAt: repository.TS(time.Unix(0, at))})
	if err != nil {
		log.Printf("payos: resolve the outage alert: %v", err)
		return
	}
	for _, r := range rows {
		log.Printf("payos: status calls work again (no failure for %s): outage alert %d resolved (%d failed calls since %s)", OutageQuietPeriod,
			r.ID, r.Occurrences, r.CreatedAt.Time.UTC().Format(time.RFC3339))
		if err := s.db.InsertAudit(ctx, domain.AuditRecord{Action: AuditAlertResolve, TargetType: "alert", TargetID: strconv.FormatInt(r.ID, 10),
			Detail: map[string]any{"kind": AlertProviderUnavailable, "auto": true, "occurrences": r.Occurrences}}); err != nil {
			log.Printf("payos: audit the outage alert %d: %v", r.ID, err)
		}
	}
}

// runFailure is a status check of an order past its link expiry that failed in this run.
type runFailure struct {
	r      *CheckResult
	counts bool // past ProviderAlertAfter: the owner is told
}

// finishRun handles a reconcile run's failed checks once the whole run is known: in a healthy
// run (healthyRun) each failed order's runs-in-a-row count goes up (an outage or flapping run
// leaves the counts alone); the owner alerts are raised (alertCheckFailed); then a quiet
// outage alert is resolved.
func (s *BillingService) finishRun(ctx context.Context, failed []runFailure, answered int) {
	n := 0
	for _, f := range failed {
		if !f.r.DataRefused {
			n++
		}
	}
	healthy := healthyRun(n, answered)
	for _, f := range failed {
		runs := f.r.Order.ProviderFailRuns
		if healthy && !f.r.DataRefused {
			c, err := s.db.BumpOrderFailRuns(context.WithoutCancel(ctx), f.r.Order.ID)
			if err != nil {
				log.Printf("payos: count failed runs of order %s: %v", f.r.Order.ID, err)
			}
			runs = c
		}
		if f.counts {
			s.alertCheckFailed(ctx, f.r, runs, healthy)
		}
	}
	s.resolveQuietOutage(ctx)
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
	// Failed checks are judged at the end of the run (finishRun): whether payOS answered other
	// calls in the same run decides between the outage alert and an order's own alert.
	var failed []runFailure
	answered := 0
	note := func(r *CheckResult, err error, counts bool) {
		if err != nil || r == nil || !r.Checked {
			return
		}
		if r.Error == "" || r.Rejected {
			answered++
			return
		}
		failed = append(failed, runFailure{r: r, counts: counts})
	}
	defer func() { s.finishRun(ctx, failed, answered) }()
	for _, o := range orders {
		if !o.CheckoutUrl.Valid && now.Before(o.ExpiresAt.Time) {
			if linked, err := s.ensureLink(ctx, o); err == nil {
				o = linked
			}
		}
		r, err := s.check(ctx, o, checkOpts{via: "reconcile"})
		st.count(r, err)
		note(r, err, now.Sub(o.ExpiresAt.Time) > ProviderAlertAfter)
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
		} else {
			answered++
		}
	}
	// Paid orders: their codes (current and replaced) are asked again until the link expiry +
	// grace, with one last check after that, so a second transfer made after the grant raises
	// a late-payment alert even without the webhook (polling-only mode).
	watch, err := s.db.ListPaidCodesToWatch(ctx, sqlcgen.ListPaidCodesToWatchParams{Since: repository.TS(since),
		GraceSecs: int32(s.pay.PaidWatchGrace / time.Second), Before: repository.TS(now.Add(-time.Minute))})
	if err != nil {
		return st, err
	}
	for _, c := range watch {
		st.Watched++
		if _, _, err := s.checkReplacedCode(ctx, c.ProviderOrderCode, c.OrderID, c.CreatedAt.Time, "reconcile", "poll"); err != nil {
			st.Errors++
			log.Printf("payos reconcile: paid order code %d: %v", c.ProviderOrderCode, err)
		} else {
			answered++
		}
	}
	stale, err := s.db.ListStalePayOSOrders(ctx, repository.TS(since))
	if err != nil {
		return st, err
	}
	for _, o := range stale {
		r, err := s.check(ctx, o, checkOpts{via: "reconcile", force: true})
		st.count(r, err)
		note(r, err, true)
		if err != nil || !r.Checked || r.Order.Status != "pending" {
			continue
		}
		if r.Error != "" && !r.Rejected {
			// payOS did not answer (wrong keys, outage, an unknown error code) or its answer
			// was refused: the order may be paid, so it is never expired on a guess. It stays
			// pending, the owner is told (finishRun).
			continue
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
			if r.Rejected {
				// Expired because payOS says "payment link not found": a person should know.
				if _, err := s.raiseAlert(ctx, tx, AlertExpiredUnknown, &c, c.ProviderOrderCode.Int64, 0, "expired:"+c.Code,
					map[string]any{"code": c.Code, "user": c.UserID.String(), "providerOrderCode": c.ProviderOrderCode.Int64,
						"error": r.Error, "via": "reconcile"}); err != nil {
					return err
				}
			}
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

// checkReplacedCode asks payOS about an orderCode that is not (or no longer) the live code of
// a pending order — a replaced code, or any code of a paid order being watched — and applies
// any money on it. Only payOS "payment link not found" counts as an unknown code, and it is
// final only once any link made for it would have expired (issued more than the link TTL plus
// the stale-claim time ago: a create call that hung could still make it until then); before
// that it is asked again. Any other failure (wrong keys, outage) is returned with the code
// left unchecked, so the next run asks again.
func (s *BillingService) checkReplacedCode(ctx context.Context, code int64, orderID uuid.UUID, issuedAt time.Time, via, source string) (sqlcgen.PaymentOrder, string, error) {
	now := s.ent.Now()
	cctx, cancel := context.WithTimeout(ctx, s.pay.CallTimeout)
	st, err := s.provider.GetStatus(cctx, code)
	cancel()
	if err == nil || errors.Is(err, ErrProviderNotFound) {
		s.noteAnswered()
	}
	if err != nil {
		if !errors.Is(err, ErrProviderNotFound) {
			log.Printf("WARN payos: status of code %d (order %s) failed, asked again later: %v", code, orderID, err)
			return sqlcgen.PaymentOrder{}, "", err
		}
		last := pgtype.Text{}
		if now.Sub(issuedAt) > s.pay.LinkTTL+s.linkStaleAfter() {
			last = repository.Text(codeNotFound)
		}
		_ = s.db.SetCodeChecked(ctx, sqlcgen.SetCodeCheckedParams{ProviderOrderCode: code, Now: repository.TS(now), LastStatus: last})
		return sqlcgen.PaymentOrder{}, "", nil
	}
	o, outcome, err := s.applyStatus(ctx, orderID, code, st, via, source, nil)
	if err != nil {
		return o, outcome, err
	}
	if err := s.db.SetCodeChecked(ctx, sqlcgen.SetCodeCheckedParams{ProviderOrderCode: code, Now: repository.TS(now), LastStatus: repository.Text(clipUTF8(st.Status, 20))}); err != nil {
		return o, outcome, err
	}
	if outcome == "paid" {
		// Paid on an old link: close the current one (and any other open one) so it is not
		// paid a second time.
		s.cancelOpenCodes(ctx, o, code, "paid on a replaced link")
	}
	return o, outcome, nil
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
	masked = sigField.ReplaceAllString(masked, `"signature":"(removed)"`)
	raw, _ := json.Marshal(map[string]any{"trace": masked, "sha256": hex.EncodeToString(sum[:]), "bytes": len(body), "reason": reason})
	return raw
}

var longDigits = regexp.MustCompile(`[0-9]{8,}`)

// sigField: a "signature" value in a stored trace (a genuine signature must not be kept, even
// on a refused body).
var sigField = regexp.MustCompile(`"signature"\s*:\s*"[^"]*"?`)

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
	var paidOn sqlcgen.PaymentOrder // set when this call granted the order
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
		inserted, other, err := s.insertTxn(ctx, tx, o, ev.OrderCode, ev.Txn, "webhook")
		if err != nil {
			return err
		}
		if other != nil {
			// The bank reference is recorded for another order: never a second grant.
			outcome = AlertDuplicateRef
			return s.raiseDuplicateRef(ctx, tx, o, ev.OrderCode, ev.Txn, *other, "webhook")
		}
		if !inserted {
			outcome = "duplicate"
			return nil
		}
		switch {
		case o.Status == "paid":
			// A second, different transfer to a paid order (maybe on a replaced link): refund.
			// On an order paid by hand, the learner's own transfer is the granting payment.
			outcome = "already_paid"
			_, _, err := s.lateFresh(ctx, tx, o, ev.OrderCode, []ProviderTxn{ev.Txn}, "webhook")
			return err
		case o.Status != "pending":
			outcome = "late_payment"
			_, err := s.raiseLate(ctx, tx, o, ev.OrderCode, ev.Amount, ev.Reference, "webhook", nil)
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
		paid, err := s.payOrder(ctx, tx, o, orderPayment{source: "payment", ref: ev.Reference, via: "webhook", providerStatus: PayOSPaid,
			reason: "payOS webhook", code: ev.OrderCode})
		if err != nil {
			return err
		}
		paidOn = paid
		outcome = "paid"
		return nil
	})
	if err != nil {
		finish("error", err)
		return res, err
	}
	finish(outcome, nil)
	if outcome == "paid" {
		// Paid (maybe on a replaced link): close every other link of the order that could still
		// take money, the current one and replaced ones whose earlier cancel failed. In the
		// background, after the answer (CODE-36).
		s.cancelOpenCodesLater(ctx, paidOn, ev.OrderCode, "paid on another link")
	}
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
	var r *CheckResult
	if o.Status == "mismatch" {
		// Read-only: the owner sees what payOS reports now (status, amount paid) to decide on
		// a refund or a grant by hand. Nothing is recorded or changed.
		r = s.peek(ctx, o)
	} else {
		r, err = s.check(ctx, o, checkOpts{via: "check_now", force: true, requestedBy: &actor.ID, source: "check"})
		if err != nil {
			return nil, err
		}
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

// peek asks payOS about an order's current code without applying anything (check now on a
// mismatch order). Outcome "mismatch" with the provider status and amount paid.
func (s *BillingService) peek(ctx context.Context, o sqlcgen.PaymentOrder) *CheckResult {
	res := &CheckResult{Order: o, Outcome: "mismatch"}
	if s.provider == nil || !o.ProviderOrderCode.Valid {
		return res
	}
	cctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), s.pay.CallTimeout)
	st, err := s.provider.GetStatus(cctx, o.ProviderOrderCode.Int64)
	cancel()
	res.Checked = true
	if err == nil || errors.Is(err, ErrProviderNotFound) {
		s.noteAnswered()
	}
	if err != nil {
		res.Error = clipUTF8(err.Error(), 300)
		res.Rejected = errors.Is(err, ErrProviderNotFound)
		return res
	}
	res.Status = st.Status
	res.AmountPaid = st.AmountPaid
	if res.AmountPaid == 0 {
		for _, t := range st.Transactions {
			res.AmountPaid += t.Amount
		}
	}
	return res
}

// AdminAlert is an open owner alert.
type AdminAlert = sqlcgen.ListOpenAdminAlertsRow

// OpenAlerts lists the open owner alerts: the one open payOS outage alert first, then the
// money alerts newest first (up to 200), with the number of open alerts (total) so the page
// can say when some are not listed.
func (s *BillingService) OpenAlerts(ctx context.Context) ([]AdminAlert, int64, error) {
	rows, err := s.db.ListOpenAdminAlerts(ctx)
	if err != nil {
		return nil, 0, err
	}
	total, err := s.db.CountOpenAdminAlerts(ctx)
	return rows, total, err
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

// cancelOpenCodes cancels, best effort after the commit, every payOS link of a granted order
// that could still take money: its current code and the replaced codes whose last known status
// is not final (an earlier cancel may have failed), except paidCode (the link that paid; 0 =
// none, e.g. mark paid). A failed cancel is only logged: the paid-order watch still sees money
// on the code until the link expiry + grace (a late-payment alert). The code's status is not
// changed here (a cancel answer does not prove the link took no money; the watch reads the
// real status).
func (s *BillingService) cancelOpenCodes(ctx context.Context, o sqlcgen.PaymentOrder, paidCode int64, reason string) {
	if s.provider == nil || o.Provider != ProviderPayOS {
		return
	}
	s.cancelCodes(context.WithoutCancel(ctx), o, paidCode, reason)
}

// cancelLinksTimeout bounds one background run of cancelOpenCodesLater (each payOS call also
// has CallTimeout).
const cancelLinksTimeout = 2 * time.Minute

// cancelOpenCodesLater is cancelOpenCodes in the background (CODE-36): the payOS webhook
// answers first instead of waiting N x CallTimeout for the cancels of replaced links (a slow
// answer makes payOS retry: duplicate webhook rows, log noise). The grant is already
// committed and cancelOpenCodes never changes the DB, so nothing waits on it; each failure and
// the run's result are logged. Wait waits for these runs (tests, shutdown).
//
// A run is cancelled with the service's background context (UseBackground, cancelled by
// stopBackground at shutdown): the links it has not reached yet are logged as "not tried".
// Once shutdown began no run starts; its links are logged as "not tried" at once.
func (s *BillingService) cancelOpenCodesLater(ctx context.Context, o sqlcgen.PaymentOrder, paidCode int64, reason string) {
	if s.provider == nil || o.Provider != ProviderPayOS {
		return
	}
	ctx = context.WithoutCancel(ctx) // the request ends with the answer; keep its values
	s.bgMu.Lock()
	bg := s.bgCtx
	if bg == nil {
		bg = context.Background()
	}
	if bg.Err() != nil {
		s.bgMu.Unlock()
		dead, cancel := context.WithCancelCause(ctx)
		cancel(fmt.Errorf("shutting down: %w", context.Canceled))
		s.cancelCodes(dead, o, paidCode, reason)
		return
	}
	s.bg.Add(1)
	s.bgMu.Unlock()
	safego.Go(nil, "payos cancel open links", func() {
		defer s.bg.Done()
		cctx, cancel := context.WithTimeout(ctx, cancelLinksTimeout)
		defer cancel()
		defer context.AfterFunc(bg, cancel)()
		if tried, failed := s.cancelCodes(cctx, o, paidCode, reason); tried > 0 {
			log.Printf("payos: order %s paid via %d: canceled %d other open link(s) after the answer, %d failed", o.ID, paidCode, tried-failed, failed)
		}
	})
}

// UseBackground sets the process's background context (cancelled at shutdown before Wait).
func (s *BillingService) UseBackground(ctx context.Context) {
	s.bgMu.Lock()
	s.bgCtx = ctx
	s.bgMu.Unlock()
}

// Wait blocks until the background payOS cancels have finished. It holds bgMu, so no bg.Add
// runs while it waits (a new cancelOpenCodesLater waits for it, then sees the cancelled
// background context at shutdown and starts nothing: cancel that context before Wait).
func (s *BillingService) Wait() {
	s.bgMu.Lock()
	defer s.bgMu.Unlock()
	s.bg.Wait()
}

// cancelCodes cancels the open links of o except paidCode; tried/failed count the cancels
// (each failure is logged; a link not reached before ctx ended is logged as "not tried").
func (s *BillingService) cancelCodes(ctx context.Context, o sqlcgen.PaymentOrder, paidCode int64, reason string) (tried, failed int) {
	// The list is read even when ctx has ended, so every open link is logged.
	lctx, lcancel := context.WithTimeout(context.WithoutCancel(ctx), 10*time.Second)
	codes, err := s.db.ListOrderCodes(lctx, o.ID)
	lcancel()
	if err != nil {
		log.Printf("payos: codes of order %s: %v", o.ID, err)
		return 0, 0
	}
	for _, c := range codes {
		if c.ProviderOrderCode == paidCode || finalCodeStatus(c.LastStatus.String) {
			continue
		}
		tried++
		if ctx.Err() != nil {
			failed++
			log.Printf("payos: cancel link %d of order %s: not tried (%v)", c.ProviderOrderCode, o.ID, context.Cause(ctx))
			continue
		}
		cctx, cancel := context.WithTimeout(ctx, s.pay.CallTimeout)
		err := s.provider.Cancel(cctx, c.ProviderOrderCode, reason)
		cancel()
		if err != nil {
			failed++
			log.Printf("payos: cancel link %d of order %s: %v", c.ProviderOrderCode, o.ID, err)
		}
	}
	return tried, failed
}
