package handler

import (
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"path"
	"path/filepath"
	"strings"

	"github.com/google/uuid"
	"github.com/labstack/echo/v4"
	echomw "github.com/labstack/echo/v4/middleware"

	"englishapp/backend/internal/domain"
	"englishapp/backend/internal/i18n"
	"englishapp/backend/internal/middleware"
	"englishapp/backend/internal/repository"
	"englishapp/backend/internal/service"
)

// Listening lessons, dictation, text to speech and the word notebook (LISTEN-001).
type ListeningHandler struct {
	lessons     *service.LessonService
	notebook    *service.NotebookService
	tts         *service.TTSCache   // nil: no text to speech
	ttsMisses   middleware.Metering // tts_clips per plan (nil: no limit)
	audioPrefix string              // public URL prefix of the audio storage
}

// LimitTTSMisses limits how many new clips (Azure TTS cache misses) one learner may have made
// per day; cached clips never count. It is not the AI quota: listening and chunk practice
// play many clips and would use up the grading requests.
func (h *ListeningHandler) LimitTTSMisses(m middleware.Metering) { h.ttsMisses = m }

func NewListeningHandler(lessons *service.LessonService, notebook *service.NotebookService, tts *service.TTSCache, audioPrefix string) *ListeningHandler {
	return &ListeningHandler{lessons: lessons, notebook: notebook, tts: tts, audioPrefix: strings.TrimRight(audioPrefix, "/")}
}

func (h *ListeningHandler) Routes(api *echo.Group, mw RouteMiddleware) {
	l := api.Group("/lessons", mw.RequireAuth)
	l.GET("", h.List)
	l.POST("", h.Import, echomw.BodyLimit("32M"))
	l.POST("/generate", h.Generate, mw.Meter(service.MetricLessons))
	l.GET("/:id", h.Get)
	l.DELETE("/:id", h.Delete)
	l.POST("/:id/progress", h.Progress)
	l.POST("/:id/dictation", h.Dictation)
	api.GET("/tts", h.TTS, mw.RequireAuth)
	n := api.Group("/notebook", mw.RequireAuth)
	n.GET("", h.Notebook)
	n.POST("", h.Save, mw.Meter(service.MetricFeedback))
	n.GET("/:id/sentences", h.Sentences)
	n.POST("/:id/sentences", h.Grade, mw.Meter(service.MetricFeedback))
	n.POST("/sentences/:id/speak", h.Speak, mw.Meter(service.MetricSpeech))
}

func (h *ListeningHandler) audioURL(rel string) string {
	if rel == "" {
		return ""
	}
	return h.audioPrefix + "/" + filepath.ToSlash(rel)
}

// toLessonJSON: full adds the detail fields (one lesson), list rows leave them out.
func (h *ListeningHandler) toLessonJSON(l *domain.Lesson, full bool, uid uuid.UUID) lessonJSON {
	out := lessonJSON{
		ID: l.ID, Source: l.Source, Kind: l.Kind, Title: l.Title, Topic: l.Topic, Band: l.Band,
		DurationSec: l.DurationSec, Status: l.Status, Error: l.Error, Credit: l.Credit,
		Lines: l.Lines, CreatedAt: l.CreatedAt, Progress: toLessonProgressJSON(l.Progress),
		Mine:      service.CanDeleteLesson(l, uid),
		CanDelete: service.CanDeleteLesson(l, uid),
	}
	if full {
		segs := l.Segments
		if segs == nil {
			segs = []domain.Segment{}
		}
		phrases := l.Phrases
		if phrases == nil {
			phrases = []string{}
		}
		audioURL := h.audioURL(l.AudioPath)
		if l.AudioPath == "" {
			audioURL = l.AudioURL
		}
		out.lessonDetailJSON = &lessonDetailJSON{
			Segments: segs, Speakers: l.Speakers, Phrases: phrases, AudioURL: audioURL,
			VideoID: service.YouTubeID(l.VideoURL), SourceURL: l.SourceURL,
			Timed: len(l.Segments) > 0 && l.Segments[0].Start != nil,
		}
	}
	return out
}

// toLessonListJSON: GET /lessons.
func (h *ListeningHandler) toLessonListJSON(ls []*domain.Lesson, uid uuid.UUID, canGenerate bool) lessonListJSON {
	out := make([]lessonJSON, 0, len(ls))
	for _, l := range ls {
		out = append(out, h.toLessonJSON(l, false, uid))
	}
	return lessonListJSON{Lessons: out, CanGenerate: canGenerate}
}

func (h *ListeningHandler) lessonErr(c echo.Context, err error, what string) error {
	lang := middleware.RequestLang(c)
	switch {
	case errors.Is(err, repository.ErrNotFound):
		return echo.NewHTTPError(http.StatusNotFound, "lesson not found")
	case errors.Is(err, service.ErrLessonInput):
		return echo.NewHTTPError(http.StatusBadRequest, i18n.T(lang, i18n.MsgLessonInvalid))
	case errors.Is(err, service.ErrLessonBusy):
		return echo.NewHTTPError(http.StatusConflict, i18n.T(lang, i18n.MsgLessonBusy))
	case errors.Is(err, service.ErrLessonNoMaker):
		return echo.NewHTTPError(http.StatusServiceUnavailable, i18n.T(lang, i18n.MsgLessonOff)).SetInternal(err)
	}
	log.Printf("lessons: %s: %v", what, err)
	return echo.NewHTTPError(http.StatusInternalServerError, "failed to "+what).SetInternal(err)
}

func idParam(c echo.Context) (uuid.UUID, uuid.UUID, error) {
	uid, err := requireUserID(c)
	if err != nil {
		return uuid.Nil, uuid.Nil, err
	}
	id, err := uuid.Parse(c.Param("id"))
	if err != nil {
		return uuid.Nil, uuid.Nil, echo.NewHTTPError(http.StatusBadRequest, "invalid id")
	}
	return uid, id, nil
}

// List returns the lessons of one source (?source=ai|voa|mine).
func (h *ListeningHandler) List(c echo.Context) error {
	uid, err := requireUserID(c)
	if err != nil {
		return err
	}
	ls, err := h.lessons.List(c.Request().Context(), uid, c.QueryParam("source"))
	if err != nil {
		return h.lessonErr(c, err, "load lessons")
	}
	return c.JSON(http.StatusOK, h.toLessonListJSON(ls, uid, h.lessons.CanGenerate()))
}

func (h *ListeningHandler) Get(c echo.Context) error {
	uid, id, err := idParam(c)
	if err != nil {
		return err
	}
	l, err := h.lessons.Get(c.Request().Context(), uid, id)
	if err != nil {
		return h.lessonErr(c, err, "load the lesson")
	}
	return c.JSON(http.StatusOK, h.toLessonJSON(l, true, uid))
}

type generateRequest struct {
	Kind  string  `json:"kind"`
	Topic string  `json:"topic"`
	Band  float32 `json:"band"`
}

func (h *ListeningHandler) Generate(c echo.Context) error {
	uid, err := requireUserID(c)
	if err != nil {
		return err
	}
	var req generateRequest
	if err := c.Bind(&req); err != nil {
		return echo.NewHTTPError(http.StatusBadRequest, "invalid request")
	}
	l, err := h.lessons.Generate(c.Request().Context(), uid, service.GenerateInput{Kind: req.Kind, Topic: req.Topic, Band: req.Band})
	if err != nil {
		return h.lessonErr(c, err, "make the lesson")
	}
	return c.JSON(http.StatusAccepted, h.toLessonJSON(l, false, uid))
}

// Import adds a VOA or own lesson: JSON, or multipart with an "audio" file.
func (h *ListeningHandler) Import(c echo.Context) error {
	uid, err := requireUserID(c)
	if err != nil {
		return err
	}
	in := service.ImportInput{
		Source: c.FormValue("source"), Kind: c.FormValue("kind"), Title: c.FormValue("title"),
		Transcript: c.FormValue("transcript"), AudioURL: c.FormValue("audioUrl"), VideoURL: c.FormValue("videoUrl"),
		SourceURL: c.FormValue("sourceUrl"),
	}
	if strings.HasPrefix(c.Request().Header.Get(echo.HeaderContentType), echo.MIMEApplicationJSON) {
		var req struct {
			Source, Kind, Title, Transcript, AudioURL, VideoURL, SourceURL string
		}
		if err := c.Bind(&req); err != nil {
			return echo.NewHTTPError(http.StatusBadRequest, "invalid request")
		}
		in = service.ImportInput{Source: req.Source, Kind: req.Kind, Title: req.Title, Transcript: req.Transcript, AudioURL: req.AudioURL, VideoURL: req.VideoURL, SourceURL: req.SourceURL}
	} else if fh, err := c.FormFile("audio"); err == nil {
		f, err := fh.Open()
		if err != nil {
			return echo.NewHTTPError(http.StatusBadRequest, "cannot read audio file")
		}
		defer f.Close()
		if in.Audio, err = io.ReadAll(io.LimitReader(f, 30<<20+1)); err != nil {
			return echo.NewHTTPError(http.StatusBadRequest, "cannot read audio file")
		}
		in.AudioExt = strings.ToLower(path.Ext(fh.Filename))
	}
	l, err := h.lessons.Import(c.Request().Context(), uid, in)
	if err != nil {
		return h.lessonErr(c, err, "add the lesson")
	}
	return c.JSON(http.StatusCreated, h.toLessonJSON(l, true, uid))
}

func (h *ListeningHandler) Delete(c echo.Context) error {
	uid, id, err := idParam(c)
	if err != nil {
		return err
	}
	if err := h.lessons.Delete(c.Request().Context(), uid, id); err != nil {
		return h.lessonErr(c, err, "delete the lesson")
	}
	return c.NoContent(http.StatusNoContent)
}

func (h *ListeningHandler) Progress(c echo.Context) error {
	uid, id, err := idParam(c)
	if err != nil {
		return err
	}
	var req struct {
		PositionSec float32 `json:"positionSec"`
	}
	if err := c.Bind(&req); err != nil {
		return echo.NewHTTPError(http.StatusBadRequest, "invalid request")
	}
	if err := h.lessons.SaveProgress(c.Request().Context(), uid, id, req.PositionSec); err != nil {
		return h.lessonErr(c, err, "save progress")
	}
	return c.NoContent(http.StatusNoContent)
}

type dictationRequest struct {
	Segment     int     `json:"segment"`
	Typed       string  `json:"typed"`
	Accuracy    float32 `json:"accuracy"`
	Done        bool    `json:"done"`
	RunAccuracy float32 `json:"runAccuracy"`
	Lines       int     `json:"lines"`
}

func (h *ListeningHandler) Dictation(c echo.Context) error {
	uid, id, err := idParam(c)
	if err != nil {
		return err
	}
	var req dictationRequest
	if err := c.Bind(&req); err != nil {
		return echo.NewHTTPError(http.StatusBadRequest, "invalid request")
	}
	if err := h.lessons.Dictation(c.Request().Context(), uid, id, req.Segment, req.Typed, req.Accuracy, req.Done, req.RunAccuracy, req.Lines); err != nil {
		return h.lessonErr(c, err, "save the dictation")
	}
	return c.NoContent(http.StatusNoContent)
}

var ttsVoices = func() map[string]bool {
	m := map[string]bool{}
	for _, v := range append(append([]string{}, service.TTSVoicesFemale...), service.TTSVoicesMale...) {
		m[v] = true
	}
	return m
}()

// TTS returns an MP3 of ?text= (?slow=1 at 75 % speed, ?voice= one of the lesson voices).
func (h *ListeningHandler) TTS(c echo.Context) error {
	if h.tts == nil {
		return echo.NewHTTPError(http.StatusServiceUnavailable, i18n.T(middleware.RequestLang(c), i18n.MsgLessonOff))
	}
	voice := c.QueryParam("voice")
	if voice != "" && !ttsVoices[voice] {
		return echo.NewHTTPError(http.StatusBadRequest, "unknown voice")
	}
	text, slow := c.QueryParam("text"), c.QueryParam("slow") == "1"
	cached, err := h.tts.Cached(text, voice, slow)
	if err != nil {
		return echo.NewHTTPError(http.StatusBadRequest, err.Error())
	}
	var reserved *service.Reservation // the tts_clips unit this miss took
	if !cached {
		// A cache miss is a paid Azure call: count it against the learner's daily TTS limit.
		uid, err := requireUserID(c)
		if err != nil {
			return err
		}
		if h.ttsMisses != nil {
			r, err := h.ttsMisses.Reserve(c.Request().Context(), uid, service.MetricTTS)
			var qe *service.QuotaError
			if errors.As(err, &qe) {
				// Same text as before (the app falls back to the browser voice) + the code.
				resp := middleware.QuotaErrorResponse(c, h.ttsMisses, uid, qe)
				body := resp.Message.(middleware.QuotaBody)
				body.Message = fmt.Sprintf(i18n.T(middleware.RequestLang(c), i18n.MsgTTSDailyLimit), qe.Limit)
				resp.Message = body
				return resp
			}
			if err != nil {
				return middleware.ReserveErrorResponse(c, h.ttsMisses, uid, err)
			}
			reserved = r
		}
	}
	rel, err := h.tts.Path(c.Request().Context(), text, voice, slow)
	if err != nil {
		// Give the clip back when Azure was not billed: a text refused before the call, or a
		// typed provider failure (not a client that went away after Azure answered).
		if reserved != nil && (errors.Is(err, service.ErrTTSText) || service.IsUpstreamFailure(c.Request().Context(), err)) {
			h.ttsMisses.Release(c.Request().Context(), reserved)
		}
		if errors.Is(err, service.ErrTTSText) {
			return echo.NewHTTPError(http.StatusBadRequest, err.Error())
		}
		log.Printf("tts: %v", err)
		return echo.NewHTTPError(http.StatusBadGateway, "text to speech failed").SetInternal(err)
	}
	if reserved != nil {
		h.ttsMisses.RecordUsage(c.Request().Context(), reserved.UserID, service.MetricTTS,
			service.UsageUnits{Provider: "azure_tts", Unit: "chars", Units: float64(len([]rune(text)))}, "")
	}
	c.Response().Header().Set("Cache-Control", "private, max-age=31536000, immutable")
	return c.File(h.tts.Full(rel))
}

// ---------- notebook ----------

func (h *ListeningHandler) notebookErr(c echo.Context, err error, what string) error {
	lang := middleware.RequestLang(c)
	switch {
	case errors.Is(err, repository.ErrNotFound):
		return echo.NewHTTPError(http.StatusNotFound, "not found")
	case errors.Is(err, service.ErrNotebookInput):
		if errors.Is(err, service.ErrSentenceInput) {
			return echo.NewHTTPError(http.StatusBadRequest, i18n.T(lang, i18n.MsgSentenceInvalid))
		}
		return echo.NewHTTPError(http.StatusBadRequest, i18n.T(lang, i18n.MsgSavedInvalid))
	case errors.Is(err, service.ErrLessonNoMaker):
		return echo.NewHTTPError(http.StatusServiceUnavailable, i18n.T(lang, i18n.MsgLessonOff)).SetInternal(err)
	}
	var noSpeech *service.NoSpeechError
	if errors.As(err, &noSpeech) {
		return echo.NewHTTPError(http.StatusUnprocessableEntity, i18n.T(lang, i18n.MsgNoSpeech))
	}
	if r := audioTooLong(c, lang, err); r != nil {
		return r
	}
	log.Printf("notebook: %s: %v", what, err)
	if errors.Is(err, service.ErrSentenceGrading) {
		return echo.NewHTTPError(http.StatusBadGateway, i18n.T(lang, i18n.MsgLLMFailed)).SetInternal(err)
	}
	return echo.NewHTTPError(http.StatusInternalServerError, "failed to "+what).SetInternal(err)
}

func (h *ListeningHandler) Notebook(c echo.Context) error {
	uid, err := requireUserID(c)
	if err != nil {
		return err
	}
	cards, err := h.notebook.List(c.Request().Context(), uid, middleware.RequestLang(c))
	if err != nil {
		return h.notebookErr(c, err, "load the notebook")
	}
	return c.JSON(http.StatusOK, toNotebookJSON(cards))
}

type saveRequest struct {
	Text     string     `json:"text"`
	Context  string     `json:"context"`
	LessonID *uuid.UUID `json:"lessonId"`
}

func (h *ListeningHandler) Save(c echo.Context) error {
	uid, err := requireUserID(c)
	if err != nil {
		return err
	}
	var req saveRequest
	if err := c.Bind(&req); err != nil {
		return echo.NewHTTPError(http.StatusBadRequest, "invalid request")
	}
	card, lookedUp, err := h.notebook.Save(c.Request().Context(), uid, middleware.RequestLang(c), service.SaveInput{Text: req.Text, Context: req.Context, LessonID: req.LessonID})
	if err != nil {
		return h.notebookErr(c, err, "save the word")
	}
	return c.JSON(http.StatusOK, notebookSaveJSON{Card: toNotebookCardJSON(card), LookedUp: lookedUp})
}

func (h *ListeningHandler) Sentences(c echo.Context) error {
	uid, id, err := idParam(c)
	if err != nil {
		return err
	}
	ss, err := h.notebook.Sentences(c.Request().Context(), uid, id)
	if err != nil {
		return h.notebookErr(c, err, "load sentences")
	}
	return c.JSON(http.StatusOK, toSentencesJSON(ss))
}

func (h *ListeningHandler) Grade(c echo.Context) error {
	uid, id, err := idParam(c)
	if err != nil {
		return err
	}
	var req struct {
		Text string `json:"text"`
	}
	if err := c.Bind(&req); err != nil {
		return echo.NewHTTPError(http.StatusBadRequest, "invalid request")
	}
	s, err := h.notebook.GradeSentence(c.Request().Context(), uid, id, middleware.RequestLang(c), req.Text)
	if err != nil {
		return h.notebookErr(c, err, "grade the sentence")
	}
	return c.JSON(http.StatusOK, toSentenceJSON(s))
}

func (h *ListeningHandler) Speak(c echo.Context) error {
	uid, id, err := idParam(c)
	if err != nil {
		return err
	}
	fh, err := c.FormFile("audio")
	if err != nil {
		return echo.NewHTTPError(http.StatusBadRequest, "missing audio file")
	}
	if fh.Size > maxAudioUploadBytes {
		return echo.NewHTTPError(http.StatusRequestEntityTooLarge, "audio file too large")
	}
	f, err := fh.Open()
	if err != nil {
		return echo.NewHTTPError(http.StatusBadRequest, "cannot read audio file")
	}
	defer f.Close()
	wav, err := io.ReadAll(f)
	if err != nil {
		return echo.NewHTTPError(http.StatusBadRequest, "cannot read audio file")
	}
	res, err := h.notebook.Speak(c.Request().Context(), uid, id, wav)
	if err != nil {
		return h.notebookErr(c, err, "score the sentence")
	}
	return c.JSON(http.StatusOK, toSpeakJSON(res))
}
