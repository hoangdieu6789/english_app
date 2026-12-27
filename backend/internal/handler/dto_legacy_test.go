package handler

import (
	"encoding/json"
	"time"

	"github.com/google/uuid"

	"englishapp/backend/internal/domain"
	"englishapp/backend/internal/i18n"
	"englishapp/backend/internal/service"
)

// The response bodies as master (83eb7a9) built them, before the typed DTOs (CODE-20): every
// map below is copied from the handler code of that commit (same keys, same values), wrapped
// in a function of the handler's inputs. dto_test.go checks that each typed response encodes
// to the same JSON. Delete this file once the DTOs are trusted.

// auth_handler.go Register / Login.
func legacyUserJSON(user *domain.User) map[string]any {
	return map[string]any{
		"id":    user.ID,
		"email": user.Email,
	}
}

// auth_handler.go Me.
func legacyMeJSON(user *domain.User) map[string]any {
	return map[string]any{
		"id":          user.ID,
		"email":       user.Email,
		"selfBand":    user.SelfBand,
		"targetBand":  user.TargetBand,
		"lang":        i18n.Normalize(user.Lang),
		"dailyGoal":   service.DailyGoalOrDefault(user.DailyGoal),
		"sampleVoice": service.SampleVoiceOrDefault(user.SampleVoice),
	}
}

// game_handler.go.
func legacyGameCardJSON(c *domain.GameCard) map[string]any {
	return map[string]any{
		"id": c.ID, "word": c.Word, "band": c.Band, "pos": c.POS, "ipa": c.IPA, "meaning": c.Meaning,
		"exampleEn": c.ExampleEN, "exampleTranslation": c.ExampleTranslation, "missed": c.Missed,
	}
}

func legacyGameCardsJSON(cs []*domain.GameCard) []map[string]any {
	out := make([]map[string]any, 0, len(cs))
	for _, c := range cs {
		out = append(out, legacyGameCardJSON(c))
	}
	return out
}

func legacyGameDeckJSON(d *service.GameDeck) map[string]any {
	return map[string]any{
		"deck": d.Deck, "cards": legacyGameCardsJSON(d.Cards), "distractors": legacyGameCardsJSON(d.Distractors),
		"level": d.Level, "levelBand": d.LevelBand,
	}
}

func legacyGameSummaryJSON(sum *service.GameSummary) map[string]any {
	bests := make([]map[string]any, 0, len(sum.Bests))
	for _, b := range sum.Bests {
		bests = append(bests, map[string]any{"game": b.Game, "best": b.Best, "plays": b.Plays, "lastPlayed": b.LastPlayed})
	}
	return map[string]any{
		"bests": bests, "level": sum.Level, "levelBand": sum.LevelBand, "levels": service.GameLevels, "myWords": sum.MyWords,
	}
}

func legacyGameLevelJSON(d *service.GameDeck, placed bool) map[string]any {
	out := legacyGameDeckJSON(d)
	out["placed"] = placed
	out["levels"] = service.GameLevels
	return out
}

// Save: levelBand is set when the request had a level and LevelBandOf did not fail.
func legacyGameSaveJSON(best, score, level int, band float32, bandErr error) map[string]any {
	resp := map[string]any{"best": best, "newBest": service.IsNewBest(best, score)}
	if level > 0 {
		if bandErr == nil {
			resp["levelBand"] = band
		}
	}
	return resp
}

// ielts_handler.go.
func legacyIeltsNextJSON(next *service.NextQuestionSet) map[string]any {
	return map[string]any{
		"set":         toQuestionSetJSON(*next.Set),
		"seen":        next.Seen,
		"unseenCount": next.Unseen,
	}
}

func legacyIeltsListJSON(sets []domain.QuestionSetProgress) map[string]any {
	type item struct {
		questionSetJSON
		AttemptCount  int        `json:"attemptCount"`
		LastAttemptAt *time.Time `json:"lastAttemptAt"`
		BestBand      *float32   `json:"bestBand"`
	}
	out := make([]item, 0, len(sets))
	for _, s := range sets {
		out = append(out, item{toQuestionSetJSON(s.QuestionSet), s.AttemptCount, s.LastAttemptAt, s.BestBand})
	}
	return map[string]any{"sets": out}
}

// listening_handler.go.
func legacyProgressJSON(p *domain.LessonProgress) any {
	if p == nil {
		return nil
	}
	return map[string]any{"positionSec": p.PositionSec, "listenedAt": p.ListenedAt, "dictationBest": p.DictationBest, "linesDone": p.LinesDone}
}

func legacyLessonJSON(h *ListeningHandler, l *domain.Lesson, full bool, uid uuid.UUID) map[string]any {
	out := map[string]any{
		"id": l.ID, "source": l.Source, "kind": l.Kind, "title": l.Title, "topic": l.Topic, "band": l.Band,
		"durationSec": l.DurationSec, "status": l.Status, "error": l.Error, "credit": l.Credit,
		"lines": l.Lines, "createdAt": l.CreatedAt, "progress": legacyProgressJSON(l.Progress),
		"mine":      service.CanDeleteLesson(l, uid),
		"canDelete": service.CanDeleteLesson(l, uid),
	}
	if full {
		segs := l.Segments
		if segs == nil {
			segs = []domain.Segment{}
		}
		phrases := l.Phrases
		if phrases == nil {
			phrases = []string{}
		}
		out["segments"] = segs
		out["speakers"] = l.Speakers
		out["phrases"] = phrases
		out["audioUrl"] = h.audioURL(l.AudioPath)
		if l.AudioPath == "" {
			out["audioUrl"] = l.AudioURL
		}
		out["videoId"] = service.YouTubeID(l.VideoURL)
		out["sourceUrl"] = l.SourceURL
		out["timed"] = len(l.Segments) > 0 && l.Segments[0].Start != nil
	}
	return out
}

func legacyLessonListJSON(h *ListeningHandler, ls []*domain.Lesson, uid uuid.UUID, canGenerate bool) map[string]any {
	out := make([]map[string]any, 0, len(ls))
	for _, l := range ls {
		out = append(out, legacyLessonJSON(h, l, false, uid))
	}
	return map[string]any{"lessons": out, "canGenerate": canGenerate}
}

func legacyNotebookCardJSON(n *domain.NotebookCard) map[string]any {
	return map[string]any{
		"id": n.ID, "word": n.Word, "kind": n.Kind, "pos": n.POS, "ipa": n.IPA, "meaning": n.Meaning,
		"exampleEn": n.ExampleEN, "exampleMine": n.ExampleMine, "exampleScore": n.ExampleScore,
		"context": n.Context, "lessonId": n.LessonID, "lessonTitle": n.LessonTitle, "band": n.Band,
		"misses": n.Misses, "lastScore": n.LastScore, "intervalDays": n.IntervalDays, "reps": n.Reps,
		"dueAt": n.DueAt, "createdAt": n.CreatedAt,
	}
}

func legacySentenceJSON(s *domain.NotebookSentence) map[string]any {
	return map[string]any{
		"id": s.ID, "cardId": s.ReviewWordID, "text": s.Text, "score": s.Score, "verdict": s.Verdict,
		"accepted": s.Accepted, "pronScore": s.PronScore, "createdAt": s.CreatedAt,
	}
}

func legacyNotebookJSON(cards []*domain.NotebookCard) map[string]any {
	out := make([]map[string]any, 0, len(cards))
	for _, n := range cards {
		out = append(out, legacyNotebookCardJSON(n))
	}
	return map[string]any{"cards": out, "passScore": service.SentencePassScore}
}

func legacySaveJSON(card *domain.NotebookCard, lookedUp bool) map[string]any {
	return map[string]any{"card": legacyNotebookCardJSON(card), "lookedUp": lookedUp}
}

func legacySentencesJSON(ss []*domain.NotebookSentence) map[string]any {
	out := make([]map[string]any, 0, len(ss))
	for _, s := range ss {
		out = append(out, legacySentenceJSON(s))
	}
	return map[string]any{"sentences": out}
}

func legacySpeakJSON(res *service.SpeakResult) map[string]any {
	return map[string]any{
		"sentence": legacySentenceJSON(res.Sentence), "score": res.Score, "accuracy": res.Accuracy,
		"fluency": res.Fluency, "words": res.Words, "heard": res.Heard,
	}
}

// practice_handler.go.
func legacyPracticeSentenceJSON(sentence *domain.PracticeSentence) map[string]any {
	return map[string]any{
		"id":       sentence.ID,
		"text":     sentence.Text,
		"phonetic": sentence.Phonetic,
		"gloss":    sentence.Gloss,
	}
}

// progress_handler.go.
func legacyWeekJSON(tz string, w *domain.WeekCompare) map[string]any {
	totals := func(t domain.WeekTotals) map[string]any {
		return map[string]any{
			"attempts": t.Attempts, "speakingSeconds": t.SpeakingSeconds,
			"accuracy": t.Accuracy, "band": t.Band, "banded": t.Banded,
		}
	}
	return map[string]any{
		"tz":        tz,
		"thisStart": w.ThisStart.Format("2006-01-02"),
		"lastStart": w.LastStart.Format("2006-01-02"),
		"this":      totals(w.This),
		"last":      totals(w.Last),
	}
}

func legacyProgressSummaryJSON(s *domain.ProgressSummary, tz string) map[string]any {
	series := func(xs []domain.WeekStats) []map[string]any {
		out := make([]map[string]any, 0, len(xs))
		for _, w := range xs {
			out = append(out, map[string]any{
				"start": w.Start.Format("2006-01-02"), "attempts": w.Attempts,
				"accuracy": w.Accuracy, "fluency": w.Fluency, "band": w.Band,
			})
		}
		return out
	}
	weeks := series(s.Weeks)
	firstDay := ""
	if !s.FirstDay.IsZero() {
		firstDay = s.FirstDay.Format("2006-01-02")
	}
	phonemes := make([]map[string]any, 0, len(s.HardPhonemes))
	for _, p := range s.HardPhonemes {
		phonemes = append(phonemes, map[string]any{"phoneme": p.Phoneme, "score": p.Score, "samples": p.Samples})
	}
	criteria := make([]map[string]any, 0, len(s.Criteria))
	for _, c := range s.Criteria {
		criteria = append(criteria, map[string]any{"criterion": c.Criterion, "band": c.Band, "samples": c.Samples})
	}
	tasks := make([]map[string]any, 0, len(s.ByTask))
	for _, t := range s.ByTask {
		tasks = append(tasks, map[string]any{"taskType": t.TaskType, "attempts": t.Attempts, "avgBand": t.AvgBand, "bestBand": t.BestBand})
	}
	graders := make([]map[string]any, 0, len(s.Graders))
	for _, g := range s.Graders {
		graders = append(graders, map[string]any{"provider": g.Provider, "model": g.Model, "attempts": g.Attempts})
	}
	words := make([]map[string]any, 0, len(s.WeakWords))
	for _, w := range s.WeakWords {
		words = append(words, map[string]any{"word": w.Word, "score": w.Score, "times": w.Times})
	}
	return map[string]any{
		"speakingSecondsToday": s.SpeakingSecondsToday,
		"weakWords":            words,
		"tz":                   tz,
		"streak":               s.Streak,
		"activeDays":           s.ActiveDays,
		"attempts":             s.Attempts,
		"attemptsToday":        s.AttemptsToday,
		"last30Days": map[string]any{
			"attempts": s.Last30Days.Attempts, "accuracy": s.Last30Days.Accuracy, "fluency": s.Last30Days.Fluency,
			"band": s.Last30Days.Band, "banded": s.Last30Days.Banded,
		},
		"weeks":        weeks,
		"days":         series(s.Days),
		"firstDay":     firstDay,
		"hardPhonemes": phonemes,
		"criteria":     criteria,
		"byTask":       tasks,
		"graders":      graders,
	}
}

// pronunciation_handler.go.
func legacyImprovedJSON(raw json.RawMessage) any {
	if len(raw) == 0 {
		return nil
	}
	return raw
}

func legacyAttemptJSON(attempt *domain.PronunciationAttempt) map[string]any {
	var grader any // null when no LLM scored the attempt (shadowing, LLM failure, still pending)
	if attempt.GraderProvider != nil {
		grader = map[string]string{"provider": *attempt.GraderProvider, "model": deref(attempt.GraderModel)}
	}
	var rubricResult any // null when grading failed
	if len(attempt.Rubric) > 0 {
		rubricResult = json.RawMessage(attempt.Rubric)
	}
	return map[string]any{
		"id":                attempt.ID,
		"audioUrl":          attempt.AudioURL,
		"referenceText":     attempt.ReferenceText,
		"recognizedText":    attempt.RecognizedText,
		"taskType":          attempt.TaskType,
		"taskPrompt":        attempt.TaskPrompt,
		"feedbackLang":      attempt.FeedbackLang,
		"overallScore":      attempt.OverallScore,
		"fluencyScore":      attempt.FluencyScore,
		"completenessScore": attempt.CompletenessScore,
		"prosodyScore":      attempt.ProsodyScore,
		"pronScore":         attempt.PronScore,
		"wordScores":        attempt.WordScores,
		"phonemeScores":     attempt.PhonemeScores,
		"rubric":            rubricResult,
		"grader":            grader,
		"gradingStatus":     attempt.GradingStatus,
		"transcriptSource":  attempt.TranscriptSource,
		"improvedAnswer":    legacyImprovedJSON(attempt.ImprovedAnswer),
		"fluency":           attempt.Fluency,
		"createdAt":         attempt.CreatedAt,
	}
}

func legacyHistoryJSON(hist *service.History) map[string]any {
	items := make([]map[string]any, 0, len(hist.Attempts))
	for _, a := range hist.Attempts {
		items = append(items, map[string]any{
			"id":             a.ID,
			"createdAt":      a.CreatedAt,
			"taskType":       a.TaskType,
			"taskPrompt":     a.TaskPrompt,
			"referenceText":  a.ReferenceText,
			"recognizedText": a.RecognizedText,
			"topic":          a.Topic,
			"overallScore":   a.OverallScore,
			"fluencyScore":   a.FluencyScore,
			"prosodyScore":   a.ProsodyScore,
			"band":           a.RubricScore,
			"cefr":           a.CEFRLevel,
			"gradingStatus":  a.GradingStatus,
		})
	}
	var next any
	if hist.Next != nil {
		next = hist.Next.Format(time.RFC3339Nano)
	}
	return map[string]any{"attempts": items, "counts": hist.Counts, "next": next}
}

func legacyScoreWordJSON(word string, res *service.WordResult) map[string]any {
	return map[string]any{"word": word, "score": res.Score, "heard": res.Heard, "phonemes": res.Phonemes}
}

// review_handler.go.
func legacyReviewWordJSON(w *domain.ReviewWord) map[string]any {
	out := map[string]any{
		"id":           w.ID,
		"kind":         w.Kind,
		"word":         w.Word,
		"lastScore":    w.LastScore,
		"misses":       w.Misses,
		"intervalDays": w.IntervalDays,
		"reps":         w.Reps,
		"lapses":       w.Lapses,
		"dueAt":        w.DueAt,
		"vocab":        nil,
	}
	if w.Vocab != nil {
		out["vocab"] = legacyVocabInfoJSON(*w.Vocab)
	}
	return out
}

func legacyVocabInfoJSON(v domain.VocabInfo) map[string]any {
	return map[string]any{
		"pos": v.POS, "ipa": v.IPA, "meaning": v.Meaning,
		"exampleEn": v.ExampleEN, "exampleTranslation": v.ExampleTranslation, "band": v.Band,
	}
}

func legacyAddVocabJSON(words []*domain.VocabWord) map[string]any {
	out := make([]map[string]any, 0, len(words))
	for _, w := range words {
		out = append(out, map[string]any{"word": w.Word, "band": w.Band, "vocab": legacyVocabInfoJSON(w.Info)})
	}
	return map[string]any{"added": out}
}

func legacyReviewWordsJSON(ws []*domain.ReviewWord) []map[string]any {
	out := make([]map[string]any, 0, len(ws))
	for _, w := range ws {
		out = append(out, legacyReviewWordJSON(w))
	}
	return out
}

func legacyQueueJSON(q *service.ReviewQueue) map[string]any {
	return map[string]any{
		"due":      legacyReviewWordsJSON(q.Due),
		"upcoming": legacyReviewWordsJSON(q.Upcoming),
		"dueCount": q.DueCount,
		"total":    q.Total,
	}
}

func legacyReviewAttemptJSON(res *service.ReviewResult) map[string]any {
	phonemes := make([]map[string]any, 0, len(res.Phonemes))
	for _, p := range res.Phonemes {
		phonemes = append(phonemes, map[string]any{"phoneme": p.Phoneme, "score": p.Score})
	}
	return map[string]any{
		"word":     legacyReviewWordJSON(res.Word),
		"score":    res.Score,
		"quality":  res.Quality,
		"passed":   res.Passed(),
		"heard":    res.Heard,
		"phonemes": phonemes,
	}
}

// settings_handler.go.
func legacyDailyGoalJSON(n int) map[string]any      { return map[string]any{"dailyGoal": n} }
func legacySampleVoiceJSON(v string) map[string]any { return map[string]any{"sampleVoice": v} }

func legacyGoalsJSON(g *service.Goals) map[string]any {
	return map[string]any{
		"measuredBand": g.MeasuredBand,
		"selfBand":     g.SelfBand,
		"targetBand":   g.TargetBand,
		"lang":         g.Lang,
		"currentBand":  g.CurrentBand,
		"bandFrom":     g.BandFrom,
		"bandTo":       g.BandTo,
		"remaining":    g.Remaining,
	}
}
