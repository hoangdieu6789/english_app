package service

// The review and vocab card loops run in one transaction: a failure injected half-way
// through must leave nothing saved (real Postgres; see internal/testdb).

import (
	"context"
	"errors"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"

	"englishapp/backend/internal/domain"
	"englishapp/backend/internal/repository"
	"englishapp/backend/internal/testdb"
)

var errInjected = errors.New("injected failure")

func dbUser(t *testing.T) (*pgxpool.Pool, uuid.UUID) {
	t.Helper()
	pool := testdb.Pool(t)
	ctx := context.Background()
	var uid uuid.UUID
	if err := pool.QueryRow(ctx, `INSERT INTO users (email, password_hash) VALUES ($1, 'x') RETURNING id`,
		uuid.NewString()+"@test.local").Scan(&uid); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		bg := context.Background()
		_, _ = pool.Exec(bg, `DELETE FROM review_words WHERE user_id = $1`, uid)
		_, _ = pool.Exec(bg, `DELETE FROM users WHERE id = $1`, uid)
	})
	return pool, uid
}

func reviewRows(t *testing.T, pool *pgxpool.Pool, uid uuid.UUID, kind string) int {
	t.Helper()
	var n int
	if err := pool.QueryRow(context.Background(),
		`SELECT count(*) FROM review_words WHERE user_id = $1 AND kind = $2`, uid, kind).Scan(&n); err != nil {
		t.Fatal(err)
	}
	return n
}

// failingReviews lets ok Upserts through, then fails.
type failingReviews struct {
	repository.ReviewRepository
	ok int
}

func (f *failingReviews) Upsert(ctx context.Context, userID uuid.UUID, word string, score float32) error {
	if f.ok == 0 {
		return errInjected
	}
	f.ok--
	return f.ReviewRepository.Upsert(ctx, userID, word, score)
}

// failingReviewTx runs the real transaction with failingReviews on its connection.
type failingReviewTx struct {
	tx repository.ReviewTxRunner
	ok int
}

func (f failingReviewTx) InTx(ctx context.Context, fn func(repository.ReviewRepository) error) error {
	return f.tx.InTx(ctx, func(r repository.ReviewRepository) error {
		return fn(&failingReviews{ReviewRepository: r, ok: f.ok})
	})
}

func TestDBReviewAddFromAttemptAllOrNothing(t *testing.T) {
	pool, uid := dbUser(t)
	ctx := context.Background()
	scores := []domain.WordScore{
		{Word: "photographer", ErrorType: "mispronunciation", AccuracyScore: 40},
		{Word: "comfortable", ErrorType: "none", AccuracyScore: 50},
		{Word: "vegetable", ErrorType: "mispronunciation", AccuracyScore: 30},
	}
	if n := len(WeakWords(scores)); n != 3 {
		t.Fatalf("test data: %d weak words, want 3", n)
	}
	repo := repository.NewReviewRepository(pool)

	// The third word fails: the first two are rolled back.
	svc := NewReviewService(repo, nil)
	svc.UseTransactions(failingReviewTx{tx: repository.NewReviewTxRunner(pool), ok: 2})
	svc.AddFromAttempt(ctx, uid, scores)
	if n := reviewRows(t, pool, uid, domain.ReviewPronunciation); n != 0 {
		t.Fatalf("after a failure on the 3rd word: %d rows saved, want 0 (rollback)", n)
	}

	// Without the transaction (the old code) the same failure leaves 2 of 3 words: the test
	// above would catch a missing transaction.
	old := NewReviewService(&failingReviews{ReviewRepository: repo, ok: 2}, nil)
	old.AddFromAttempt(ctx, uid, scores)
	if n := reviewRows(t, pool, uid, domain.ReviewPronunciation); n != 2 {
		t.Fatalf("without a transaction: %d rows, want 2", n)
	}
	if _, err := pool.Exec(ctx, `DELETE FROM review_words WHERE user_id = $1`, uid); err != nil {
		t.Fatal(err)
	}

	// No failure: all three are committed.
	svc.UseTransactions(repository.NewReviewTxRunner(pool))
	svc.AddFromAttempt(ctx, uid, scores)
	if n := reviewRows(t, pool, uid, domain.ReviewPronunciation); n != 3 {
		t.Fatalf("committed: %d rows, want 3", n)
	}
}

// failingVocab lets ok AddCards through, then fails.
type failingVocab struct {
	repository.VocabRepository
	ok int
}

func (f *failingVocab) AddCard(ctx context.Context, userID uuid.UUID, w *domain.VocabWord) error {
	if f.ok == 0 {
		return errInjected
	}
	f.ok--
	return f.VocabRepository.AddCard(ctx, userID, w)
}

type failingVocabTx struct {
	tx repository.VocabTxRunner
	ok int
}

func (f failingVocabTx) InTx(ctx context.Context, fn func(repository.VocabRepository) error) error {
	return f.tx.InTx(ctx, func(r repository.VocabRepository) error {
		return fn(&failingVocab{VocabRepository: r, ok: f.ok})
	})
}

func TestDBVocabAddNewWordsAllOrNothing(t *testing.T) {
	pool, uid := dbUser(t)
	ctx := context.Background()
	repo := repository.NewVocabRepository(pool)
	svc := NewVocabService(repo, repository.NewUserRepository(pool), &fakeEnricher{})
	t.Cleanup(svc.Wait) // runs before the pool closes: the background prefetch uses it
	if err := svc.Seed(ctx); err != nil {
		t.Fatal(err)
	}

	// The third card fails: no card is saved, and the error is the one the handler turns
	// into the same 500 as before ("add card: ...", not ErrNoWordsLeft/ErrVocabUnenriched).
	svc.UseTransactions(failingVocabTx{tx: repository.NewVocabTxRunner(pool), ok: 2})
	words, err := svc.AddNewWords(ctx, uid, "vi", 5)
	if !errors.Is(err, errInjected) || !strings.HasPrefix(err.Error(), "add card: ") || words != nil {
		t.Fatalf("AddNewWords = %v, %v; want nil, add card: injected failure", words, err)
	}
	if errors.Is(err, ErrNoWordsLeft) || errors.Is(err, ErrVocabUnenriched) {
		t.Fatalf("err %v maps to another status", err)
	}
	if n := reviewRows(t, pool, uid, domain.ReviewVocab); n != 0 {
		t.Fatalf("after a failure on the 3rd card: %d cards saved, want 0 (rollback)", n)
	}

	// Without the transaction (the old code) the same failure leaves 2 cards.
	old := NewVocabService(&failingVocab{VocabRepository: repo, ok: 2}, repository.NewUserRepository(pool), &fakeEnricher{})
	t.Cleanup(old.Wait)
	if _, err := old.AddNewWords(ctx, uid, "vi", 5); !errors.Is(err, errInjected) {
		t.Fatalf("old: %v", err)
	}
	if n := reviewRows(t, pool, uid, domain.ReviewVocab); n != 2 {
		t.Fatalf("without a transaction: %d cards, want 2", n)
	}
	if _, err := pool.Exec(ctx, `DELETE FROM review_words WHERE user_id = $1`, uid); err != nil {
		t.Fatal(err)
	}

	// No failure: all five are committed and returned in pick order.
	svc.UseTransactions(repository.NewVocabTxRunner(pool))
	words, err = svc.AddNewWords(ctx, uid, "vi", 5)
	if err != nil || len(words) != 5 {
		t.Fatalf("AddNewWords = %d words, %v; want 5", len(words), err)
	}
	if n := reviewRows(t, pool, uid, domain.ReviewVocab); n != 5 {
		t.Fatalf("committed: %d cards, want 5", n)
	}
}
