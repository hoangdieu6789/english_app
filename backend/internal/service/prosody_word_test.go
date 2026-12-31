package service

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"

	"github.com/google/uuid"
)

// Single-word scoring asks Azure without prosody (optimize H2); sentences, shadowing and
// free speech keep it.
func TestAzureScorerSingleWordHasNoProsody(t *testing.T) {
	sample := restSample(t)
	var mu sync.Mutex
	var cfgs []map[string]any
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		raw, _ := base64.StdEncoding.DecodeString(r.Header.Get("Pronunciation-Assessment"))
		var cfg map[string]any
		_ = json.Unmarshal(raw, &cfg)
		mu.Lock()
		cfgs = append(cfgs, cfg)
		mu.Unlock()
		w.Write(sample)
	}))
	defer srv.Close()
	az := NewAzurePronunciationScorer("k", "eastus", 1)
	az.endpoint = srv.URL
	ctx := context.Background()

	pron := NewPronunciationService(az, nil, fakeStorage{}, &fakeRepo{})
	if _, err := pron.ScoreWord(ctx, toneWAV(0, 1), "good"); err != nil {
		t.Fatal(err)
	}
	review := &ReviewService{scorer: az, repo: oneWordReviewRepo{}}
	if _, err := review.Review(ctx, uuid.Nil, uuid.Nil, toneWAV(0, 1), "en"); err != nil {
		t.Fatal(err)
	}
	if _, err := az.Score(ctx, toneWAV(0, 1), "Good morning."); err != nil {
		t.Fatal(err)
	}
	if _, err := az.ScoreTranscribed(ctx, toneWAV(0, 1), "Good morning"); err != nil {
		t.Fatal(err)
	}
	if len(cfgs) != 4 {
		t.Fatalf("calls = %d", len(cfgs))
	}
	for i, c := range cfgs[:2] {
		if _, has := c["EnableProsodyAssessment"]; has || c["EnableMiscue"] != true || c["Granularity"] != "Phoneme" || c["ReferenceText"] != "good" {
			t.Errorf("single word %d: config = %v", i, c)
		}
	}
	for i, c := range cfgs[2:] {
		if c["EnableProsodyAssessment"] != "True" {
			t.Errorf("sentence/free speech %d: prosody missing: %v", i, c)
		}
	}
}

// A scorer without ScoreWord (fakes, other providers) is still used through Score.
func TestScoreSingleWordFallsBackToScore(t *testing.T) {
	calls := 0
	res, err := scoreSingleWord(context.Background(), countScorer{calls: &calls}, nil, "good")
	if err != nil || calls != 1 || res == nil {
		t.Fatalf("res=%v err=%v calls=%d", res, err, calls)
	}
	var _ WordScorer = (*AzurePronunciationScorer)(nil)
}
