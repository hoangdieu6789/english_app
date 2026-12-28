package service

// SUB-001 P3 round-4 review fixes (DB tests): the payOS outage alert is sticky (it resolves at
// the end of a reconcile run once payOS answered and nothing failed for OutageQuietPeriod, so
// flapping keeps ONE open row whose count grows, with no resolve audits); an order whose
// checks keep failing on its own gets its own alert (order_check_failing) after
// OrderFailRunsAlert runs; the alert list keeps the outage row on top of 200 other rows and
// our orders' alerts before unknown-order money; a signed answer with a fractional amount is
// refused for that order (not an outage).

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
)

// round4Env: payOS through the HTTP stand-in (the real client), n abandoned checkouts with
// distinct creation times (a stable reconcile order), all aged past ProviderAlertAfter.
func round4Env(t *testing.T, n int) (*payEnv, *payOSStandIn, []uuid.UUID, []int64) {
	env := newPayEnv(t, 5*time.Second)
	si := newPayOSStandIn(t, testHookKey)
	env.bill.UsePayments(NewPayOS(PayOSConfig{ClientID: "cid", APIKey: "akey", ChecksumKey: testHookKey, BaseURL: si.srv.URL}),
		PaymentOptions{FrontendOrigin: "https://app.example", PollEvery: 5 * time.Second, CallTimeout: 5 * time.Second})
	var ids []uuid.UUID
	var codes []int64
	for i := 0; i < n; i++ {
		env.set(env.now.Add(time.Second))
		oid, code := env.order(env.user("r4ab"+strconv.Itoa(i), "learner"), "premium_1m")
		ids, codes = append(ids, oid), append(codes, code)
	}
	env.set(env.now.Add(env.bill.pay.LinkTTL + 2*time.Hour))
	return env, si, ids, codes
}

func (env *payEnv) reconcile() {
	env.t.Helper()
	if _, err := env.bill.Reconcile(context.Background()); err != nil {
		env.t.Fatal(err)
	}
}

func (env *payEnv) outage() (rows, open, occ int) {
	env.t.Helper()
	rows = env.count(`SELECT count(*) FROM admin_alerts WHERE kind = 'provider_unavailable'`)
	open = env.count(`SELECT count(*) FROM admin_alerts WHERE kind = 'provider_unavailable' AND resolved_at IS NULL`)
	occ = env.count(`SELECT COALESCE(max(occurrences), 0) FROM admin_alerts WHERE kind = 'provider_unavailable' AND resolved_at IS NULL`)
	return
}

func (env *payEnv) autoResolves() int {
	return env.count(`SELECT count(*) FROM audit_log WHERE action = 'alert.resolve' AND actor_id IS NULL AND (detail->>'auto')::bool
		AND target_id IN (SELECT id::text FROM admin_alerts WHERE kind = 'provider_unavailable')`)
}

// The reviewer's flapping payOS (every other status call 401) over abandoned checkouts and 5
// reconcile runs: ONE outage row, open all along, its count growing; no resolve audit. With 56
// orders the SAME 28 orders fail in every run, still no per-order alert (a run with that many
// failures is not healthy: they count on the outage). Calm again: it stays open until the
// quiet period has passed, then one run resolves it once.
func TestDBPayOSFlappingKeepsOneOutageAlert(t *testing.T) {
	env, si, _, _ := round4Env(t, 56)
	si.mu.Lock()
	si.flap = true
	si.mu.Unlock()
	prev := 0
	for run := 0; run < 5; run++ {
		env.reconcile()
		rows, open, occ := env.outage()
		if rows != 1 || open != 1 || occ <= prev || env.autoResolves() != 0 {
			t.Fatalf("run %d: rows %d open %d occurrences %d (before %d) resolves %d", run, rows, open, occ, prev, env.autoResolves())
		}
		prev = occ
		env.set(env.now.Add(ReconcileEvery))
	}
	if prev != 5*28 {
		t.Fatalf("occurrences after 5 flapping runs = %d", prev)
	}
	if n := env.count(`SELECT count(*) FROM admin_alerts WHERE kind = 'order_check_failing'`); n != 0 {
		t.Fatalf("order_check_failing alerts while flapping = %d", n)
	}
	// payOS is calm again: answered runs inside the quiet period keep the alert open.
	si.mu.Lock()
	si.flap = false
	si.mu.Unlock()
	env.reconcile()
	if _, open, _ := env.outage(); open != 1 {
		t.Fatal("resolved by the first calm run")
	}
	// (the last failure was one interval before the first calm run)
	env.set(env.now.Add(ReconcileEvery / 2))
	env.reconcile()
	if _, open, _ := env.outage(); open != 1 {
		t.Fatal("resolved before the quiet period")
	}
	env.set(env.now.Add(ReconcileEvery/2 + time.Minute))
	env.reconcile()
	rows, open, _ := env.outage()
	if rows != 1 || open != 0 || env.autoResolves() != 1 {
		t.Fatalf("after the quiet period: rows %d open %d resolves %d", rows, open, env.autoResolves())
	}
	env.set(env.now.Add(ReconcileEvery))
	env.reconcile()
	if rows, _, _ := env.outage(); rows != 1 || env.autoResolves() != 1 {
		t.Fatalf("later run: rows %d resolves %d", rows, env.autoResolves())
	}
}

// One order's status checks keep failing (HTTP 500 for its code) while payOS answers for the
// other orders: after OrderFailRunsAlert runs it gets its own alert (once) and stops counting
// on the outage alert, which then resolves after the quiet period. The order stays pending.
func TestDBPayOSOneOrderKeepsFailing(t *testing.T) {
	env, si, ids, codes := round4Env(t, 10)
	bad := ids[3]
	si.mu.Lock()
	si.failCodes[codes[3]] = true
	si.mu.Unlock()
	failing := func() int {
		return env.count(`SELECT count(*) FROM admin_alerts WHERE kind = 'order_check_failing' AND order_id = $1 AND resolved_at IS NULL
			AND (detail->>'failedRuns')::int >= $2 AND detail->>'error' LIKE '%HTTP 500%'`, bad, OrderFailRunsAlert)
	}
	for run := 1; run <= OrderFailRunsAlert+2; run++ {
		env.reconcile()
		want := 0
		if run >= OrderFailRunsAlert {
			want = 1
		}
		if got := failing(); got != want {
			t.Fatalf("run %d: order_check_failing = %d, want %d", run, got, want)
		}
		_, _, occ := env.outage()
		if run < OrderFailRunsAlert && occ != run {
			t.Fatalf("run %d: outage occurrences %d", run, occ)
		}
		env.set(env.now.Add(ReconcileEvery + time.Minute))
	}
	if n := env.count(`SELECT count(*) FROM admin_alerts WHERE kind = 'order_check_failing'`); n != 1 {
		t.Fatalf("order_check_failing rows = %d", n)
	}
	// Runs 3+ count on the order alert only: the outage alert went quiet and resolved.
	if rows, open, _ := env.outage(); rows != 1 || open != 0 || env.autoResolves() != 1 {
		t.Fatalf("outage: rows %d open %d resolves %d", rows, open, env.autoResolves())
	}
	var status string
	var runs int
	_ = env.pool.QueryRow(context.Background(), `SELECT status, provider_fail_runs FROM payment_orders WHERE id = $1`, bad).Scan(&status, &runs)
	if status != "pending" || runs != OrderFailRunsAlert+2 {
		t.Fatalf("bad order: %s, failed runs %d", status, runs)
	}
	// payOS answers for it again: the count goes back to 0.
	si.mu.Lock()
	delete(si.failCodes, codes[3])
	si.mu.Unlock()
	env.reconcile()
	_ = env.pool.QueryRow(context.Background(), `SELECT provider_fail_runs FROM payment_orders WHERE id = $1`, bad).Scan(&runs)
	if runs != 0 {
		t.Fatalf("failed runs after an answer = %d", runs)
	}
}

// A real outage (every call 401) over several runs: one outage row, no per-order alerts (no
// call was answered). Keys fixed: a learner's poll that works does not resolve it, nor does
// the first run; the run after the quiet period resolves it once (one audit row).
func TestDBPayOSOutageCleanRecovery(t *testing.T) {
	env, si, ids, _ := round4Env(t, 20)
	ctx := context.Background()
	si.setDeny(true)
	for run := 0; run < OrderFailRunsAlert+1; run++ {
		env.reconcile()
		env.set(env.now.Add(ReconcileEvery))
	}
	rows, open, occ := env.outage()
	if rows != 1 || open != 1 || occ != 20*(OrderFailRunsAlert+1) {
		t.Fatalf("outage: rows %d open %d occurrences %d", rows, open, occ)
	}
	if n := env.count(`SELECT count(*) FROM admin_alerts WHERE kind = 'order_check_failing'`); n != 0 {
		t.Fatalf("per-order alerts in a full outage = %d", n)
	}
	si.setDeny(false)
	// A learner's poll is answered: still open (no single success resolves it).
	var uid uuid.UUID
	_ = env.pool.QueryRow(ctx, `SELECT user_id FROM payment_orders WHERE id = $1`, ids[0]).Scan(&uid)
	env.set(env.now.Add(OutageQuietPeriod))
	if _, err := env.bill.GetMyOrder(ctx, uid, ids[0]); err != nil {
		t.Fatal(err)
	}
	if _, open, _ := env.outage(); open != 1 {
		t.Fatal("a poll resolved the outage alert")
	}
	env.reconcile()
	if rows, open, _ := env.outage(); rows != 1 || open != 0 || env.autoResolves() != 1 {
		t.Fatalf("after the quiet period: rows %d open %d resolves %d", rows, open, env.autoResolves())
	}
	var detail string
	_ = env.pool.QueryRow(ctx, `SELECT detail->>'autoResolved' FROM admin_alerts WHERE kind = 'provider_unavailable'`).Scan(&detail)
	if detail != "true" {
		t.Fatalf("autoResolved = %q", detail)
	}
	env.set(env.now.Add(ReconcileEvery))
	env.reconcile()
	if rows, _, _ := env.outage(); rows != 1 || env.autoResolves() != 1 {
		t.Fatalf("later run: rows %d resolves %d", rows, env.autoResolves())
	}
}

// The alert list: the outage row does not take one of the 200 slots, and alerts about our
// orders come before unknown-order money (a burst of newer unknown_order rows cannot push a
// late payment out).
func TestDBAdminAlertsListOrder(t *testing.T) {
	env := newPayEnv(t, 5*time.Second)
	ctx := context.Background()
	host, _ := env.order(env.user("r4list", "learner"), "premium_1m")
	insert := func(kind string, order *uuid.UUID, n int, at time.Time) {
		for i := 0; i < n; i++ {
			if _, err := env.pool.Exec(ctx, `INSERT INTO admin_alerts (kind, order_id, amount_vnd, reference, created_at) VALUES ($1, $2, 1000, $3, $4)`,
				kind, order, "FT-TEST-R4-"+kind+"-"+uuid.NewString()[:12], at.Add(time.Duration(i)*time.Millisecond)); err != nil {
				t.Fatal(err)
			}
		}
	}
	insert("late_payment", &host, 120, env.now)
	insert("possible_double_payment", &host, 40, env.now)
	insert("mismatch", &host, 40, env.now)
	insert("unknown_order", nil, 250, env.now.Add(time.Hour)) // newer
	if _, err := env.pool.Exec(ctx, `INSERT INTO admin_alerts (kind, detail, created_at, last_seen_at, occurrences)
		VALUES ('provider_unavailable', '{"lastError":"HTTP 401"}', $1, $1, 9)`, env.now); err != nil {
		t.Fatal(err)
	}
	rows, total, err := env.bill.OpenAlerts(ctx)
	if err != nil {
		t.Fatal(err)
	}
	kinds := map[string]int{}
	for _, a := range rows {
		kinds[a.Kind]++
	}
	if len(rows) != 201 || rows[0].Kind != AlertProviderUnavailable || total != 451 || kinds["late_payment"] != 120 ||
		kinds["possible_double_payment"] != 40 || kinds["mismatch"] != 40 || kinds["unknown_order"] != 0 {
		t.Fatalf("list: %d rows, total %d, first %q, kinds %v", len(rows), total, rows[0].Kind, kinds)
	}
	// Without the outage row: still 200 rows, our orders first, then the newest unknown ones.
	if _, err := env.pool.Exec(ctx, `UPDATE admin_alerts SET resolved_at = now() WHERE kind = 'provider_unavailable' AND resolved_at IS NULL`); err != nil {
		t.Fatal(err)
	}
	if _, err := env.pool.Exec(ctx, `UPDATE admin_alerts SET resolved_at = now() WHERE kind = 'late_payment' AND order_id = $1
		AND id IN (SELECT id FROM admin_alerts WHERE kind = 'late_payment' AND order_id = $1 ORDER BY id LIMIT 100)`, host); err != nil {
		t.Fatal(err)
	}
	rows, _, err = env.bill.OpenAlerts(ctx)
	if err != nil {
		t.Fatal(err)
	}
	kinds = map[string]int{}
	for i, a := range rows {
		kinds[a.Kind]++
		if a.Kind == AlertUnknownOrder && i < 100 {
			t.Fatalf("unknown_order at %d before our orders", i)
		}
	}
	if len(rows) != 200 || kinds["unknown_order"] != 100 || kinds["late_payment"] != 20 {
		t.Fatalf("list without outage: %d rows, kinds %v", len(rows), kinds)
	}
}

func TestHealthyRun(t *testing.T) {
	for _, c := range []struct {
		failed, answered int
		want             bool
	}{{0, 0, false}, {1, 0, false}, {1, 4, false}, {1, 5, true}, {1, 54, true}, {28, 28, false}, {2, 10, true}, {3, 10, false}} {
		if got := healthyRun(c.failed, c.answered); got != c.want {
			t.Errorf("healthyRun(%d, %d) = %v", c.failed, c.answered, got)
		}
	}
}

// A signed status answer with a fractional amount (149000.5) is refused for that order
// (ErrProviderDataRefused: an answer_refused alert in the reconcile job), not an outage.
func TestPayOSStatusFractionIsDataRefusal(t *testing.T) {
	const key = "frac-status-key"
	for _, data := range []string{
		`{"id":"pl1","orderCode":123456789012,"amount":149000.5,"amountPaid":0,"status":"PENDING","transactions":[]}`,
		`{"id":"pl1","orderCode":123456789012,"amount":149000,"amountPaid":149000,"status":"PAID","transactions":[{"reference":"FT1","amount":149000.5,"description":"SPK"}]}`,
	} {
		sig, _ := PayOSSign(key, []byte(data))
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			_, _ = w.Write([]byte(`{"code":"00","desc":"success","data":` + data + `,"signature":"` + sig + `"}`))
		}))
		p := NewPayOS(PayOSConfig{ClientID: "c", APIKey: "a", ChecksumKey: key, BaseURL: srv.URL})
		_, err := p.GetStatus(context.Background(), 123456789012)
		srv.Close()
		if !errors.Is(err, ErrProviderDataRefused) || !strings.Contains(err.Error(), "149000.5") {
			t.Fatalf("%s: %v", data, err)
		}
	}
}
