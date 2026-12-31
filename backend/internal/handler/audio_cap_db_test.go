package handler

// Optimize round H2: audio length caps per task. A recording over its task's cap is refused
// with 400 before any Azure call, and the unit is given back.

import (
	"bytes"
	"context"
	"encoding/binary"
	"math"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/labstack/echo/v4"
)

// capToneWAV is secs of a 440 Hz tone (16 kHz mono 16-bit): all "speech", so the silence trim
// keeps it whole.
func capToneWAV(secs float64) []byte {
	const rate = 16000
	n := int(secs * rate)
	pcm := make([]int16, n)
	for i := range pcm {
		pcm[i] = int16(8000 * math.Sin(2*math.Pi*440*float64(i)/rate))
	}
	var b bytes.Buffer
	b.WriteString("RIFF")
	_ = binary.Write(&b, binary.LittleEndian, uint32(36+2*n))
	b.WriteString("WAVEfmt ")
	for _, v := range []any{uint32(16), uint16(1), uint16(1), uint32(rate), uint32(rate * 2), uint16(2), uint16(16)} {
		_ = binary.Write(&b, binary.LittleEndian, v)
	}
	b.WriteString("data")
	_ = binary.Write(&b, binary.LittleEndian, uint32(2*n))
	_ = binary.Write(&b, binary.LittleEndian, pcm)
	return b.Bytes()
}

func (env *adminEnv) postAudio(token, path string, fields map[string]string, wav []byte) apiResp {
	env.t.Helper()
	var buf bytes.Buffer
	w := multipart.NewWriter(&buf)
	fw, _ := w.CreateFormFile("audio", "a.wav")
	_, _ = fw.Write(wav)
	for k, v := range fields {
		_ = w.WriteField(k, v)
	}
	_ = w.Close()
	req := httptest.NewRequest(http.MethodPost, path, &buf)
	req.Header.Set(echo.HeaderContentType, w.FormDataContentType())
	req.Header.Set("Authorization", "Bearer "+token)
	req.Header.Set("X-App-Lang", "en")
	rec := httptest.NewRecorder()
	env.e.ServeHTTP(rec, req)
	return apiResp{code: rec.Code, body: rec.Body.String()}
}

func (env *adminEnv) speechUsed(uid uuid.UUID) int {
	env.t.Helper()
	var n int
	if err := env.pool.QueryRow(context.Background(), `SELECT coalesce(sum(used), 0) FROM usage_counters WHERE user_id = $1 AND metric = 'speech_scoring'`, uid).Scan(&n); err != nil {
		env.t.Fatal(err)
	}
	return n
}

func TestDBAudioCapRefusesLongRecordingsBeforeAzure(t *testing.T) {
	he := newHomeworkEnv(t, 0)
	uid, tok := he.user("audiocap", "learner")

	cases := []struct {
		name, path string
		fields     map[string]string
		secs       float64
		want       string
	}{
		{"word", "/api/pronunciation/word", map[string]string{"word": "hello"}, 12, "at most 8 seconds"},
		{"shadowing", "/api/pronunciation/attempts", map[string]string{"taskType": "shadowing", "referenceText": "Good morning."}, 35, "at most 30 seconds"},
	}
	for _, c := range cases {
		r := he.postAudio(tok, c.path, c.fields, capToneWAV(c.secs))
		if r.code != http.StatusBadRequest || !strings.Contains(r.body, c.want) {
			t.Fatalf("%s over the cap: %d %s", c.name, r.code, r.body)
		}
	}
	if n := he.scoreCalls.Load(); n != 0 {
		t.Fatalf("Azure called %d times for refused recordings", n)
	}
	if n := he.speechUsed(uid); n != 0 {
		t.Fatalf("speech units kept for refused recordings: %d", n)
	}

	// The UI's longest recordings still go through (and count).
	if r := he.postAudio(tok, "/api/pronunciation/word", map[string]string{"word": "hello"}, capToneWAV(5.3)); r.code != http.StatusOK {
		t.Fatalf("5.3 s word: %d %s", r.code, r.body)
	}
	if r := he.postAudio(tok, "/api/pronunciation/attempts", map[string]string{"taskType": "shadowing", "referenceText": "Good morning."}, capToneWAV(25)); r.code != http.StatusCreated {
		t.Fatalf("25 s shadowing: %d %s", r.code, r.body)
	}
	if n := he.scoreCalls.Load(); n != 2 {
		t.Fatalf("Azure calls = %d, want 2", n)
	}
	if n := he.speechUsed(uid); n != 2 {
		t.Fatalf("speech units = %d, want 2", n)
	}
}
