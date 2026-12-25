package repository

// Integration tests against a real Postgres with all migrations applied. They are skipped
// unless TEST_DATABASE_URL is set, e.g.:
//
//	docker run -d --rm --name pg -e POSTGRES_PASSWORD=pw -p 55439:5432 postgres:16-alpine
//	(apply db/migrations/*.up.sql in order)
//	TEST_DATABASE_URL=postgres://postgres:pw@localhost:55439/postgres?sslmode=disable go test ./internal/repository/

import (
	"context"
	"math"
	"os"
	"strconv"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"
)

func testPool(t *testing.T) *pgxpool.Pool {
	t.Helper()
	url := os.Getenv("TEST_DATABASE_URL")
	if url == "" {
		t.Skip("TEST_DATABASE_URL not set")
	}
	pool, err := pgxpool.New(context.Background(), url)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	return pool
}

func testUser(t *testing.T, pool *pgxpool.Pool) uuid.UUID {
	t.Helper()
	ctx := context.Background()
	var id uuid.UUID
	if err := pool.QueryRow(ctx, `INSERT INTO users (email, password_hash) VALUES ($1, 'x') RETURNING id`,
		uuid.NewString()+"@test.local").Scan(&id); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _, _ = pool.Exec(context.Background(), `DELETE FROM users WHERE id = $1`, id) })
	return id
}

func TestDailyGoalColumn(t *testing.T) {
	pool := testPool(t)
	ctx := context.Background()
	uid := testUser(t, pool)
	users := NewUserRepository(pool)
	u, err := users.GetByID(ctx, uid)
	if err != nil {
		t.Fatal(err)
	}
	if u.DailyGoal != 10 {
		t.Fatalf("default daily goal = %d, want 10", u.DailyGoal)
	}
	goals := NewDailyGoalRepository(pool)
	if err := goals.UpdateDailyGoal(ctx, uid, 30); err != nil {
		t.Fatal(err)
	}
	if u, _ = users.GetByID(ctx, uid); u.DailyGoal != 30 {
		t.Fatalf("daily goal = %d, want 30", u.DailyGoal)
	}
	for _, bad := range []int{4, 51} {
		if err := goals.UpdateDailyGoal(ctx, uid, bad); err == nil {
			t.Errorf("UpdateDailyGoal(%d): the CHECK constraint did not reject it", bad)
		}
	}
}

func TestSampleVoiceColumn(t *testing.T) {
	pool := testPool(t)
	ctx := context.Background()
	uid := testUser(t, pool)
	users := NewUserRepository(pool)
	u, err := users.GetByID(ctx, uid)
	if err != nil {
		t.Fatal(err)
	}
	if u.SampleVoice != "" {
		t.Fatalf("default sample voice = %q, want \"\" (NULL)", u.SampleVoice)
	}
	voices := NewSampleVoiceRepository(pool)
	if err := voices.UpdateSampleVoice(ctx, uid, "en-GB-SoniaNeural"); err != nil {
		t.Fatal(err)
	}
	if u, _ = users.GetByID(ctx, uid); u.SampleVoice != "en-GB-SoniaNeural" {
		t.Fatalf("sample voice = %q, want Sonia", u.SampleVoice)
	}
	if err := voices.UpdateSampleVoice(ctx, uid, "en-US-GuyNeural"); err == nil {
		t.Error("the CHECK constraint did not reject en-US-GuyNeural")
	}
	if err := voices.UpdateSampleVoice(ctx, uid, ""); err != nil {
		t.Fatal(err)
	}
	if u, _ = users.GetByID(ctx, uid); u.SampleVoice != "" {
		t.Fatalf("after clear: %q, want \"\"", u.SampleVoice)
	}
}

func TestWeekCompareQuery(t *testing.T) {
	pool := testPool(t)
	ctx := context.Background()
	uid := testUser(t, pool)
	other := testUser(t, pool)

	// Bounds as the service makes them: last Monday, this Monday, now - 7 days.
	thisStart := time.Date(2026, 11, 2, 0, 0, 0, 0, time.UTC)
	lastStart := thisStart.AddDate(0, 0, -7)
	lastEnd := time.Date(2026, 10, 28, 12, 0, 0, 0, time.UTC) // "now" = Wednesday 2026-11-04 12:00

	words := func(endMs int) string {
		return `[{"word":"a","offsetMs":500,"durationMs":` + itoa(endMs-500) + `}]`
	}
	add := func(user uuid.UUID, at time.Time, task string, acc float32, band *float32, version *string, wordScores string) {
		t.Helper()
		if _, err := pool.Exec(ctx, `INSERT INTO pronunciation_attempts
			(user_id, audio_url, reference_text, overall_score, fluency_score, word_scores, phoneme_scores,
			 task_type, rubric_score, rubric_version, created_at)
			VALUES ($1, 'a.wav', '', $2, 50, $3::jsonb, '[]', $4, $5, $6, $7)`,
			user, acc, wordScores, task, band, version, at); err != nil {
			t.Fatal(err)
		}
	}
	v2, v1 := "2.1", "1.0"
	b6, b7, b40 := float32(6), float32(7), float32(40)

	// This week: 3 attempts (one IELTS with band 7), 2 s + 3 s + no word timing.
	add(uid, thisStart.Add(time.Hour), "shadowing", 80, nil, nil, words(2000))
	add(uid, thisStart.Add(26*time.Hour), "part1", 70, &b7, &v2, words(3000))
	add(uid, thisStart.Add(27*time.Hour), "shadowing", 90, nil, nil, `[]`)
	// Last week, before lastEnd: 2 attempts (one band 6, one v1 "band" that must not count).
	add(uid, lastStart.Add(time.Hour), "part2", 60, &b6, &v2, words(4000))
	add(uid, lastStart.Add(30*time.Hour), "part3", 50, &b40, &v1, words(1000))
	// Not counted: last week after lastEnd, two weeks ago, and another learner.
	add(uid, lastEnd.Add(time.Hour), "shadowing", 10, nil, nil, words(9000))
	add(uid, lastStart.Add(-time.Hour), "shadowing", 10, nil, nil, words(9000))
	add(other, thisStart.Add(time.Hour), "shadowing", 10, nil, nil, words(9000))

	this, last, err := NewWeekCompareRepository(pool).WeekCompare(ctx, uid, lastStart, thisStart, lastEnd)
	if err != nil {
		t.Fatal(err)
	}
	if this.Attempts != 3 || this.SpeakingSeconds != 5 || !near(this.Accuracy, 80) || !near(this.Band, 7) || this.Banded != 1 {
		t.Errorf("this week = %+v, want 3 attempts, 5 s, accuracy 80, band 7 (1 banded)", this)
	}
	if last.Attempts != 2 || last.SpeakingSeconds != 5 || !near(last.Accuracy, 55) || !near(last.Band, 6) || last.Banded != 1 {
		t.Errorf("last week = %+v, want 2 attempts, 5 s, accuracy 55, band 6 (1 banded)", last)
	}

	// A new learner: all zero, no error.
	this, last, err = NewWeekCompareRepository(pool).WeekCompare(ctx, testUser(t, pool), lastStart, thisStart, lastEnd)
	if err != nil || this.Attempts != 0 || last.Attempts != 0 || this.Accuracy != 0 || last.Band != 0 {
		t.Errorf("new learner: %+v %+v %v, want zeros", this, last, err)
	}
}

func near(a, b float32) bool { return math.Abs(float64(a-b)) < 0.01 }

func itoa(n int) string { return strconv.Itoa(n) }
