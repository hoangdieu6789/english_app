package handler

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/labstack/echo/v4"

	"englishapp/backend/internal/domain"
	"englishapp/backend/internal/i18n"
	"englishapp/backend/internal/repository"
	"englishapp/backend/internal/service"
)

// The handlers map the service rules (CODE-09) to the same statuses and messages as before.

func errorBody(t *testing.T, e *echo.Echo, err error, lang string) (int, string) {
	t.Helper()
	req := httptest.NewRequest(http.MethodGet, "/", nil)
	req.Header.Set(i18n.Header, lang)
	rec := httptest.NewRecorder()
	e.HTTPErrorHandler(err, e.NewContext(req, rec))
	var body struct {
		Message string `json:"message"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &body)
	return rec.Code, body.Message
}

func TestNotebookErrMessages(t *testing.T) {
	e := echo.New()
	h := &ListeningHandler{}
	for _, lang := range []string{"vi", "en"} {
		cases := []struct {
			err  error
			code int
			msg  string
		}{
			{service.ErrSentenceInput, http.StatusBadRequest, i18n.T(lang, i18n.MsgSentenceInvalid)},
			{fmt.Errorf("%w: text", service.ErrNotebookInput), http.StatusBadRequest, i18n.T(lang, i18n.MsgSavedInvalid)},
			{fmt.Errorf("%w: %w", service.ErrSentenceGrading, errors.New("llm down")), http.StatusBadGateway, i18n.T(lang, i18n.MsgLLMFailed)},
			{repository.ErrNotFound, http.StatusNotFound, "not found"},
			{service.ErrLessonNoMaker, http.StatusServiceUnavailable, i18n.T(lang, i18n.MsgLessonOff)},
			{&service.NoSpeechError{Status: "NoMatch"}, http.StatusUnprocessableEntity, i18n.T(lang, i18n.MsgNoSpeech)},
			{errors.New("db down"), http.StatusInternalServerError, "failed to grade the sentence"},
		}
		for _, tc := range cases {
			req := httptest.NewRequest(http.MethodGet, "/", nil)
			req.Header.Set(i18n.Header, lang)
			c := e.NewContext(req, httptest.NewRecorder())
			code, msg := errorBody(t, e, h.notebookErr(c, tc.err, "grade the sentence"), lang)
			if code != tc.code || msg != tc.msg {
				t.Errorf("%s %v: got %d %q, want %d %q", lang, tc.err, code, msg, tc.code, tc.msg)
			}
		}
	}
}

// questionRepo is a QuestionSetRepository with fixed sets (only Get is used).
type questionRepo struct {
	repository.QuestionSetRepository
	sets map[uuid.UUID]domain.QuestionSet
	err  error
}

func (r questionRepo) Get(_ context.Context, id uuid.UUID) (*domain.QuestionSet, error) {
	if r.err != nil {
		return nil, r.err
	}
	if s, ok := r.sets[id]; ok {
		return &s, nil
	}
	return nil, nil
}

func TestQuestionSetIDMessages(t *testing.T) {
	part1, cue := uuid.New(), uuid.New()
	repo := questionRepo{sets: map[uuid.UUID]domain.QuestionSet{
		part1: {ID: part1, Kind: domain.QuestionKindPart1},
		cue:   {ID: cue, Kind: domain.QuestionKindCueCard},
	}}
	e := echo.New()
	call := func(repo questionRepo, raw, task string) (*uuid.UUID, int, string) {
		form := url.Values{"questionSetId": {raw}}
		req := httptest.NewRequest(http.MethodPost, "/", strings.NewReader(form.Encode()))
		req.Header.Set(echo.HeaderContentType, echo.MIMEApplicationForm)
		c := e.NewContext(req, httptest.NewRecorder())
		h := &PronunciationHandler{questions: service.NewIeltsQuestionService(repo, nil)}
		id, err := h.questionSetID(c, task)
		if err == nil {
			return id, 0, ""
		}
		code, msg := errorBody(t, e, err, "en")
		return id, code, msg
	}
	cases := []struct {
		repo questionRepo
		raw  string
		task string
		code int
		msg  string
	}{
		{repo, "", "part1", 0, ""},
		{repo, part1.String(), "part1", 0, ""},
		{repo, cue.String(), "part3", 0, ""},
		{repo, "nope", "part1", 400, "invalid questionSetId"},
		{repo, part1.String(), "shadowing", 400, "questionSetId needs taskType part1, part2 or part3"},
		{repo, cue.String(), "part1", 400, "unknown questionSetId for this taskType"},
		{repo, uuid.NewString(), "part2", 400, "unknown questionSetId for this taskType"},
		{questionRepo{err: errors.New("db down")}, part1.String(), "part1", 500, "failed to load question set"},
	}
	for _, tc := range cases {
		id, code, msg := call(tc.repo, tc.raw, tc.task)
		if code != tc.code || msg != tc.msg {
			t.Errorf("%q %s: got %d %q, want %d %q", tc.raw, tc.task, code, msg, tc.code, tc.msg)
		}
		if tc.code == 0 && tc.raw != "" && (id == nil || id.String() != tc.raw) {
			t.Errorf("%q %s: id %v", tc.raw, tc.task, id)
		}
	}
}
