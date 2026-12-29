package service

import (
	"errors"
	"strings"
	"testing"
	"time"
)

func TestCheckWords(t *testing.T) {
	got := CheckWords([]string{" Study ", "studies", "", "environment", "zzqxw", "ENVIRONMENT", strings.Repeat("a", 50)})
	want := []struct{ input, word, status string }{
		{"Study", "study", "known"}, {"studies", "study", "duplicate"}, {"environment", "environment", "known"},
		{"zzqxw", "", "unknown"}, {"ENVIRONMENT", "environment", "duplicate"}, {strings.Repeat("a", 50), "", "unknown"},
	}
	if len(got) != len(want) {
		t.Fatalf("got %d checks: %+v", len(got), got)
	}
	for i, w := range want {
		if got[i].Input != w.input || got[i].Word != w.word || got[i].Status != w.status {
			t.Errorf("%d: %+v, want %+v", i, got[i], w)
		}
	}
	many := make([]string, 100)
	for i := range many {
		many[i] = "study"
	}
	if n := len(CheckWords(many)); n != AssignmentMaxWords*2 {
		t.Errorf("long list checked %d entries", n)
	}
	if got := SplitWords("a, b\nc;d\r\ne"); strings.Join(got, "|") != "a| b|c|d|e" {
		t.Errorf("split %q", got)
	}
}

func TestCleanNote(t *testing.T) {
	for in, want := range map[string]string{
		"  Nhớ trả lời   đủ ý \r\nnhé 🎓 ": "Nhớ trả lời đủ ý\nnhé 🎓",
		"": "",
	} {
		got, err := cleanNote(in)
		if err != nil || got != want {
			t.Errorf("%q: %q %v", in, got, err)
		}
	}
	for _, bad := range []string{"a\u202eb", "a\u200bb", "a\x00b", strings.Repeat("x", 501), "a\u3164b", "\xff"} {
		if _, err := cleanNote(bad); !errors.Is(err, ErrAssignmentNote) {
			t.Errorf("%q: %v", bad, err)
		}
	}
	if _, err := cleanNote(strings.Repeat("ố", 500)); err != nil {
		t.Errorf("500 Vietnamese letters: %v", err)
	}
}

func TestHomeworkStatus(t *testing.T) {
	due := time.Date(2027, 1, 10, 16, 59, 0, 0, time.UTC)
	before, after := due.Add(-time.Hour), due.Add(time.Hour)
	for _, tc := range []struct {
		done, items int
		last        *time.Time
		want        string
	}{
		{0, 4, nil, HomeworkNotStarted}, {2, 4, &before, HomeworkInProgress}, {2, 4, &after, HomeworkInProgress},
		{4, 4, &before, HomeworkDone}, {4, 4, &after, HomeworkLate},
	} {
		if got := homeworkStatus(tc.done, tc.items, tc.last, due); got != tc.want {
			t.Errorf("%d/%d: %s, want %s", tc.done, tc.items, got, tc.want)
		}
	}
}

func TestDefaultDueAt(t *testing.T) {
	// 22:30 Vietnam on 28 Dec → 4 Jan 23:59 Vietnam.
	now := time.Date(2026, 12, 28, 15, 30, 0, 0, time.UTC)
	got := DefaultDueAt(now).In(vietnam)
	if got.Year() != 2027 || got.Month() != 1 || got.Day() != 4 || got.Hour() != 23 || got.Minute() != 59 {
		t.Fatalf("due %s", got)
	}
}

func TestSeatPrice(t *testing.T) {
	for _, tc := range []struct {
		source        string
		seats, months int
		want          int64
		ok            bool
	}{
		{SeatManual, 5, 1, 245000, true}, {SeatManual, 12, 3, 1548000, true}, {SeatManual, 5, 2, 0, false},
		{SeatFounding, 5, 1, 175000, true}, {SeatFounding, 10, 12, 4200000, true}, {SeatFounding, 5, 13, 0, false},
		{SeatTrial, 10, 0, 0, false}, {SeatFree, 3, 1, 0, false},
	} {
		got, ok := SeatPrice(tc.source, tc.seats, tc.months)
		if got != tc.want || ok != tc.ok {
			t.Errorf("%s %d x %d: %d %v", tc.source, tc.seats, tc.months, got, ok)
		}
	}
}

func TestCueCardTaskMatchesThePracticeScreen(t *testing.T) {
	// frontend lib/ielts-api.ts cueCardText: `${prompt} You should say: ${points.join("; ")}.`
	if got := CueCardTask("Describe a place.", []string{"where", "when"}); got != "Describe a place. You should say: where; when." {
		t.Fatalf("%q", got)
	}
	tk := &HomeworkTicket{TaskType: TaskPart2, Prompt: "Describe a place.", Points: []string{"where"}}
	if tk.TaskPrompt() != "Describe a place. You should say: where." {
		t.Fatalf("%q", tk.TaskPrompt())
	}
	if (&HomeworkTicket{TaskType: TaskPart3, Prompt: "Why?"}).TaskPrompt() != "Why?" {
		t.Fatal("part3 prompt")
	}
}

func TestResultFromKeepsOnlyTheFourBands(t *testing.T) {
	r := resultFrom(1, 2, 6.5, []byte(`{"fc":6,"lr":5.5,"gra":0,"p":7,"rationale":"secret","x":9}`), pgFloat(73.6), pgText("class_pool"), pgTS(time.Now()))
	if len(r.Criteria) != 3 || r.Criteria["fc"] != 6 || r.Criteria["p"] != 7 || r.Band == nil || *r.Band != 6.5 || r.Score == nil || *r.Score != 74 {
		t.Fatalf("result %+v", r)
	}
	if r := resultFrom(0, 1, 0, nil, pgFloatNull(), pgText(""), pgTSNull()); r.Band != nil || r.Score != nil || r.Done() {
		t.Fatalf("empty result %+v", r)
	}
}
