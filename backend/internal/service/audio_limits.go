package service

import (
	"encoding/binary"
	"fmt"
	"math"
)

// Audio length caps per task (optimize round H2). Azure bills by audio length, and the only
// other limit is the 10 MB upload (MaxAudioUploadBytes, ~327 s of 16 kHz mono PCM), so one
// single-word upload could cost as much as a 5-minute answer. The cap is checked on the
// TRIMMED audio (TrimSilenceWAV), before any provider call; over it the request is refused
// with 400 and the unit is given back (ErrNotDelivered).
//
// The numbers come from the recorders in the frontend, with slack, so normal use is never
// refused:
//   - single word (pairs, review, word tips, homework words): the recorder stops at 5 s
//     (MAX_WORD_SECONDS); the timer ticks every 250 ms and can lag in a background tab;
//   - notebook "speak your sentence": the recorder stops at 15 s (MAX_SPEAK_SECONDS);
//   - shadowing (/practice): no auto-stop in the UI; sentences are 14-20 words, the live
//     average is 7.1 s. 30 s of speech after trimming is about 3x a slow reading.
//
// IELTS answers are not capped here: the recorder stops at 55 s (Azure short-audio limit).
const (
	MaxWordAudioSeconds      = 8.0
	MaxSentenceAudioSeconds  = 20.0
	MaxShadowingAudioSeconds = 30.0
)

// ErrAudioTooLong: the recording is longer than the task allows. Nothing was sent to a
// provider, so the unit is given back (it wraps ErrNotDelivered).
var ErrAudioTooLong = fmt.Errorf("%w: recording too long for this task", ErrNotDelivered)

// AudioTooLongError is ErrAudioTooLong with the measured and allowed lengths (seconds).
type AudioTooLongError struct {
	Seconds, Max float64
}

func (e *AudioTooLongError) Error() string {
	return fmt.Sprintf("%v: %.1f s (max %.0f s)", ErrAudioTooLong, e.Seconds, e.Max)
}

func (e *AudioTooLongError) Unwrap() error { return ErrAudioTooLong }

// appBytesPerSecond is the byte rate of the app's recordings (16 kHz, 16-bit, mono PCM).
const appBytesPerSecond = 16000 * 2

// WAVSeconds is the length of a recording in seconds, never less than its audio bytes would
// last in the app's format (16 kHz 16-bit mono): a header claiming a higher byte rate, or a
// header that cannot be read, cannot shrink the length and lift a cap. A file that is not a
// readable WAV keeps its normal error path (the provider refuses it) as long as its size fits.
//
// The data chunk size in the header is not trusted either way: EVERY byte after the start of
// the data chunk counts (a size of 0 from a streaming header, or a short size with more PCM
// after it, cannot hide audio that Azure would still receive and bill). TrimSilenceWAV only
// ever sends the original file (all of it measured here) or a rebuilt WAV of the PCM it
// measured (parseWAV extends a too-small size to the end of the file).
func WAVSeconds(wav []byte) float64 {
	fmtOff, dataOff, dataLen, ok := parseWAV(wav)
	if !ok {
		return float64(max(0, len(wav)-44)) / appBytesPerSecond
	}
	audio := float64(max(dataLen, len(wav)-dataOff))
	secs := audio / appBytesPerSecond
	channels := int(binary.LittleEndian.Uint16(wav[fmtOff+2:]))
	rate := int(binary.LittleEndian.Uint32(wav[fmtOff+4:]))
	bits := int(binary.LittleEndian.Uint16(wav[fmtOff+14:]))
	if channels >= 1 && channels <= 8 && rate >= 1000 && rate <= 384000 && bits >= 8 && bits <= 32 {
		secs = math.Max(secs, audio/float64(rate*channels*bits/8))
	}
	return secs
}

// checkAudioLength refuses audio longer than maxSeconds (an *AudioTooLongError).
func checkAudioLength(wav []byte, maxSeconds float64) error {
	if secs := WAVSeconds(wav); secs > maxSeconds {
		return &AudioTooLongError{Seconds: secs, Max: maxSeconds}
	}
	return nil
}

// MaxAudioSeconds is the cap of a pronunciation attempt's task type (0 = none).
func MaxAudioSeconds(taskType string) float64 {
	if taskType == TaskShadowing {
		return MaxShadowingAudioSeconds
	}
	return 0
}
