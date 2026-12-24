package rubric

import (
	"encoding/json"
	"testing"
)

type timedWord struct {
	w          string
	start, end float64 // seconds
}

// restResult builds one REST Azure result (a single segment for the whole answer).
func restResult(t *testing.T, display string, words []timedWord) []byte {
	t.Helper()
	type word struct {
		Word          string
		Offset        int64
		Duration      int64
		AccuracyScore float64
		ErrorType     string
	}
	var ws []word
	for _, w := range words {
		ws = append(ws, word{w.w, int64(w.start * ticksPerSec), int64((w.end - w.start) * ticksPerSec), 95, "None"})
	}
	b, err := json.Marshal(map[string]any{
		"DisplayText": display,
		"NBest":       []map[string]any{{"Display": display, "AccuracyScore": 90, "Words": ws}},
	})
	if err != nil {
		t.Fatal(err)
	}
	return b
}

var fluencyWords = []timedWord{
	{"i", 0, 0.2}, {"think", 0.25, 0.5},
	{"um", 1.2, 1.4},                      // 0.7 s after "think," : between clauses
	{"the", 1.5, 1.6}, {"the", 1.65, 1.8}, // repetition
	{"city", 2.5, 2.8}, // 0.7 s inside the sentence
	{"is", 2.85, 3.0}, {"very", 3.05, 3.3}, {"nice", 3.35, 3.7},
	{"it", 5.5, 5.6}, // 1.8 s after "nice." : long, between sentences
	{"has", 5.65, 5.8},
	{"parks", 6.6, 7.0}, // 0.8 s inside the sentence
}

const fluencyDisplay = "I think, um, the the city is very nice. It has parks."

func TestComputeFluency(t *testing.T) {
	segs, err := ParseAzureSegments([][]byte{restResult(t, fluencyDisplay, fluencyWords)}, 0.75)
	if err != nil {
		t.Fatal(err)
	}
	f := ComputeFluency(segs, fluencyDisplay, true)
	if f == nil {
		t.Fatal("nil fluency")
	}
	if f.Words != 11 || f.SpeakingSeconds != 7 || f.WordsPerMinute != 94.3 {
		t.Errorf("rate: %+v", f)
	}
	if f.FillerCount == nil || *f.FillerCount != 1 || f.Repetitions != 1 {
		t.Errorf("fillers / repetitions: %+v", f)
	}
	if f.LongPauses != 1 || f.MidSentencePauses != 2 {
		t.Errorf("pauses: long=%d mid=%d, want 1 and 2", f.LongPauses, f.MidSentencePauses)
	}
	// The LLM hints treat the single REST segment as one sentence: every pause is "mid".
	if h := ComputeSpeechHints(segs); h.MidSentencePauses != 4 {
		t.Errorf("speech hints mid = %d, want 4", h.MidSentencePauses)
	}

	// No transcript: the Display text gives the punctuation.
	if g := ComputeFluency(segs, "", true); g.MidSentencePauses != 2 {
		t.Errorf("display fallback mid = %d", g.MidSentencePauses)
	}
	// Whisper transcript: fillers are not counted.
	if g := ComputeFluency(segs, fluencyDisplay, false); g.FillerCount != nil {
		t.Errorf("filler count should be nil, got %d", *g.FillerCount)
	}
	if ComputeFluency(nil, "", true) != nil {
		t.Error("no words should give nil")
	}
}
