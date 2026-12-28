package service

import (
	"errors"
	"strings"
	"testing"
)

func TestNormalizeClassCode(t *testing.T) {
	for in, want := range map[string]string{
		"abcd2345":     "ABCD2345",
		" ab cd-23 45": "ABCD2345",
		"ABCD\t2345":   "ABCD2345",
	} {
		if got, ok := NormalizeClassCode(in); !ok || got != want {
			t.Errorf("NormalizeClassCode(%q) = %q, %t", in, got, ok)
		}
	}
	// Look-alikes (I, O, 0, 1), wrong length, other characters: never a code.
	for _, in := range []string{"", "ABCD234", "ABCD23456", "ABCDI234", "ABCDO234", "ABCD0234", "ABCD1234", "ABCD_234", "ÁBCD2345", "' OR 1=1"} {
		if _, ok := NormalizeClassCode(in); ok {
			t.Errorf("NormalizeClassCode(%q) accepted", in)
		}
	}
}

func TestNewClassCode(t *testing.T) {
	seen := map[string]bool{}
	counts := map[rune]int{}
	for i := 0; i < 2000; i++ {
		c, err := newClassCode()
		if err != nil {
			t.Fatal(err)
		}
		if _, ok := NormalizeClassCode(c); !ok {
			t.Fatalf("bad code %q", c)
		}
		if seen[c] {
			t.Fatalf("duplicate code %q", c)
		}
		seen[c] = true
		for _, r := range c {
			counts[r]++
		}
	}
	// Every letter of the alphabet shows up (16000 draws over 32 symbols, ~500 each).
	for _, r := range classCodeAlphabet {
		if counts[r] < 300 {
			t.Errorf("symbol %q drawn %d times", r, counts[r])
		}
	}
	if len(classCodeAlphabet) != 32 || strings.ContainsAny(classCodeAlphabet, "IO01") {
		t.Fatal("alphabet must be 32 symbols without I O 0 1")
	}
}

func TestCleanClassName(t *testing.T) {
	if n, err := cleanClassName("  IELTS \n 7.0  "); err != nil || n != "IELTS 7.0" {
		t.Fatalf("%q %v", n, err)
	}
	if _, err := cleanClassName(strings.Repeat("ă", ClassMaxName)); err != nil {
		t.Fatal("80 runes refused")
	}
	for _, bad := range []string{"", "   ", strings.Repeat("a", ClassMaxName+1)} {
		if _, err := cleanClassName(bad); err == nil {
			t.Errorf("accepted %q", bad)
		}
	}
	// Symbols and emoji are visible; blank fillers and punctuation alone are not (own error).
	for _, ok := range []string{"🎓", "🔥🔥🔥", "📚 ✨", "★★★", "💯", "🇻🇳", "ˆ", "1️⃣", "#️⃣", "🧑\u200d🏫 IELTS", "👩\u200d👧"} {
		if n, err := cleanClassName(ok); err != nil || n == "" {
			t.Errorf("refused %q: %v", ok, err)
		}
	}
	for _, blank := range []string{"\u3164", "\u115f", "\u1160", "\uffa0", "\u2800", "\u17b4", "\u17b5", "\u3164 \u2800", "...", "-"} {
		if _, err := cleanClassName(blank); !errors.Is(err, ErrClassNameBlank) {
			t.Errorf("%q: %v, want ErrClassNameBlank", blank, err)
		}
	}
	for _, hidden := range []string{"A\u200bB", "\u202eLop", "A\u0000", "A\u200dB", "🎓\u200d", "\u200d🎓", "\u2800\u200d🎓", "\u3164🎓", "Lo\u3164p"} { // a filler next to visible text hides something
		if _, err := cleanClassName(hidden); !errors.Is(err, ErrClassNameHidden) {
			t.Errorf("%q: %v, want ErrClassNameHidden", hidden, err)
		}
	}
}
