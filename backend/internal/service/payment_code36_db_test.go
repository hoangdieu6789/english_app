package service

import (
	"context"
	"testing"
	"time"
)

// blockingCancels is the fake payOS whose Cancel waits: until release is closed, or (hang)
// until the call's own timeout.
type blockingCancels struct {
	*FakeProvider
	started chan int64
	release chan struct{}
	hang    bool
}

func (b *blockingCancels) Cancel(ctx context.Context, code int64, reason string) error {
	b.started <- code
	if b.hang {
		<-ctx.Done()
		return ctx.Err()
	}
	<-b.release
	return b.FakeProvider.Cancel(ctx, code, reason)
}

// CODE-36: the webhook answers before the payOS cancels of the order's other open links; the
// cancels run in the background and still close the replaced link.
func TestDBPayOSWebhookAnswersBeforeCancels(t *testing.T) {
	env := newPayEnv(t, time.Nanosecond)
	ctx := context.Background()
	uid := env.user("code36", "learner")
	oid, codeA, codeB := env.staleTakeover(uid)
	// The cancel of A at the takeover "failed": the link is still open at payOS.
	env.fake.SetStatus(codeA, PayOSPending)
	if _, err := env.pool.Exec(ctx, `UPDATE order_provider_codes SET last_status = NULL WHERE provider_order_code = $1`, codeA); err != nil {
		t.Fatal(err)
	}
	slow := &blockingCancels{FakeProvider: env.fake, started: make(chan int64, 4), release: make(chan struct{})}
	env.bill.UsePayments(slow, PaymentOptions{FrontendOrigin: "https://app.example", PollEvery: time.Nanosecond, CallTimeout: 5 * time.Second})

	type answer struct {
		res *WebhookResult
		err error
	}
	done := make(chan answer, 1)
	go func() {
		res, err := env.bill.HandleWebhook(ctx, WebhookBody(testHookKey, codeB, 149000, "FT-C36-"+env.tag[:6], true), "")
		done <- answer{res, err}
	}()
	var a answer
	select {
	case a = <-done:
	case <-time.After(3 * time.Second):
		close(slow.release)
		t.Fatal("the webhook waited for the payOS cancel")
	}
	if a.err != nil || a.res.Outcome != "paid" {
		t.Fatalf("webhook: %+v %v", a.res, a.err)
	}
	// Granted and recorded before any cancel finished.
	if n := env.count(`SELECT count(*) FROM payment_orders WHERE id = $1 AND status = 'paid'`, oid); n != 1 {
		t.Fatalf("order not paid at answer time")
	}
	if env.blocks(uid) != 1 {
		t.Fatalf("subscription blocks = %d", env.blocks(uid))
	}
	if code := <-slow.started; code != codeA {
		t.Fatalf("cancel started for %d, want the replaced link %d", code, codeA)
	}
	if st, _ := env.fake.GetStatus(ctx, codeA); st.Status != PayOSPending {
		t.Fatalf("link A already %s while its cancel waits", st.Status)
	}
	close(slow.release)
	env.bill.Wait()
	if st, err := env.fake.GetStatus(ctx, codeA); err != nil || st.Status != PayOSCancelled {
		t.Fatalf("replaced link A after the background cancel: %+v %v", st, err)
	}
	if st, err := env.fake.GetStatus(ctx, codeB); err != nil || st.Status == PayOSCancelled {
		t.Fatalf("the link that paid was cancelled: %+v %v", st, err)
	}
}

// A payOS that never answers the cancel: the background run ends at the call timeout and the
// paid order stays paid (the paid-order watch still sees money on the open link).
func TestDBPayOSBackgroundCancelTimesOut(t *testing.T) {
	env := newPayEnv(t, time.Nanosecond)
	ctx := context.Background()
	uid := env.user("code36t", "learner")
	oid, codeA, codeB := env.staleTakeover(uid)
	env.fake.SetStatus(codeA, PayOSPending)
	if _, err := env.pool.Exec(ctx, `UPDATE order_provider_codes SET last_status = NULL WHERE provider_order_code = $1`, codeA); err != nil {
		t.Fatal(err)
	}
	hang := &blockingCancels{FakeProvider: env.fake, started: make(chan int64, 4), hang: true}
	env.bill.UsePayments(hang, PaymentOptions{FrontendOrigin: "https://app.example", PollEvery: time.Nanosecond, CallTimeout: 50 * time.Millisecond})
	t0 := time.Now()
	if res, err := env.bill.HandleWebhook(ctx, WebhookBody(testHookKey, codeB, 149000, "FT-C36T-"+env.tag[:6], true), ""); err != nil || res.Outcome != "paid" {
		t.Fatalf("webhook: %+v %v", res, err)
	}
	if took := time.Since(t0); took > 2*time.Second {
		t.Fatalf("webhook took %s", took)
	}
	env.bill.Wait()
	if st, _ := env.fake.GetStatus(ctx, codeA); st.Status != PayOSPending {
		t.Fatalf("link A = %s, want still pending after the failed cancel", st.Status)
	}
	if n := env.count(`SELECT count(*) FROM payment_orders WHERE id = $1 AND status = 'paid'`, oid); n != 1 {
		t.Fatalf("order not paid")
	}
}
