package storage

import (
	"os"
	"path/filepath"
	"sort"
	"testing"
	"time"
)

func TestExpiredAttemptAudio(t *testing.T) {
	dir := t.TempDir()
	now := time.Now()
	old := now.Add(-61 * 24 * time.Hour)
	recent := now.Add(-59 * 24 * time.Hour)

	write := func(rel string, mtime time.Time) {
		t.Helper()
		p := filepath.Join(dir, rel)
		if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(p, []byte("x"), 0o644); err != nil {
			t.Fatal(err)
		}
		if err := os.Chtimes(p, mtime, mtime); err != nil {
			t.Fatal(err)
		}
	}
	const oldAttempt = "0b6f1a4e-3c2d-4e5f-8a9b-0c1d2e3f4a5b.wav"
	write(oldAttempt, old)                                                                 // deleted
	write("1b6f1a4e-3c2d-4e5f-8a9b-0c1d2e3f4a5b.wav", recent)                              // too new
	write("tts/9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08.mp3", old) // TTS cache
	write("lessons/2b6f1a4e-3c2d-4e5f-8a9b-0c1d2e3f4a5b.wav", old)                         // lesson audio
	write("lessons/3b6f1a4e-3c2d-4e5f-8a9b-0c1d2e3f4a5b.mp3", old)                         // lesson audio
	write("4b6f1a4e-3c2d-4e5f-8a9b-0c1d2e3f4a5b.mp3", old)                                 // not a recording
	write("notes.wav", old)                                                                // not a UUID name
	write("5B6F1A4E-3C2D-4E5F-8A9B-0C1D2E3F4A5B.wav", old)                                 // Save writes lower case
	write("6b6f1a4e-3c2d-4e5f-8a9b-0c1d2e3f4a5b.wav.tmp", old)
	// A directory with a recording's name is not deleted either.
	if err := os.Mkdir(filepath.Join(dir, "7b6f1a4e-3c2d-4e5f-8a9b-0c1d2e3f4a5b.wav"), 0o755); err != nil {
		t.Fatal(err)
	}

	got, err := ExpiredAttemptAudio(dir, now.Add(-60*24*time.Hour))
	if err != nil {
		t.Fatal(err)
	}
	sort.Strings(got)
	want := []string{filepath.Join(dir, oldAttempt)}
	if len(got) != len(want) || got[0] != want[0] {
		t.Fatalf("got %v, want %v", got, want)
	}

	s := &LocalDiskStorage{dir: dir}
	n, err := s.DeleteAttemptAudioBefore(now.Add(-60 * 24 * time.Hour))
	if err != nil || n != 1 {
		t.Fatalf("deleted %d, err %v; want 1", n, err)
	}
	if _, err := os.Stat(filepath.Join(dir, oldAttempt)); !os.IsNotExist(err) {
		t.Fatalf("old recording still there: %v", err)
	}
	for _, kept := range []string{"tts", "lessons/2b6f1a4e-3c2d-4e5f-8a9b-0c1d2e3f4a5b.wav", "1b6f1a4e-3c2d-4e5f-8a9b-0c1d2e3f4a5b.wav"} {
		if _, err := os.Stat(filepath.Join(dir, kept)); err != nil {
			t.Fatalf("%s was deleted: %v", kept, err)
		}
	}
}

func TestSavedNameMatchesRetention(t *testing.T) {
	s, err := NewLocalDiskStorage(t.TempDir(), "/uploads")
	if err != nil {
		t.Fatal(err)
	}
	url, err := s.Save(t.Context(), []byte("RIFF"))
	if err != nil {
		t.Fatal(err)
	}
	if name := filepath.Base(url); !attemptAudioName.MatchString(name) {
		t.Fatalf("Save wrote %q, which the retention job would never delete", name)
	}
}
