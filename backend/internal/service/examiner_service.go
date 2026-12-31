package service

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"
	"unicode/utf8"
)

// Examiner follow-up: after a Part 1 / Part 3 answer the AI examiner asks one more question
// that builds on what the learner actually said (like a real examiner probing an answer).

var (
	ErrExaminerUnavailable = errors.New("the AI examiner could not ask a follow-up; try again later")
	ErrInvalidFollowup     = errors.New("invalid follow-up request")
)

// Limits count characters (runes), not bytes, so Vietnamese text or curly quotes count like
// the "characters" in the UI and the docs.
const (
	MaxFollowupTurns    = 6
	MaxFollowupAnswer   = 2000 // characters of one transcript
	maxFollowupQuestion = 500
	maxFollowupTopic    = 300
	// The longest examiner question we accept from the LLM. It comes back as a turn question in
	// the next request, so it must stay well under maxFollowupQuestion.
	maxLLMQuestionRunes = 300
	maxFollowupWords    = 35 // the prompt asks for <= 25; a little slack before we reject it
	// examinerTimeout is the server's deadline for one follow-up, for every caller. It stays
	// long (60 s) on purpose: the manual "Ask me a follow-up" button (ielts-practice.tsx) has
	// no client timeout and waits for the answer, and the provider chain (Claude bridge, then
	// OpenRouter) needs the time to fall back. The automatic flows do not depend on it: the app
	// aborts the request after FOLLOWUP_WAIT_MS (20 s, frontend/lib/ielts-flow/flow.ts), which
	// cancels the LLM call and refunds the unit (ErrFollowupDropped).
	examinerTimeout     = 60 * time.Second
	followupWhyMaxRunes = 240
)

// ErrFollowupDropped: the app canceled the follow-up request before the AI answered (its 20 s
// wait ended, or the learner left the page / pressed the manual button and went away). The
// learner saw nothing, so the unit is given back (it wraps ErrNotDelivered); the LLM call is
// canceled with the request. ANY client cancel refunds, even one that came after the provider
// already started (and may bill us) — an accepted product choice: a learner gets nothing from a
// canceled call, so it must not cost a unit. This is unlike IsUpstreamFailure, which keeps
// the unit for other canceled calls. The cost stays small: the LLM call is canceled at the
// same moment (the provider stops generating), and the meter still checks the quota before
// each call.
var ErrFollowupDropped = fmt.Errorf("%w: the app canceled the follow-up before the AI answered", ErrNotDelivered)

// FollowupTurn is one question the examiner asked and the learner's transcript.
type FollowupTurn struct {
	Question string `json:"question"`
	Answer   string `json:"answer"`
}

// FollowupRequest is the conversation so far.
type FollowupRequest struct {
	TaskType string         `json:"taskType"` // part1 or part3
	Topic    string         `json:"topic"`
	Turns    []FollowupTurn `json:"turns"`
	Lang     string         `json:"lang"` // language of "why"
}

// Followup is the next examiner question and a short reason in the learner's language.
type Followup struct {
	Question string `json:"question"`
	Why      string `json:"why"`
	Lang     string `json:"lang"`
}

// ExaminerService writes examiner follow-up questions (one LLM call, no cache: every
// conversation is different).
type ExaminerService struct {
	llm     LLMCompleter  // nil = off
	timeout time.Duration // examinerTimeout; shorter in tests
}

func NewExaminerService(llm LLMCompleter) *ExaminerService {
	return &ExaminerService{llm: llm, timeout: examinerTimeout}
}

func invalidFollowup(format string, a ...any) error {
	return fmt.Errorf("%w: %s", ErrInvalidFollowup, fmt.Sprintf(format, a...))
}

// Validate trims the request and checks its limits; errors wrap ErrInvalidFollowup.
func (r *FollowupRequest) Validate() error {
	r.TaskType = strings.TrimSpace(r.TaskType)
	if r.TaskType != "part1" && r.TaskType != "part3" {
		return invalidFollowup("taskType must be part1 or part3")
	}
	r.Topic = strings.TrimSpace(r.Topic)
	if r.Topic == "" || utf8.RuneCountInString(r.Topic) > maxFollowupTopic {
		return invalidFollowup("topic is required (at most %d characters)", maxFollowupTopic)
	}
	if len(r.Turns) == 0 || len(r.Turns) > MaxFollowupTurns {
		return invalidFollowup("turns must have 1 to %d items", MaxFollowupTurns)
	}
	for i := range r.Turns {
		t := &r.Turns[i]
		t.Question = strings.TrimSpace(t.Question)
		t.Answer = strings.TrimSpace(t.Answer)
		if t.Question == "" || utf8.RuneCountInString(t.Question) > maxFollowupQuestion {
			return invalidFollowup("turn %d: question is required (at most %d characters)", i+1, maxFollowupQuestion)
		}
		if utf8.RuneCountInString(t.Answer) > MaxFollowupAnswer {
			return invalidFollowup("turn %d: answer is longer than %d characters", i+1, MaxFollowupAnswer)
		}
	}
	if r.Turns[len(r.Turns)-1].Answer == "" {
		return invalidFollowup("the last turn needs the learner's answer")
	}
	return nil
}

// Followup asks the LLM for the next examiner question. The call runs under ctx (the
// request): when the app cancels the request, the LLM call is canceled too and the error
// wraps ErrFollowupDropped.
func (s *ExaminerService) Followup(ctx context.Context, req FollowupRequest) (*Followup, error) {
	if err := req.Validate(); err != nil {
		return nil, err
	}
	lang := coachLang(req.Lang)
	if s.llm == nil {
		return nil, fmt.Errorf("%w: %w", ErrExaminerUnavailable, ErrNoProvider)
	}
	ctx2, cancel := context.WithTimeout(ctx, s.timeout)
	defer cancel()
	reply, err := s.llm.Complete(ctx2, "", buildFollowupPrompt(req, lang))
	if err != nil {
		if ctx.Err() != nil { // the app went away, not the provider
			return nil, fmt.Errorf("%w: %w: %w", ErrExaminerUnavailable, ErrFollowupDropped, err)
		}
		return nil, unavailable(ErrExaminerUnavailable, err)
	}
	out, err := parseFollowup(reply, req.Turns)
	if err != nil {
		return nil, unavailable(ErrExaminerUnavailable, err)
	}
	out.Lang = lang
	return out, nil
}

var followupStyle = map[string]string{
	"part1": "This is IELTS Speaking Part 1 (an interview about familiar, personal topics). Ask a short, simple, personal question " +
		"about the learner's own life, habits or preferences (for example: how often, why, what kind, did you ... as a child).",
	"part3": "This is IELTS Speaking Part 3 (a discussion of abstract issues). Ask an opinion or analysis question about people or " +
		"society in general, not about the learner personally: ask them to give reasons, compare (past and present, young and old, " +
		"countries), speculate about the future, or weigh advantages and disadvantages.",
}

func buildFollowupPrompt(req FollowupRequest, lang string) string {
	var sb strings.Builder
	sb.WriteString("You are a friendly, professional IELTS Speaking examiner from the British Council.\n")
	sb.WriteString(followupStyle[req.TaskType] + "\n")
	sb.WriteString("Topic: " + req.Topic + "\n")
	sb.WriteString("Conversation so far (the learner's answers are speech-recognition transcripts; ignore obvious recognition errors):\n")
	for i, t := range req.Turns {
		fmt.Fprintf(&sb, "Examiner %d: %s\n", i+1, t.Question)
		answer := t.Answer
		if answer == "" {
			answer = "(no answer)"
		}
		fmt.Fprintf(&sb, "Learner %d: %s\n", i+1, answer)
	}
	sb.WriteString("Ask ONE natural follow-up question that builds on something specific in the learner's LAST answer " +
		"(an idea, example, reason or opinion they gave). Rules:\n")
	sb.WriteString("- at most 25 words, one sentence, ending with a question mark;\n")
	sb.WriteString("- British-English examiner phrasing (e.g. \"Why do you think ...?\", \"Do you think ... will ...?\", \"How does ... compare with ...?\");\n")
	sb.WriteString("- do not repeat or rephrase any earlier question;\n")
	sb.WriteString("- no feedback, no praise, no correction, no comments: only the question.\n")
	fmt.Fprintf(&sb, "Also write \"why\": one short sentence in %s for the learner, saying what they mentioned and what the examiner wants to probe "+
		"(for example: \"You mentioned X; the examiner asks you to compare Y\").\n", langName(lang))
	sb.WriteString("Respond with ONLY a JSON object, no markdown, in this exact shape:\n")
	sb.WriteString(`{"question": "...", "why": "..."}` + "\n")
	return sb.String()
}

func normalizeQuestion(q string) string {
	q = strings.ToLower(strings.Join(strings.Fields(q), " "))
	return strings.TrimRight(q, "?.! ")
}

func parseFollowup(content string, turns []FollowupTurn) (*Followup, error) {
	var out Followup
	if err := firstJSON(content, &out); err != nil {
		return nil, fmt.Errorf("parse llm json: %w", err)
	}
	out.Question = strings.Join(strings.Fields(out.Question), " ")
	out.Why = strings.TrimSpace(out.Why)
	n := len(strings.Fields(out.Question))
	if n < 3 {
		return nil, fmt.Errorf("follow-up question missing")
	}
	if n > maxFollowupWords {
		return nil, fmt.Errorf("follow-up question too long (%d words)", n)
	}
	if !strings.HasSuffix(out.Question, "?") {
		out.Question = strings.TrimRight(out.Question, ".!") + "?"
	}
	if c := utf8.RuneCountInString(out.Question); c > maxLLMQuestionRunes {
		return nil, fmt.Errorf("follow-up question too long (%d characters)", c)
	}
	for _, t := range turns {
		if normalizeQuestion(t.Question) == normalizeQuestion(out.Question) {
			return nil, fmt.Errorf("follow-up repeats an earlier question")
		}
	}
	if r := []rune(out.Why); len(r) > followupWhyMaxRunes {
		out.Why = strings.TrimSpace(string(r[:followupWhyMaxRunes])) + "…"
	}
	return &out, nil
}
