package repository

import (
	"context"
	"testing"

	"github.com/google/uuid"
)

func TestAudioAccessQueries(t *testing.T) {
	pool := testPool(t)
	ctx := context.Background()
	alice, bob := testUser(t, pool), testUser(t, pool)
	file := uuid.NewString() + ".wav"
	var attemptID uuid.UUID
	if err := pool.QueryRow(ctx, `INSERT INTO pronunciation_attempts
		(user_id, audio_url, reference_text, overall_score, fluency_score, word_scores, phoneme_scores)
		VALUES ($1, $2, '', 0, 0, '[]', '[]') RETURNING id`, alice, "/uploads/"+file).Scan(&attemptID); err != nil {
		t.Fatal(err)
	}
	shared, own := "lessons/"+uuid.NewString()+".mp3", "lessons/"+uuid.NewString()+".mp3"
	var lessonIDs []uuid.UUID
	for _, l := range []struct {
		path  string
		owner *uuid.UUID
	}{{shared, nil}, {own, &bob}} {
		var id uuid.UUID
		if err := pool.QueryRow(ctx, `INSERT INTO lessons (owner_id, source, kind, title, audio_path)
			VALUES ($1, 'mine', 'other', 't', $2) RETURNING id`, l.owner, l.path).Scan(&id); err != nil {
			t.Fatal(err)
		}
		lessonIDs = append(lessonIDs, id)
	}
	t.Cleanup(func() {
		bg := context.Background()
		_, _ = pool.Exec(bg, `DELETE FROM pronunciation_attempts WHERE id = $1`, attemptID)
		for _, id := range lessonIDs {
			_, _ = pool.Exec(bg, `DELETE FROM lessons WHERE id = $1`, id)
		}
	})

	repo := NewAudioAccessRepository(pool)
	check := func(name string, got bool, err error, want bool) {
		t.Helper()
		if err != nil || got != want {
			t.Errorf("%s = %v, %v; want %v", name, got, err, want)
		}
	}
	ok, err := repo.AttemptAudioOwned(ctx, alice, file)
	check("owner's recording", ok, err, true)
	ok, err = repo.AttemptAudioOwned(ctx, bob, file)
	check("someone else's recording", ok, err, false)
	ok, err = repo.AttemptAudioOwned(ctx, alice, uuid.NewString()+".wav")
	check("unknown recording", ok, err, false)
	ok, err = repo.LessonAudioVisible(ctx, alice, shared)
	check("shared lesson", ok, err, true)
	ok, err = repo.LessonAudioVisible(ctx, bob, own)
	check("own lesson", ok, err, true)
	ok, err = repo.LessonAudioVisible(ctx, alice, own)
	check("someone else's lesson", ok, err, false)
}
