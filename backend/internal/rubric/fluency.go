package rubric

import "strings"

// ---------- Fluency numbers shown to the learner ----------

// Fluency is the learner-facing subset of SpeechHints. It is computed when an attempt is
// read, from the stored Azure result, so old attempts get it too.
type Fluency struct {
	Words           int     `json:"words"` // spoken words, fillers not counted
	SpeakingSeconds float64 `json:"speakingSeconds"`
	WordsPerMinute  float64 `json:"wordsPerMinute"`
	// FillerCount is nil when fillers cannot be counted: the transcript came from whisper,
	// which drops "um" / "uh", and Azure was then aligned to that transcript only.
	FillerCount *int `json:"fillerCount"`
	Repetitions int  `json:"repetitions"` // immediate word repeats ("I I")
	// LongPauses: silences over LongPauseSeconds between two words.
	LongPauses int `json:"longPauses"`
	// MidSentencePauses: silences over PauseSeconds where the text has no punctuation
	// (, ; : . ! ?) before the next word, i.e. inside a sentence or clause.
	MidSentencePauses int `json:"midSentencePauses"`
}

// Pause thresholds, the same as ComputeSpeechHints.
const (
	PauseSeconds     = 0.5
	LongPauseSeconds = 1.5
)

// ComputeFluency computes the fluency numbers from the parsed Azure segments.
//
// text is the transcript with punctuation (the attempt's recognised text); it decides which
// pauses are inside a sentence. A REST Azure result is one segment for the whole answer, so
// segment boundaries alone cannot tell a pause between sentences from one inside a sentence.
// When text is empty the segment Display text is used.
//
// fillersReliable is false when the words came from a transcript that drops fillers.
// Returns nil when there are no words.
func ComputeFluency(segs []Segment, text string, fillersReliable bool) *Fluency {
	h := ComputeSpeechHints(segs)
	var words []Word
	var segOf []int
	for _, s := range segs {
		for _, w := range s.Words {
			words = append(words, w)
			segOf = append(segOf, s.ID)
		}
	}
	if len(words) == 0 {
		return nil
	}
	f := &Fluency{
		Words:           h.Words,
		SpeakingSeconds: h.SpeakingSeconds,
		WordsPerMinute:  h.WordsPerMinute,
		Repetitions:     h.Repetitions,
		LongPauses:      h.LongPauses,
	}
	if fillersReliable {
		n := h.FillerCount
		f.FillerCount = &n
	}

	punct := punctuationInText(text, segs, words)
	for i := 1; i < len(words); i++ {
		gap := words[i].Start - words[i-1].End
		if gap > PauseSeconds && segOf[i] == segOf[i-1] && !punct[i] {
			f.MidSentencePauses++
		}
	}
	return f
}

// punctuationInText reports, per word, whether text has punctuation right before it.
func punctuationInText(text string, segs []Segment, words []Word) []bool {
	if strings.TrimSpace(text) == "" {
		var parts []string
		for _, s := range segs {
			parts = append(parts, s.Display)
		}
		text = strings.Join(parts, " ")
	}
	aw := make([]AzureWord, len(words))
	for i, w := range words {
		aw[i] = AzureWord{Word: w.Text}
	}
	return punctuationBefore(text, aw)
}
