package handler

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"reflect"
	"testing"
	"time"

	"github.com/google/uuid"

	"englishapp/backend/internal/domain"
	"englishapp/backend/internal/service"
)

// CODE-20: every typed response encodes to the same JSON as the map the handler built before
// (dto_legacy_test.go, copied from master 83eb7a9). Each case runs with a filled fixture and
// with an empty one (nil pointers, nil and empty slices), so null vs [] vs a missing key is
// checked too: the bodies are decoded to `any` and compared with reflect.DeepEqual, and the
// decoded values are encoded again (sorted keys) and compared byte for byte.

func sameJSON(t *testing.T, name string, old, typed any) {
	t.Helper()
	if d := jsonDiff(old, typed); d != "" {
		t.Errorf("%s: %s", name, d)
	}
}

// jsonDiff: "" when old and typed encode to the same JSON, else both bodies.
func jsonDiff(old, typed any) string {
	ob, err := json.Marshal(old)
	if err != nil {
		return "old: " + err.Error()
	}
	nb, err := json.Marshal(typed)
	if err != nil {
		return "typed: " + err.Error()
	}
	var ov, nv any
	if err := json.Unmarshal(ob, &ov); err != nil {
		return err.Error()
	}
	if err := json.Unmarshal(nb, &nv); err != nil {
		return err.Error()
	}
	oc, _ := json.Marshal(ov) // canonical: sorted keys
	nc, _ := json.Marshal(nv)
	if !reflect.DeepEqual(ov, nv) || !bytes.Equal(oc, nc) {
		return fmt.Sprintf("JSON differs\nold:   %s\ntyped: %s", oc, nc)
	}
	return ""
}

var (
	dtoTime  = time.Date(2026, 3, 4, 5, 6, 7, 890_000_000, time.UTC)
	dtoTime2 = time.Date(2026, 2, 23, 0, 0, 0, 0, time.FixedZone("ICT", 7*3600))
	dtoID    = uuid.MustParse("11111111-1111-1111-1111-111111111111")
	dtoID2   = uuid.MustParse("22222222-2222-2222-2222-222222222222")
)

func f32(v float32) *float32 { return &v }
func f64(v float64) *float64 { return &v }
func str(v string) *string   { return &v }
func intp(v int) *int        { return &v }

func TestDTOAuth(t *testing.T) {
	full := &domain.User{ID: dtoID, Email: "a@b.c", SelfBand: f32(5.5), TargetBand: f32(7), Lang: "en", DailyGoal: 12, SampleVoice: "en-US-AvaNeural", Role: "admin"}
	empty := &domain.User{}
	for name, u := range map[string]*domain.User{"full": full, "empty": empty} {
		sameJSON(t, "user/"+name, legacyUserJSON(u), toUserJSON(u))
		// SUB-001 P1: /auth/me gains "role" (a user without one is a learner); every
		// other key stays exactly as before.
		old := legacyMeJSON(u)
		old["role"] = map[string]string{"full": "admin", "empty": "learner"}[name]
		sameJSON(t, "me/"+name, old, toMeJSON(u))
	}
}

func TestDTOGames(t *testing.T) {
	card := &domain.GameCard{ID: dtoID, Word: "w", Band: 6.5, POS: "n", IPA: "/w/", Meaning: "m", ExampleEN: "e", ExampleTranslation: "t", Missed: true}
	decks := map[string]*service.GameDeck{
		"full":       {Deck: "band-6", Cards: []*domain.GameCard{card, {}}, Distractors: []*domain.GameCard{card}, Level: 3, LevelBand: 5.5},
		"nil lists":  {},
		"empty list": {Cards: []*domain.GameCard{}, Distractors: []*domain.GameCard{}},
	}
	for name, d := range decks {
		sameJSON(t, "deck/"+name, legacyGameDeckJSON(d), toGameDeckJSON(d))
		for _, placed := range []bool{true, false} {
			sameJSON(t, "level/"+name, legacyGameLevelJSON(d, placed), toGameLevelJSON(d, placed))
		}
	}
	sums := map[string]*service.GameSummary{
		"full":  {Bests: []domain.GameBest{{Game: "g", Best: 9, Plays: 2, LastPlayed: dtoTime}, {}}, Level: 4, LevelBand: 6, MyWords: 12},
		"empty": {},
	}
	for name, s := range sums {
		sameJSON(t, "summary/"+name, legacyGameSummaryJSON(s), toGameSummaryJSON(s))
	}
	// Save: the handler code (gameSaveJSON + LevelBand) for each branch.
	save := func(best, score, level int, band float32, bandErr error) gameSaveJSON {
		resp := gameSaveJSON{Best: best, NewBest: service.IsNewBest(best, score)}
		if level > 0 {
			if bandErr == nil {
				resp.LevelBand = &band
			}
		}
		return resp
	}
	for name, c := range map[string]struct {
		best, score, level int
		band               float32
		err                error
	}{
		"no level": {10, 10, 0, 0, nil}, "level": {10, 3, 2, 5.5, nil}, "level band 0": {0, 0, 1, 0, nil},
		"band error": {4, 4, 2, 6, errors.New("x")},
	} {
		sameJSON(t, "save/"+name, legacyGameSaveJSON(c.best, c.score, c.level, c.band, c.err), save(c.best, c.score, c.level, c.band, c.err))
	}
}

func TestDTOIelts(t *testing.T) {
	set := domain.QuestionSet{ID: dtoID, Kind: "cue_card", Topic: "t", Prompt: "p", Points: []string{"a"}, Questions: []string{"q"}, Source: "seed", CreatedAt: dtoTime}
	for name, n := range map[string]*service.NextQuestionSet{
		"full": {Set: &set, Seen: true, Unseen: 3}, "empty": {Set: &domain.QuestionSet{}},
	} {
		sameJSON(t, "next/"+name, legacyIeltsNextJSON(n), toIeltsNextJSON(n))
	}
	for name, sets := range map[string][]domain.QuestionSetProgress{
		"full":  {{QuestionSet: set, AttemptCount: 2, LastAttemptAt: &dtoTime, BestBand: f32(6.5)}, {}},
		"nil":   nil,
		"empty": {},
	} {
		sameJSON(t, "sets/"+name, legacyIeltsListJSON(sets), toIeltsListJSON(sets))
	}
}

func TestDTOListening(t *testing.T) {
	h := &ListeningHandler{audioPrefix: "/uploads"}
	owner := dtoID2
	lessons := map[string]*domain.Lesson{
		"full": {
			ID: dtoID, OwnerID: &owner, CreatedBy: &owner, Source: "mine", Kind: "dialogue", Title: "T", Topic: "x", Band: 6,
			Segments: []domain.Segment{{Speaker: "A", Text: "hi", Start: f64(0.5), End: f64(1)}},
			Speakers: []domain.Speaker{{Name: "A", Voice: "v"}}, Phrases: []string{"p"},
			AudioPath: "lessons/a.mp3", VideoURL: "https://www.youtube.com/watch?v=dQw4w9WgXcQ", DurationSec: 61.5,
			SourceURL: "https://voa", Credit: "c", Status: "ready", Error: "", CreatedAt: dtoTime, Lines: 7,
			Progress: &domain.LessonProgress{PositionSec: 3, ListenedAt: &dtoTime, DictationBest: f32(80), LinesDone: 2},
		},
		"remote audio, untimed": {
			ID: dtoID, Source: "voa", AudioURL: "https://voa/a.mp3",
			Segments: []domain.Segment{{Text: "x"}}, Progress: &domain.LessonProgress{},
		},
		"empty":       {},
		"empty lists": {Segments: []domain.Segment{}, Speakers: []domain.Speaker{}, Phrases: []string{}},
	}
	for name, l := range lessons {
		for _, uid := range []uuid.UUID{dtoID2, dtoID} {
			for _, full := range []bool{true, false} {
				sameJSON(t, "lesson/"+name, legacyLessonJSON(h, l, full, uid), h.toLessonJSON(l, full, uid))
			}
		}
	}
	all := []*domain.Lesson{lessons["full"], lessons["empty"]}
	for _, ls := range [][]*domain.Lesson{all, nil, {}} {
		for _, can := range []bool{true, false} {
			sameJSON(t, "lessons", legacyLessonListJSON(h, ls, dtoID2, can), h.toLessonListJSON(ls, dtoID2, can))
		}
	}

	card := &domain.NotebookCard{
		ID: dtoID, Word: "w", Kind: "phrase", POS: "n", IPA: "i", Meaning: "m", ExampleEN: "e", ExampleMine: true,
		ExampleScore: f32(8), Context: "c", LessonID: &owner, LessonTitle: "lt", Band: 6, Misses: 1, LastScore: 70,
		IntervalDays: 3, Reps: 2, DueAt: dtoTime, CreatedAt: dtoTime2,
	}
	for name, n := range map[string]*domain.NotebookCard{"full": card, "empty": {}} {
		sameJSON(t, "card/"+name, legacyNotebookCardJSON(n), toNotebookCardJSON(n))
		for _, looked := range []bool{true, false} {
			sameJSON(t, "save/"+name, legacySaveJSON(n, looked), notebookSaveJSON{Card: toNotebookCardJSON(n), LookedUp: looked})
		}
	}
	for _, cs := range [][]*domain.NotebookCard{{card, {}}, nil, {}} {
		sameJSON(t, "notebook", legacyNotebookJSON(cs), toNotebookJSON(cs))
	}
	sent := &domain.NotebookSentence{
		ID: dtoID, ReviewWordID: dtoID2, Text: "t", Score: 8, Accepted: true, PronScore: f32(91), CreatedAt: dtoTime,
		Verdict: domain.SentenceVerdict{UsesTarget: true, MeaningOK: true, Score: 8, Corrected: "c", Feedback: "f"},
	}
	for name, s := range map[string]*domain.NotebookSentence{"full": sent, "empty": {}} {
		sameJSON(t, "sentence/"+name, legacySentenceJSON(s), toSentenceJSON(s))
	}
	for _, ss := range [][]*domain.NotebookSentence{{sent, {}}, nil, {}} {
		sameJSON(t, "sentences", legacySentencesJSON(ss), toSentencesJSON(ss))
	}
	for name, r := range map[string]*service.SpeakResult{
		"full":        {Sentence: sent, Score: 88, Accuracy: 90, Fluency: 80, Words: []domain.WordScore{{Word: "a", AccuracyScore: 90, ErrorType: "none", OffsetMs: 10}}, Heard: "a"},
		"empty":       {Sentence: &domain.NotebookSentence{}},
		"empty words": {Sentence: sent, Words: []domain.WordScore{}},
	} {
		sameJSON(t, "speak/"+name, legacySpeakJSON(r), toSpeakJSON(r))
	}
}

func TestDTOPractice(t *testing.T) {
	for name, s := range map[string]*domain.PracticeSentence{
		"full":  {ID: dtoID, UserID: dtoID2, Text: "t", Phonetic: "p", Gloss: "g", GlossLang: "vi", CreatedAt: dtoTime},
		"empty": {},
	} {
		sameJSON(t, "practice/"+name, legacyPracticeSentenceJSON(s), toPracticeSentenceJSON(s))
	}
}

func TestDTOProgress(t *testing.T) {
	for name, w := range map[string]*domain.WeekCompare{
		"full":  {ThisStart: dtoTime2, LastStart: dtoTime2.AddDate(0, 0, -7), This: domain.WeekTotals{Attempts: 3, SpeakingSeconds: 40, Accuracy: 81.5, Band: 6, Banded: 1}},
		"empty": {},
	} {
		sameJSON(t, "week/"+name, legacyWeekJSON("Asia/Ho_Chi_Minh", w), toWeekJSON("Asia/Ho_Chi_Minh", w))
	}
	full := &domain.ProgressSummary{
		Streak: 3, ActiveDays: 10, Attempts: 40, AttemptsToday: 2, SpeakingSecondsToday: 75,
		Last30Days:   domain.PeriodStats{Attempts: 20, Accuracy: 80, Fluency: 70, Band: 6, Banded: 4},
		FirstDay:     dtoTime2,
		Days:         []domain.WeekStats{{Start: dtoTime2, Attempts: 1, Accuracy: 2, Fluency: 3, Band: 4}},
		Weeks:        []domain.WeekStats{{Start: dtoTime2, Attempts: 5}, {}},
		HardPhonemes: []domain.PhonemeStats{{Phoneme: "th", Score: 50, Samples: 9}},
		Criteria:     []domain.CriterionStats{{Criterion: "lexical_resource", Band: 6, Samples: 3}},
		ByTask:       []domain.TaskStats{{TaskType: "part1", Attempts: 2, AvgBand: 5.5, BestBand: 6}},
		Graders:      []domain.GraderStats{{Provider: "claude", Model: "m", Attempts: 2}, {}},
		WeakWords:    []domain.WordStats{{Word: "three", Score: 40, Times: 2}},
	}
	empty := &domain.ProgressSummary{}
	emptyLists := &domain.ProgressSummary{
		Days: []domain.WeekStats{}, Weeks: []domain.WeekStats{}, HardPhonemes: []domain.PhonemeStats{},
		Criteria: []domain.CriterionStats{}, ByTask: []domain.TaskStats{}, Graders: []domain.GraderStats{}, WeakWords: []domain.WordStats{},
	}
	for name, s := range map[string]*domain.ProgressSummary{"full": full, "empty": empty, "empty lists": emptyLists} {
		sameJSON(t, "summary/"+name, legacyProgressSummaryJSON(s, "UTC"), toProgressJSON(s, "UTC"))
	}
}

func TestDTOPronunciation(t *testing.T) {
	full := &domain.PronunciationAttempt{
		ID: dtoID, UserID: dtoID2, AudioURL: "/uploads/a.wav", ReferenceText: "r", RecognizedText: str("h"),
		TaskType: "part2", OverallScore: 80, FluencyScore: 70, CompletenessScore: f32(90), ProsodyScore: f32(60), PronScore: f32(75),
		WordScores:    []domain.WordScore{{Word: "a", AccuracyScore: 90, ErrorType: "none", Monotone: true}},
		PhonemeScores: []domain.PhonemeScore{{Phoneme: "ae", Score: 70}},
		AzureResult:   json.RawMessage(`{"x":1}`),
		Rubric:        json.RawMessage(`{"band": 6.5, "criteria": [1, 2]}`),
		RubricScore:   f32(6.5), CEFRLevel: str("B2"), TaskPrompt: str("Describe"), GraderProvider: str("claude"), GraderModel: str("m"),
		GradingStatus: "done", TranscriptSource: str("azure"), FeedbackLang: str("vi"),
		ImprovedAnswer: json.RawMessage(`{"text":"better"}`), CreatedAt: dtoTime,
		Fluency: &domain.FluencyStats{Words: 10, SpeakingSeconds: 5, WordsPerMinute: 120, FillerCount: intp(1)},
	}
	graderNoModel := *full
	graderNoModel.GraderModel = nil
	emptyRaw := *full
	emptyRaw.Rubric = json.RawMessage{}
	emptyRaw.ImprovedAnswer = json.RawMessage{}
	emptyRaw.WordScores = []domain.WordScore{}
	emptyRaw.PhonemeScores = []domain.PhonemeScore{}
	for name, a := range map[string]*domain.PronunciationAttempt{
		"full": full, "grader without model": &graderNoModel, "empty raw and lists": &emptyRaw, "empty": {},
	} {
		sameJSON(t, "attempt/"+name, legacyAttemptJSON(a), toAttemptJSON(a))
	}
	next := dtoTime
	sum := &domain.AttemptSummary{
		ID: dtoID, CreatedAt: dtoTime, TaskType: "part1", TaskPrompt: str("q"), ReferenceText: "r", RecognizedText: str("h"),
		Topic: str("t"), OverallScore: 80, FluencyScore: 70, ProsodyScore: f32(60), RubricScore: f32(6), CEFRLevel: str("B2"), GradingStatus: "done",
	}
	for name, hist := range map[string]*service.History{
		"full":         {Attempts: []*domain.AttemptSummary{sum, {}}, Counts: map[string]int{"part1": 1, "shadowing": 0}, Next: &next},
		"empty":        {},
		"empty counts": {Attempts: []*domain.AttemptSummary{}, Counts: map[string]int{}},
	} {
		sameJSON(t, "history/"+name, legacyHistoryJSON(hist), toHistoryJSON(hist))
	}
	for name, r := range map[string]*service.WordResult{
		"full":  {Score: 80, Phonemes: []domain.PhonemeScore{{Phoneme: "th", Score: 50}}, Heard: "three"},
		"nil":   {},
		"empty": {Phonemes: []domain.PhonemeScore{}},
	} {
		sameJSON(t, "word/"+name, legacyScoreWordJSON("three", r), toScoreWordJSON("three", r))
	}
}

func TestDTOReview(t *testing.T) {
	info := domain.VocabInfo{POS: "n", IPA: "i", ExampleEN: "e", Meaning: "m", ExampleTranslation: "t", Band: 6, ExampleMine: true, Context: "c"}
	vocab := &domain.ReviewWord{
		ID: dtoID, UserID: dtoID2, Word: "w", LastScore: 70, Ease: 2.5, IntervalDays: 3, Reps: 2, Lapses: 1, DueAt: dtoTime,
		LastReviewedAt: &dtoTime, CreatedAt: dtoTime, Kind: "vocab", Misses: 1, MinScore: 40, Vocab: &info,
	}
	pron := &domain.ReviewWord{ID: dtoID2, Word: "p", Kind: "pronunciation", DueAt: dtoTime2}
	for name, w := range map[string]*domain.ReviewWord{"vocab": vocab, "pronunciation": pron, "empty": {}} {
		sameJSON(t, "word/"+name, legacyReviewWordJSON(w), toReviewWordJSON(w))
	}
	for name, q := range map[string]*service.ReviewQueue{
		"full":  {Due: []*domain.ReviewWord{vocab, pron}, Upcoming: []*domain.ReviewWord{pron}, DueCount: 2, Total: 9},
		"nil":   {},
		"empty": {Due: []*domain.ReviewWord{}, Upcoming: []*domain.ReviewWord{}},
	} {
		sameJSON(t, "queue/"+name, legacyQueueJSON(q), toReviewQueueJSON(q))
	}
	for name, ws := range map[string][]*domain.VocabWord{
		"full": {{ID: dtoID, Word: "w", Band: 6, Info: info}, {}}, "nil": nil, "empty": {},
	} {
		sameJSON(t, "added/"+name, legacyAddVocabJSON(ws), toAddVocabJSON(ws))
	}
	for name, r := range map[string]*service.ReviewResult{
		"passed": {Word: vocab, Score: 90, Quality: 4, Heard: "w", Phonemes: []domain.PhonemeScore{{Phoneme: "w", Score: 90}}},
		"failed": {Word: pron, Score: 20, Quality: 1},
		"empty":  {Word: &domain.ReviewWord{}, Phonemes: []domain.PhonemeScore{}},
	} {
		sameJSON(t, "attempt/"+name, legacyReviewAttemptJSON(r), toReviewAttemptJSON(r))
	}
}

func TestDTOSettings(t *testing.T) {
	for _, n := range []int{0, 12} {
		sameJSON(t, "daily goal", legacyDailyGoalJSON(n), dailyGoalJSON{DailyGoal: n})
	}
	for _, v := range []string{"", "en-US-AvaNeural"} {
		sameJSON(t, "sample voice", legacySampleVoiceJSON(v), sampleVoiceJSON{SampleVoice: v})
	}
	for name, g := range map[string]*service.Goals{
		"full":  {MeasuredBand: 6, SelfBand: f32(5.5), Lang: "en", TargetBand: f32(7), CurrentBand: 6, BandFrom: 5.5, BandTo: 6.5, Remaining: 120},
		"empty": {},
	} {
		sameJSON(t, "goals/"+name, legacyGoalsJSON(g), toGoalsJSON(g))
	}
}

// The checker itself must see the differences that matter.
func TestJSONDiffCatchesNullVsEmpty(t *testing.T) {
	type withList struct {
		L []string `json:"l"`
	}
	type withOmit struct {
		L []string `json:"l,omitempty"`
	}
	for _, c := range []struct{ old, typed any }{
		{map[string]any{"l": []string{}}, withList{}},                                   // [] vs null
		{map[string]any{"l": nil}, withOmit{}},                                          // null vs missing
		{map[string]any{"l": []string{"a"}}, withList{[]string{"b"}}},                   // value
		{map[string]any{"n": float32(0.1)}, map[string]any{"n": float64(float32(0.1))}}, // a float32 field widened to float64
	} {
		if jsonDiff(c.old, c.typed) == "" {
			t.Errorf("not caught: %#v vs %#v", c.old, c.typed)
		}
	}
	if d := jsonDiff(map[string]any{"l": []string{}}, withList{L: []string{}}); d != "" {
		t.Errorf("same JSON reported as different: %s", d)
	}
}
