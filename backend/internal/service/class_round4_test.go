package service

// SUB-001 P4 round-4: class names with subdivision flags (TAG characters after U+1F3F4) and
// ZWNJ/ZWJ between letters of a joining script (Persian, Indic) are accepted; a stray
// variation selector or joiner at the start, a joiner between Latin letters and loose TAG
// characters are hidden text.

import (
	"errors"
	"testing"
)

func TestCleanClassNameJoinersAndTags(t *testing.T) {
	const (
		scotland = "\U0001F3F4\U000E0067\U000E0062\U000E0073\U000E0063\U000E0074\U000E007F"
		england  = "\U0001F3F4\U000E0067\U000E0062\U000E0065\U000E006E\U000E0067\U000E007F"
	)
	for _, ok := range []string{
		scotland,
		england + " IELTS",
		"Lớp " + scotland + england,
		"می\u200cخواهم",        // Persian: ZWNJ inside a word
		"کلاس زبان\u200cها",    // Persian plural with ZWNJ
		"क्\u200dष कक्षा",      // Devanagari: virama + ZWJ (half form)
		"क\u200cख",             // Devanagari ZWNJ between letters
		"ශ්\u200dරී ලංකා",      // Sinhala: virama + ZWJ
		"❤\ufe0f\u200d🔥 class", // FE0F after a symbol stays fine
	} {
		if n, err := cleanClassName(ok); err != nil || n == "" {
			t.Errorf("refused %q: %v", ok, err)
		}
	}
	for _, hidden := range []string{
		"\ufe0fLop",              // variation selector at the start
		"Lop \ufe0fA",            // after a space
		"\U000E0100A",            // supplementary variation selector at the start
		"\u200dLop", "\u200cLop", // joiner / non-joiner at the start
		"Lop\u200c",            // at the end
		"A\u200cB", "A\u200dB", // between Latin letters
		"م\u200cB",                                 // between two scripts
		"Lop\U000E0067\U000E007F",                  // tags without the black flag
		"\U0001F3F4\U000E0067\U000E0062",           // no cancel tag
		"\U0001F3F4\U000E007F\U000E0067\U000E007F", // cancel tag in the middle
		"\U0001F3F4\U000E007F",                     // cancel tag alone
	} {
		if _, err := cleanClassName(hidden); !errors.Is(err, ErrClassNameHidden) {
			t.Errorf("%q: %v, want ErrClassNameHidden", hidden, err)
		}
	}
}
