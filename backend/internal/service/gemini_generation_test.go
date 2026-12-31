package service

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync"
	"testing"
	"time"

	"englishapp/backend/internal/rubric"
)

// geminiFake answers every request with reply and keeps the decoded request bodies.
func geminiFake(t *testing.T, reply, finish string) (*httptest.Server, func() []map[string]any) {
	t.Helper()
	var mu sync.Mutex
	var bodies []map[string]any
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var b map[string]any
		_ = json.NewDecoder(r.Body).Decode(&b)
		mu.Lock()
		bodies = append(bodies, b)
		mu.Unlock()
		text, _ := json.Marshal(reply)
		_, _ = w.Write([]byte(`{"candidates":[{"content":{"role":"model","parts":[{"text":` + string(text) + `}]},"finishReason":"` + finish + `"}],
			"usageMetadata":{"promptTokenCount":5000,"cachedContentTokenCount":4800,"candidatesTokenCount":1000,"thoughtsTokenCount":120}}`))
	}))
	t.Cleanup(srv.Close)
	return srv, func() []map[string]any {
		mu.Lock()
		defer mu.Unlock()
		return append([]map[string]any(nil), bodies...)
	}
}

func TestGeminiGenerationConfig(t *testing.T) {
	srv, bodies := geminiFake(t, `{"ok":true}`, "STOP")
	g := NewGeminiCompleter("k", "gemini-3-flash-preview,gemini-2.5-flash", 0, 5*time.Second)
	g.baseURL = srv.URL + "/"
	g.SetGeneration(8192, " Low ")
	if _, err := g.Complete(context.Background(), "sys", "user"); err != nil {
		t.Fatal(err)
	}
	gc, _ := json.Marshal(bodies()[0]["generationConfig"])
	if string(gc) != `{"maxOutputTokens":8192,"temperature":0,"thinkingConfig":{"thinkingLevel":"low"}}` {
		t.Fatalf("generationConfig = %s", gc)
	}
	// Gemini 2.x does not take thinkingLevel; the cap still applies.
	if got := g.generationConfig("gemini-2.5-flash"); got["thinkingConfig"] != nil || got["maxOutputTokens"] != 8192 {
		t.Fatalf("2.5 config = %v", got)
	}
	// "default" / 0: nothing extra is sent (the old request).
	g.SetGeneration(0, "default")
	if got := g.generationConfig("gemini-flash-latest"); len(got) != 1 || got["temperature"] != float64(0) {
		t.Fatalf("default config = %v", got)
	}
}

func TestGeminiAnswerCutAtMaxTokensIsAnError(t *testing.T) {
	srv, _ := geminiFake(t, `{"criteria": [`, "MAX_TOKENS")
	g := NewGeminiCompleter("k", "gemini-x", 0, 5*time.Second)
	g.baseURL = srv.URL + "/"
	g.SetGeneration(100, "low")
	if _, err := g.Complete(context.Background(), "", "x"); err == nil || !strings.Contains(err.Error(), "MAX_TOKENS") {
		t.Fatalf("err = %v", err)
	}
}

// The grader sends the rubric as systemInstruction, byte-identical for every task, language
// kept, so it is a stable cache prefix; the task, question and transcript are only in the
// user turn. The evaluation JSON comes back the same as before (parsed by the rubric).
func TestGraderRubricIsAStableGeminiSystemInstruction(t *testing.T) {
	eval, err := os.ReadFile("../rubric/examples/sample-evaluation.json")
	if err != nil {
		t.Fatal(err)
	}
	srv, bodies := geminiFake(t, string(eval), "STOP")
	g := NewGeminiCompleter("k", "gemini-3-flash-preview", 0, 5*time.Second)
	g.baseURL = srv.URL + "/"
	g.SetGeneration(8192, "low")
	cfg, err := rubric.Load()
	if err != nil {
		t.Fatal(err)
	}
	grader := NewSpeakingGrader(cfg, g, nil)
	ctx := context.Background()
	for _, in := range []GradeInput{
		{Task: SpeakingTask{Type: "part1", Prompt: "Do you like music?", FeedbackLang: "vi"}, Transcript: "Yes I like pop music a lot because it is fun."},
		{Task: SpeakingTask{Type: "part3", Prompt: "Why do people cook less?", FeedbackLang: "vi"}, Transcript: "I think people are busy these days so they buy food."},
	} {
		ev, err := grader.gradeTranscript(ctx, in, &rubric.SpeechHints{})
		if err != nil || ev == nil {
			t.Fatalf("%s: %v", in.Task.Type, err)
		}
	}
	b := bodies()
	if len(b) != 2 {
		t.Fatalf("requests = %d", len(b))
	}
	sys0, _ := json.Marshal(b[0]["systemInstruction"])
	sys1, _ := json.Marshal(b[1]["systemInstruction"])
	want, _ := cfg.WithLanguage("vi").BuildSystemPrompt()
	if string(sys0) != string(sys1) || !strings.Contains(string(sys0), "IELTS") || len(sys0) < len(want) {
		t.Fatalf("system instruction differs between tasks or is not the rubric (%d vs %d bytes)", len(sys0), len(sys1))
	}
	for i, body := range b {
		contents, _ := json.Marshal(body["contents"])
		if strings.Contains(string(contents), "{{") || len(contents) > 4000 || !strings.Contains(string(contents), "transcript") {
			t.Fatalf("request %d: user turn = %.200s", i, contents)
		}
		gc, _ := json.Marshal(body["generationConfig"])
		if !strings.Contains(string(gc), `"maxOutputTokens":8192`) || !strings.Contains(string(gc), `"thinkingLevel":"low"`) {
			t.Fatalf("request %d: generationConfig = %s", i, gc)
		}
	}
}
