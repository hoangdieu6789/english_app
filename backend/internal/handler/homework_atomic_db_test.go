package handler

import (
	"context"
	"errors"
	"net/http"
	"sync"
	"sync/atomic"
	"testing"

	"github.com/google/uuid"

	"englishapp/backend/internal/service"
)

// TestDBHomeworkPoolAtomic: 50 parallel pool reservations with 10 units left → exactly 10;
// 12 parallel answers on one item → exactly 2 graded tries claimed.
func TestDBHomeworkPoolAtomic(t *testing.T) {
	he := newHomeworkEnv(t, 0)
	env := he.adminEnv
	_, owner := env.user("owner", "owner")
	teacherID, teacher := env.user("teacher", "learner")
	learnerID, learner := env.user("learner", "learner")
	env.makeTeacher(owner, teacherID)
	c := env.newClass(teacher, "Atomic")
	env.expect(env.join(learner, *c.JoinCode), 200, "join")
	p1 := env.questionSet("part1", 2)
	a := env.newAssignment(teacher, c.ID, `{"kind":"ielts_part1","questionSetId":"`+p1.String()+`"}`)
	env.expect(env.do(http.MethodPost, "/api/admin/classes/"+c.ID+"/seats", owner, `{"source":"trial"}`), 201, "trial")
	ctx := context.Background()
	aid := uuid.MustParse(a.Assignment.ID)

	// Tries: 12 parallel claims on item 0 → 2 tickets, 10 ErrAssignmentNoTries.
	var ok, refused atomic.Int32
	var wg sync.WaitGroup
	tickets := make(chan *service.HomeworkTicket, 12)
	for i := 0; i < 12; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			tk, err := he.hw.Claim(ctx, learnerID, aid, 0, "part1")
			switch {
			case err == nil:
				ok.Add(1)
				tickets <- tk
			case errors.Is(err, service.ErrAssignmentNoTries):
				refused.Add(1)
			default:
				t.Error(err)
			}
		}()
	}
	wg.Wait()
	close(tickets)
	if ok.Load() != 2 || refused.Load() != 10 {
		t.Fatalf("claims ok %d refused %d", ok.Load(), refused.Load())
	}
	// Both released → the item is empty again (no result row left).
	var tk *service.HomeworkTicket
	for x := range tickets {
		tk = x
		he.hw.ReleaseTry(ctx, x)
	}
	var rows int
	_ = env.pool.QueryRow(ctx, `SELECT count(*) FROM class_assignment_results WHERE assignment_id = $1`, aid).Scan(&rows)
	if rows != 0 {
		t.Fatalf("released tries left %d rows", rows)
	}
	// The cap row went back to 0 and was deleted in the same transaction.
	var counted int
	_ = env.pool.QueryRow(ctx, `SELECT count(*) FROM class_assignment_tries WHERE assignment_id = $1`, aid).Scan(&counted)
	if counted != 0 {
		t.Fatalf("released tries: %d cap rows left", counted)
	}

	// Pool: 10 seats x 40 = 400 grading units; 390 used → 50 parallel → exactly 10. The
	// daily cap (20) would stop it at 20, so it is lifted for this check by spreading the
	// day counter: the cap is per learner, so reset it between.
	if _, err := env.pool.Exec(ctx, `INSERT INTO class_pool_usage (class_id, metric, period_start, used)
		VALUES ($1, 'class_grading', date_trunc('month', now() AT TIME ZONE 'UTC')::date, 390)`, c.ID); err != nil {
		t.Fatal(err)
	}
	var got, none atomic.Int32
	for i := 0; i < 50; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			r, miss, err := he.hw.ReservePool(ctx, tk, service.MetricClassGrading)
			switch {
			case err != nil:
				t.Error(err)
			case r != nil:
				got.Add(1)
			case miss != service.PoolEmpty:
				t.Errorf("an empty pool reported miss %d", miss)
			default:
				none.Add(1)
			}
		}()
	}
	wg.Wait()
	if got.Load() != 10 || none.Load() != 40 || env.usedPool(c.ID, "class_grading") != 400 {
		t.Fatalf("pool: got %d none %d used %d", got.Load(), none.Load(), env.usedPool(c.ID, "class_grading"))
	}
	var day int
	_ = env.pool.QueryRow(ctx, `SELECT used FROM class_pool_daily WHERE user_id = $1 AND metric = 'class_grading'`, learnerID).Scan(&day)
	if day != 10 {
		t.Fatalf("daily counter %d", day)
	}
	// Release gives the unit and the day back; never below 0.
	r, _, err := he.hw.ReservePool(ctx, tk, service.MetricClassSpeech)
	if err != nil || r == nil {
		t.Fatalf("speech unit: %v %v", r, err)
	}
	he.hw.ReleasePool(ctx, r)
	he.hw.ReleasePool(ctx, r)
	if env.usedPool(c.ID, "class_speech") != 0 {
		t.Fatalf("speech after release %d", env.usedPool(c.ID, "class_speech"))
	}
	// Daily cap: 20 pool-graded answers per learner per day.
	if _, err := env.pool.Exec(ctx, `UPDATE class_pool_usage SET used = 0 WHERE class_id = $1`, c.ID); err != nil {
		t.Fatal(err)
	}
	got.Store(0)
	lastMiss := service.PoolTaken
	for i := 0; i < 15; i++ {
		r, miss, _ := he.hw.ReservePool(ctx, tk, service.MetricClassGrading)
		if r != nil {
			got.Add(1)
		}
		lastMiss = miss
	}
	if got.Load() != 10 || lastMiss != service.PoolDailyCap { // 10 already today + 10 = the cap of 20
		t.Fatalf("daily cap let %d through (miss %d)", got.Load(), lastMiss)
	}
	// Speech has its own daily cap (PoolDailySpeech): the grading cap does not touch it.
	if _, err := env.pool.Exec(ctx, `INSERT INTO class_pool_daily (user_id, metric, day, used) VALUES ($1, 'class_speech', (now() AT TIME ZONE 'UTC')::date, $2)
		ON CONFLICT (user_id, metric, day) DO UPDATE SET used = EXCLUDED.used`, learnerID, service.PoolDailySpeech-1); err != nil {
		t.Fatal(err)
	}
	if r, _, err := he.hw.ReservePool(ctx, tk, service.MetricClassSpeech); err != nil || r == nil {
		t.Fatalf("last speech unit of the day: %v %v", r, err)
	}
	if r, miss, err := he.hw.ReservePool(ctx, tk, service.MetricClassSpeech); err != nil || r != nil || miss != service.PoolDailyCap {
		t.Fatalf("speech over the daily cap: %v %d %v", r, miss, err)
	}
	// A disabled learner gets nothing from the pool.
	if _, err := env.pool.Exec(ctx, `UPDATE users SET disabled_at = now() WHERE id = $1`, learnerID); err != nil {
		t.Fatal(err)
	}
	if _, _, err := he.hw.ReservePool(ctx, tk, service.MetricClassSpeech); !errors.Is(err, service.ErrAccountDisabled) {
		t.Fatalf("disabled: %v", err)
	}
}
