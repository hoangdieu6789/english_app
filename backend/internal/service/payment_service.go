package service

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"math/big"
	"strings"
	"time"

	"github.com/jackc/pgx/v5/pgtype"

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
	// PaidWatchGrace: after a grant, the codes of a paid order are asked again (reconcile job)
	// until the link's expiry + this grace, so a second transfer is seen without a webhook.
	PaidWatchGrace time.Duration
}

// DefaultPaymentOptions: poll payOS at most every 5 s per order, 15-minute links (plan §6),
// 24 h reconcile window, paid orders watched until 30 minutes after their link expired.
func DefaultPaymentOptions() PaymentOptions {
	return PaymentOptions{FrontendOrigin: "http://localhost:3000", PollEvery: 5 * time.Second, LinkTTL: 15 * time.Minute,
		ReconcileWindow: 24 * time.Hour, CallTimeout: 8 * time.Second, PaidWatchGrace: 30 * time.Minute}
}

// ProviderAlertAfter: payOS status calls still failing this long after an order's link
// expired (wrong keys, outage) raise an owner alert; the order stays pending meanwhile.
const ProviderAlertAfter = time.Hour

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
	if o.PaidWatchGrace <= 0 {
		o.PaidWatchGrace = d.PaidWatchGrace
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

// ErrLinkPending: another request is making this order's payOS link right now. The order is
// returned without a link (HTTP 202); the order page polls until the link is stored.
var ErrLinkPending = errors.New("payment link is being created")

// linkStaleAfter: a link claim older than this is taken over (the call timeout plus a margin:
// the first call has surely ended by then).
func (s *BillingService) linkStaleAfter() time.Duration { return 2*s.pay.CallTimeout + 5*time.Second }

// ensureLink makes the payOS link of a pending order that has none. One create call per order
// at a time: the caller must win ClaimLinkCreation; losers get the stored link or
// ErrLinkPending. Taking over a failed or stale attempt switches to a NEW orderCode (payOS may
// have made the old link after a timeout); every code is kept in order_provider_codes, so a
// payment on any of the links still finds the order.
func (s *BillingService) ensureLink(ctx context.Context, o sqlcgen.PaymentOrder) (sqlcgen.PaymentOrder, error) {
	if s.provider == nil {
		return o, ErrPaymentsOff
	}
	if len(o.Code) > PayOSDescriptionMax {
		return o, fmt.Errorf("%w: order code longer than the payOS description limit", ErrProviderRejected)
	}
	now := s.ent.Now()
	newCode, err := newProviderOrderCode()
	if err != nil {
		return o, err
	}
	var claimed sqlcgen.PaymentOrder
	won := false
	// The previous code comes from the row itself, read under the row lock in the claim's
	// transaction (the caller's copy may be minutes old: two takeovers later it would name a
	// code that is no longer the one being replaced).
	var oldCode pgtype.Int8
	err = s.db.InTx(ctx, func(tx *repository.Billing) error {
		cur, err := tx.LockOrder(ctx, o.ID)
		if err != nil {
			return err
		}
		oldCode = cur.ProviderOrderCode
		c, err := tx.ClaimLinkCreation(ctx, sqlcgen.ClaimLinkCreationParams{
			ID: o.ID, Now: repository.TS(now), NewCode: newCode, Stale: repository.TS(now.Add(-s.linkStaleAfter())),
		})
		if repository.IsNoRows(err) {
			return nil
		}
		if err != nil {
			return err
		}
		claimed, won = c, true
		if c.ProviderOrderCode.Int64 != oldCode.Int64 {
			// Takeover: the old code stays mapped (payOS may hold a link for it).
			if err := tx.MarkProviderCodeReplaced(ctx, sqlcgen.MarkProviderCodeReplacedParams{ProviderOrderCode: oldCode.Int64, Now: repository.TS(now)}); err != nil {
				return err
			}
			return tx.InsertOrderProviderCode(ctx, sqlcgen.InsertOrderProviderCodeParams{
				ProviderOrderCode: c.ProviderOrderCode.Int64, OrderID: o.ID, Provider: ProviderPayOS, Now: repository.TS(now)})
		}
		return nil
	})
	if err != nil {
		if repository.IsUniqueViolation(err) {
			return o, ErrLinkPending // new code collided (1 in 10^11): the next poll retries
		}
		return o, err
	}
	if !won {
		cur, err := s.db.GetOrder(ctx, o.ID)
		if err != nil {
			return o, err
		}
		if cur.CheckoutUrl.Valid || cur.Status != "pending" {
			return cur, nil
		}
		return cur, ErrLinkPending
	}
	o = claimed
	cctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), s.pay.CallTimeout)
	defer cancel()
	link, err := s.provider.CreateLink(cctx, LinkRequest{
		OrderCode: o.ProviderOrderCode.Int64, Amount: o.AmountVnd, Description: o.Code,
		ReturnURL: s.orderURL(o, false), CancelURL: s.orderURL(o, true),
		Items:     []LinkItem{{Name: itemName(o), Quantity: 1, Price: o.AmountVnd}},
		ExpiresAt: o.ExpiresAt.Time,
	})
	if err != nil {
		log.Printf("payos: create link for order %s (code %d): %v", o.ID, o.ProviderOrderCode.Int64, err)
		_ = s.db.SetLinkFailed(context.WithoutCancel(ctx), sqlcgen.SetLinkFailedParams{ID: o.ID, ProviderOrderCode: o.ProviderOrderCode,
			ProviderError: repository.Text(clipUTF8(err.Error(), 300))})
		if oldCode.Valid && oldCode.Int64 != o.ProviderOrderCode.Int64 {
			// Best effort: close the replaced link at payOS (it stays mapped either way).
			c2, cancel2 := context.WithTimeout(context.WithoutCancel(ctx), s.pay.CallTimeout)
			_ = s.provider.Cancel(c2, oldCode.Int64, "replaced")
			cancel2()
		}
		return o, ErrProviderUnavailable
	}
	payTo, _ := json.Marshal(link.PayTo)
	linked, err := s.db.SetOrderLink(context.WithoutCancel(ctx), sqlcgen.SetOrderLinkParams{
		ID: o.ID, ProviderOrderCode: o.ProviderOrderCode,
		ProviderRef: repository.Text(clipUTF8(link.PaymentLinkID, 100)), CheckoutUrl: repository.Text(clipUTF8(link.CheckoutURL, 500)),
		QrCode: repository.Text(clipUTF8(link.QRCode, 1000)), PayTo: payTo, ProviderStatus: repository.Text(clipUTF8(link.Status, 20)),
	})
	if repository.IsNoRows(err) {
		// Our claim went stale and another request moved the order to a new code; this link
		// stays mapped through order_provider_codes (the reconcile job watches it).
		log.Printf("WARN payos: link for order %s code %d made after a takeover; kept as a replaced code", o.ID, o.ProviderOrderCode.Int64)
		// Nobody was shown this link (the order keeps the other one): close it at payOS, best
		// effort. Money paid on it anyway still finds the order (replaced code, reconcile).
		c2, cancel2 := context.WithTimeout(context.WithoutCancel(ctx), s.pay.CallTimeout)
		_ = s.provider.Cancel(c2, o.ProviderOrderCode.Int64, "replaced")
		cancel2()
		cur, gerr := s.db.GetOrder(context.WithoutCancel(ctx), o.ID)
		if gerr != nil {
			return o, gerr
		}
		if cur.CheckoutUrl.Valid || cur.Status != "pending" {
			return cur, nil
		}
		return cur, ErrLinkPending
	}
	if err != nil {
		return o, err
	}
	if oldCode.Valid && oldCode.Int64 != o.ProviderOrderCode.Int64 {
		c2, cancel2 := context.WithTimeout(context.WithoutCancel(ctx), s.pay.CallTimeout)
		_ = s.provider.Cancel(c2, oldCode.Int64, "replaced")
		cancel2()
	}
	return linked, nil
}
