package service

import (
	"context"
	"errors"
	"strings"
	"testing"
)

type failingLLM struct{}

func (failingLLM) Complete(context.Context, string, string) (string, error) {
	return "", errors.New("quota exceeded")
}

func validFollowupRequest() FollowupRequest {
	return FollowupRequest{
		TaskType: "part3",
		Topic:    "Describe a website you often use",
		Turns: []FollowupTurn{
			{Question: "Do you think people spend too much time online?", Answer: "Yes, I think young people spend a lot of time on social media like TikTok."},
		},
		Lang: "vi",
	}
}

func TestFollowupValidation(t *testing.T) {
	long := strings.Repeat("a", MaxFollowupAnswer+1)
	cases := map[string]func(r *FollowupRequest){
		"part2 not allowed": func(r *FollowupRequest) { r.TaskType = "part2" },
		"empty task type":   func(r *FollowupRequest) { r.TaskType = "" },
		"empty topic":       func(r *FollowupRequest) { r.Topic = "  " },
		"no turns":          func(r *FollowupRequest) { r.Turns = nil },
		"too many turns": func(r *FollowupRequest) {
			for len(r.Turns) <= MaxFollowupTurns {
				r.Turns = append(r.Turns, FollowupTurn{Question: "Why?", Answer: "Because."})
			}
		},
		"answer too long": func(r *FollowupRequest) { r.Turns[0].Answer = long },
		"empty question":  func(r *FollowupRequest) { r.Turns[0].Question = "" },
		"no last answer":  func(r *FollowupRequest) { r.Turns[0].Answer = "   " },
	}
	for name, mutate := range cases {
		t.Run(name, func(t *testing.T) {
			r := validFollowupRequest()
			mutate(&r)
			if err := r.Validate(); !errors.Is(err, ErrInvalidFollowup) {
				t.Fatalf("want ErrInvalidFollowup, got %v", err)
			}
		})
	}
	r := validFollowupRequest()
	for len(r.Turns) < MaxFollowupTurns {
		r.Turns = append(r.Turns, FollowupTurn{Question: "  Why is that?  ", Answer: "Because it is cheap."})
	}
	if err := r.Validate(); err != nil {
		t.Fatalf("6 turns should be valid: %v", err)
	}
	if r.Turns[1].Question != "Why is that?" {
		t.Fatalf("question not trimmed: %q", r.Turns[1].Question)
	}
	// Limits count characters, not bytes: 2000 Vietnamese letters (2-3 bytes each) are fine.
	r = validFollowupRequest()
	r.Turns[0].Answer = strings.Repeat("ữ", MaxFollowupAnswer)
	r.Turns[0].Question = strings.Repeat("ở", maxFollowupQuestion-1) + "?"
	r.Topic = strings.Repeat("đ", maxFollowupTopic)
	if err := r.Validate(); err != nil {
		t.Fatalf("limits should count runes: %v", err)
	}
}

func TestFollowupPromptBuildsOnTheConversation(t *testing.T) {
	r := validFollowupRequest()
	r.Turns = append(r.Turns, FollowupTurn{Question: "Why is TikTok so popular?", Answer: "Because the videos are short and funny."})
	p := buildFollowupPrompt(r, "vi")
	for _, want := range []string{
		"IELTS Speaking Part 3", "Describe a website you often use",
		"Examiner 1: Do you think people spend too much time online?",
		"Learner 2: Because the videos are short and funny.",
		"LAST answer", "at most 25 words", "British-English", "do not repeat", "no feedback",
		"in Vietnamese", `{"question": "...", "why": "..."}`,
	} {
		if !strings.Contains(p, want) {
			t.Errorf("prompt is missing %q", want)
		}
	}
	r.TaskType = "part1"
	if p := buildFollowupPrompt(r, "en"); !strings.Contains(p, "Part 1") || !strings.Contains(p, "personal") || !strings.Contains(p, "in English") {
		t.Errorf("part1 prompt should ask a personal question in English: %s", p)
	}
}

func TestFollowupParsesStrictJSON(t *testing.T) {
	llm := &countingLLM{reply: "Sure!\n```json\n{\"question\": \"Why do you think short videos appeal so much to teenagers\", \"why\": \"Bạn nhắc đến TikTok; giám khảo hỏi lý do.\"}\n```"}
	svc := NewExaminerService(llm)
	out, err := svc.Followup(context.Background(), validFollowupRequest())
	if err != nil {
		t.Fatal(err)
	}
	if out.Question != "Why do you think short videos appeal so much to teenagers?" {
		t.Fatalf("question = %q", out.Question)
	}
	if out.Why == "" || out.Lang != "vi" {
		t.Fatalf("why/lang = %q/%q", out.Why, out.Lang)
	}
	if len(llm.prompts) != 1 || !strings.Contains(llm.prompts[0], "TikTok") {
		t.Fatalf("the prompt should include the last answer")
	}
}

func TestFollowupRejectsBadReplies(t *testing.T) {
	cases := map[string]string{
		"not json": "I would ask about TikTok.",
		"empty":    `{"question": "", "why": "x"}`,
		"too long": `{"question": "` + strings.Repeat("word ", 40) + `?", "why": "x"}`,
		// Few words but more than maxLLMQuestionRunes characters: it would make the next
		// request fail (turn question limit), so it is rejected here.
		"too many characters": `{"question": "Why ` + strings.Repeat("a", 150) + ` ` + strings.Repeat("b", 160) + ` then?", "why": "x"}`,
		"repeated":            `{"question": "Do you think people spend too much time online", "why": "x"}`,
	}
	for name, reply := range cases {
		t.Run(name, func(t *testing.T) {
			_, err := NewExaminerService(&countingLLM{reply: reply}).Followup(context.Background(), validFollowupRequest())
			if !errors.Is(err, ErrExaminerUnavailable) {
				t.Fatalf("want ErrExaminerUnavailable, got %v", err)
			}
		})
	}
}

func TestFollowupWithoutOrFailingLLM(t *testing.T) {
	for _, svc := range []*ExaminerService{NewExaminerService(nil), NewExaminerService(failingLLM{})} {
		if _, err := svc.Followup(context.Background(), validFollowupRequest()); !errors.Is(err, ErrExaminerUnavailable) {
			t.Fatalf("want ErrExaminerUnavailable, got %v", err)
		}
	}
	// Validation comes first, even without an LLM.
	r := validFollowupRequest()
	r.TaskType = "part2"
	if _, err := NewExaminerService(nil).Followup(context.Background(), r); !errors.Is(err, ErrInvalidFollowup) {
		t.Fatalf("want ErrInvalidFollowup, got %v", err)
	}
}

func TestFollowupLongWhyIsCut(t *testing.T) {
	reply := `{"question": "How has online shopping changed the way people in Vietnam spend money?", "why": "` + strings.Repeat("dài ", 200) + `"}`
	out, err := NewExaminerService(&countingLLM{reply: reply}).Followup(context.Background(), validFollowupRequest())
	if err != nil {
		t.Fatal(err)
	}
	if n := len([]rune(out.Why)); n > followupWhyMaxRunes+1 {
		t.Fatalf("why has %d runes", n)
	}
}
