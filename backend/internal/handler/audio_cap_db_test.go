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

// Review r1: a homework word over the cap (/pronunciation/word with assignmentId) gives back
// BOTH the homework try and the class-pool unit, and never reaches Azure. That includes a
// header whose data size is 0 (streaming) with the long audio after it.
func TestDBAudioCapHomeworkWordGivesBackTryAndPoolUnit(t *testing.T) {
	he := newHomeworkEnv(t, 0)
	env := he.adminEnv
	_, owner := env.user("capowner", "owner")
	teacherID, teacher := env.user("capteacher", "learner")
	learnerID, learner := env.user("caplearner", "learner")
	env.makeTeacher(owner, teacherID)
	c := env.newClass(teacher, "Caps")
	env.expect(env.join(learner, *c.JoinCode), 200, "join")
	env.expect(env.do(http.MethodPost, "/api/admin/classes/"+c.ID+"/seats", owner, `{"source":"trial"}`), 201, "trial")
	w := env.newAssignment(teacher, c.ID, `{"kind":"word_list","words":["study","environment","protect","pollution","energy"]}`)
	fields := map[string]string{"word": "ignored", "assignmentId": w.Assignment.ID, "position": "1"}

	streaming := capToneWAV(12)
	binary.LittleEndian.PutUint32(streaming[40:], 0)
	before := env.ledger(c.ID, learnerID)
	calls := he.scoreCalls.Load()
	for name, wav := range map[string][]byte{"12 s word": capToneWAV(12), "data size 0 + 12 s": streaming} {
		r := env.rawAnswer(learner, "/api/pronunciation/word", "", fields, wav)
		if r.code != http.StatusBadRequest || !strings.Contains(r.body, "tối đa 8 giây") {
			t.Fatalf("%s: %d %s", name, r.code, r.body)
		}
		if got := env.ledger(c.ID, learnerID); got != before {
			t.Fatalf("%s: ledger moved: before %+v after %+v", name, before, got)
		}
	}
	if n := he.scoreCalls.Load(); n != calls {
		t.Fatalf("Azure called %d times for refused homework words", n-calls)
	}

	// The same item with a normal recording is billed: try and pool unit both counted.
	if r := env.rawAnswer(learner, "/api/pronunciation/word", "", fields, capToneWAV(2)); r.code != http.StatusOK {
		t.Fatalf("2 s homework word: %d %s", r.code, r.body)
	}
	after := env.ledger(c.ID, learnerID)
	if after.tries != before.tries+1 || after.poolSpeech != before.poolSpeech+1 {
		t.Fatalf("billed word: tries %d -> %d, pool %d -> %d", before.tries, after.tries, before.poolSpeech, after.poolSpeech)
	}
}
