package repository

import (
	"context"
	"testing"
	"time"

	"github.com/google/uuid"
)

// The header queries (GET /progress/header, GET /review/count) must give the same numbers as
// the full summary and queue: the dashboard shows both at once.
func TestHeaderQueriesMatchSummaryAndQueue(t *testing.T) {
	pool := testPool(t)
	ctx := context.Background()
	uid := testUser(t, pool)
	other := testUser(t, pool)

	add := func(user uuid.UUID, ago time.Duration, task string, band *float32, version *string) {
		t.Helper()
		if _, err := pool.Exec(ctx, `INSERT INTO pronunciation_attempts
			(user_id, audio_url, reference_text, overall_score, fluency_score, word_scores, phoneme_scores,
			 task_type, rubric_score, rubric_version, created_at)
			VALUES ($1, 'a.wav', '', 70, 50, '[]', '[]', $2, $3, $4, now() - make_interval(secs => $5))`,
			user, task, band, version, ago.Seconds()); err != nil {
			t.Fatal(err)
		}
	}
	v2, v1 := "2.1", "1.0"
	b5, b6, b7, b40, b0 := float32(5.5), float32(6), float32(7), float32(40), float32(0)
	add(uid, time.Hour, "part1", &b7, &v2)
	add(uid, 50*time.Hour, "part2", &b6, &v2)
	add(uid, 3*time.Hour, "shadowing", &b5, &v2) // shadowing never counts
	add(uid, 4*time.Hour, "part3", &b40, &v1)    // rubric v1 (0–100) never counts
	add(uid, 5*time.Hour, "part1", &b0, &v2)     // not graded
	add(uid, 40*24*time.Hour, "part1", &b5, &v2) // older than 30 days
	add(uid, 2*time.Hour, "shadowing", nil, nil)
	add(other, time.Hour, "part1", &b5, &v2)

	progress := NewProgressRepository(pool)
	band, banded, err := progress.Band30(ctx, uid)
	if err != nil {
		t.Fatal(err)
	}
	sum, err := progress.Summary(ctx, uid, "Asia/Ho_Chi_Minh", time.Now().AddDate(0, 0, -70), time.Now().AddDate(0, 0, -14), 5)
	if err != nil {
		t.Fatal(err)
	}
	if band != sum.Last30Days.Band || banded != sum.Last30Days.Banded {
		t.Fatalf("Band30 = %v (%d), summary last30Days = %v (%d)", band, banded, sum.Last30Days.Band, sum.Last30Days.Banded)
	}
	if !near(band, 6.5) || banded != 2 {
		t.Fatalf("Band30 = %v (%d), want 6.5 from 2 attempts", band, banded)
	}
	if band, banded, err = progress.Band30(ctx, testUser(t, pool)); err != nil || band != 0 || banded != 0 {
		t.Fatalf("new learner: %v (%d) %v, want 0 (0)", band, banded, err)
	}

	// Review cards: due and not due, pronunciation words below and above the queue's bar.
	word := func(user uuid.UUID, w, kind string, due time.Duration, misses int, minScore float32) {
		t.Helper()
		if _, err := pool.Exec(ctx, `INSERT INTO review_words (user_id, word, last_score, kind, misses, min_score, due_at)
			VALUES ($1, $2, 50, $3, $4, $5, now() + make_interval(secs => $6))`, user, w, kind, misses, minScore, due.Seconds()); err != nil {
			t.Fatal(err)
		}
	}
	word(uid, "alpha", "vocab", -time.Hour, 1, 100)
	word(uid, "bravo", "saved", -time.Minute, 1, 100)
	word(uid, "charlie", "pronunciation", -time.Hour, 2, 80) // missed twice: counts
	word(uid, "delta", "pronunciation", -time.Hour, 1, 30)   // low score once: counts
	word(uid, "echo", "pronunciation", -time.Hour, 1, 80)    // one small slip: hidden
	word(uid, "foxtrot", "vocab", 48*time.Hour, 1, 100)      // not due yet
	word(other, "golf", "vocab", -time.Hour, 1, 100)

	reviews := NewReviewRepository(pool)
	due, err := reviews.CountDue(ctx, uid)
	if err != nil {
		t.Fatal(err)
	}
	queueDue, total, err := reviews.Count(ctx, uid)
	if err != nil {
		t.Fatal(err)
	}
	if due != queueDue || due != 4 || total != 5 {
		t.Fatalf("CountDue = %d, Count = %d due of %d, want 4 due of 5", due, queueDue, total)
	}
}
