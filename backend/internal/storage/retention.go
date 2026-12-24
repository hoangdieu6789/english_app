package storage

import (
	"context"
	"fmt"
	"log"
	"os"
	"path/filepath"
	"regexp"
	"time"
)

// attemptAudioName matches the files Save writes: <uuid>.wav at the top of the storage dir.
// TTS clips (tts/<hash>.mp3) and lesson audio (lessons/<uuid>.<ext>) live in sub-directories
// of the same dir and never match, because only the top level is read.
var attemptAudioName = regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.wav$`)

// ExpiredAttemptAudio returns the paths of attempt recordings in dir last written before
// cutoff. Sub-directories and files with other names are never returned.
func ExpiredAttemptAudio(dir string, cutoff time.Time) ([]string, error) {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return nil, fmt.Errorf("read audio dir: %w", err)
	}
	var out []string
	for _, e := range entries {
		if !e.Type().IsRegular() || !attemptAudioName.MatchString(e.Name()) {
			continue
		}
		info, err := e.Info()
		if err != nil {
			continue // removed since ReadDir
		}
		if info.ModTime().Before(cutoff) {
			out = append(out, filepath.Join(dir, e.Name()))
		}
	}
	return out, nil
}

// DeleteAttemptAudioBefore deletes the attempt recordings last written before cutoff and
// returns how many were deleted. The attempt rows keep their audio URL; the player then
// gets a 404 and shows no audio.
func (s *LocalDiskStorage) DeleteAttemptAudioBefore(cutoff time.Time) (int, error) {
	paths, err := ExpiredAttemptAudio(s.dir, cutoff)
	if err != nil {
		return 0, err
	}
	n := 0
	for _, p := range paths {
		if err := os.Remove(p); err != nil && !os.IsNotExist(err) {
			return n, fmt.Errorf("delete %s: %w", filepath.Base(p), err)
		}
		n++
	}
	return n, nil
}

// RunAudioRetention deletes attempt recordings older than retention now and then every
// day, until ctx is done. retention <= 0 keeps them forever (returns at once).
func (s *LocalDiskStorage) RunAudioRetention(ctx context.Context, retention time.Duration) {
	if retention <= 0 {
		return
	}
	const every = 24 * time.Hour
	t := time.NewTicker(every)
	defer t.Stop()
	for {
		if n, err := s.DeleteAttemptAudioBefore(time.Now().Add(-retention)); err != nil {
			log.Printf("audio retention: %v (deleted %d)", err, n)
		} else if n > 0 {
			log.Printf("audio retention: deleted %d attempt recordings older than %s", n, retention)
		}
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		}
	}
}
