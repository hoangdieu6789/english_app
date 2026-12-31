package handler

import (
	"errors"
	"io"
	"log"
	"net/http"

	"github.com/google/uuid"
	"github.com/labstack/echo/v4"

	"englishapp/backend/internal/i18n"
	"englishapp/backend/internal/middleware"
	"englishapp/backend/internal/repository"
	"englishapp/backend/internal/service"
)

type ReviewHandler struct {
	svc   *service.ReviewService
	vocab *service.VocabService
}

func NewReviewHandler(svc *service.ReviewService, vocab *service.VocabService) *ReviewHandler {
	return &ReviewHandler{svc: svc, vocab: vocab}
}

func (h *ReviewHandler) Routes(api *echo.Group, mw RouteMiddleware) {
	r := api.Group("/review")
	r.GET("", h.Queue, mw.RequireAuth)
	r.GET("/count", h.Count, mw.RequireAuth)
	r.POST("/words/:id/attempt", h.Attempt, mw.RequireAuth, mw.Meter(service.MetricSpeech))
	r.POST("/words/:id/grade", h.Grade, mw.RequireAuth)
	r.DELETE("/words/:id", h.Remove, mw.RequireAuth)
	r.POST("/vocab", h.AddVocab, mw.RequireAuth, mw.Meter(service.MetricFeedback))
}

type gradeRequest struct {
	Quality int `json:"quality" validate:"min=0,max=5"` // 1 forgot, 3 hard, 4 good, 5 easy
}

const gradeRequestMsg = "quality must be 0-5"

// Grade schedules a vocab card from the learner's own rating.
func (h *ReviewHandler) Grade(c echo.Context) error {
	uid, id, err := h.wordID(c)
	if err != nil {
		return err
	}
	var req gradeRequest
	if err := bindValid(c, &req, gradeRequestMsg, gradeRequestMsg); err != nil {
		return err
	}
	w, err := h.svc.Grade(c.Request().Context(), uid, id, req.Quality, middleware.RequestLang(c))
	switch {
	case errors.Is(err, repository.ErrNotFound):
		return echo.NewHTTPError(http.StatusNotFound, "word not found")
	case errors.Is(err, service.ErrNotVocabCard):
		return echo.NewHTTPError(http.StatusBadRequest, err.Error())
	case err != nil:
		log.Printf("review grade: %v", err)
		return echo.NewHTTPError(http.StatusInternalServerError, "failed to save the rating").SetInternal(err)
	}
	return c.JSON(http.StatusOK, toReviewWordJSON(w))
}

type addVocabRequest struct {
	Count int `json:"count"`
}

// AddVocab adds new words for the learner's band range as review cards.
func (h *ReviewHandler) AddVocab(c echo.Context) error {
	uid, err := requireUserID(c)
	if err != nil {
		return err
	}
	var req addVocabRequest
	_ = c.Bind(&req)
	lang := middleware.RequestLang(c)
	words, err := h.vocab.AddNewWords(c.Request().Context(), uid, lang, req.Count)
	switch {
	case errors.Is(err, service.ErrNoWordsLeft):
		return echo.NewHTTPError(http.StatusConflict, i18n.T(lang, i18n.MsgNoWordsLeft))
	case errors.Is(err, service.ErrVocabUnenriched):
		return echo.NewHTTPError(http.StatusServiceUnavailable, i18n.T(lang, i18n.MsgVocabUnenriched)).SetInternal(err)
	case err != nil:
		log.Printf("add vocab: %v", err)
		return echo.NewHTTPError(http.StatusInternalServerError, "failed to add new words").SetInternal(err)
	}
	return c.JSON(http.StatusCreated, toAddVocabJSON(words))
}

// Queue returns the words due now (up to 20), the next ones and the counts.
func (h *ReviewHandler) Queue(c echo.Context) error {
	uid, err := requireUserID(c)
	if err != nil {
		return err
	}
	ctx, lang := c.Request().Context(), middleware.RequestLang(c)
	// Cards added in another language get their meaning in this one first (one LLM call,
	// only after a language change).
	if err := h.vocab.TranslateCards(ctx, uid, lang, 20); err != nil {
		log.Printf("review queue: translate cards: %v", err)
	}
	q, err := h.svc.Queue(ctx, uid, lang)
	if err != nil {
		log.Printf("review queue: %v", err)
		return echo.NewHTTPError(http.StatusInternalServerError, "failed to load review words").SetInternal(err)
	}
	return c.JSON(http.StatusOK, toReviewQueueJSON(q))
}

// Count returns only the number of due cards (the header badge): one COUNT query, no card
// rows and no meaning translation.
func (h *ReviewHandler) Count(c echo.Context) error {
	uid, err := requireUserID(c)
	if err != nil {
		return err
	}
	n, err := h.svc.DueCount(c.Request().Context(), uid)
	if err != nil {
		return echo.NewHTTPError(http.StatusInternalServerError, "failed to load review words").SetInternal(err)
	}
	return c.JSON(http.StatusOK, reviewCountJSON{DueCount: n})
}

func (h *ReviewHandler) wordID(c echo.Context) (uuid.UUID, uuid.UUID, error) {
	uid, err := requireUserID(c)
	if err != nil {
		return uuid.UUID{}, uuid.UUID{}, err
	}
	id, err := uuid.Parse(c.Param("id"))
	if err != nil {
		return uuid.UUID{}, uuid.UUID{}, echo.NewHTTPError(http.StatusBadRequest, "invalid word id")
	}
	return uid, id, nil
}

// Attempt scores one recording of the word (multipart "audio", WAV) and reschedules it.
func (h *ReviewHandler) Attempt(c echo.Context) error {
	uid, id, err := h.wordID(c)
	if err != nil {
		return err
	}
	fileHeader, err := c.FormFile("audio")
	if err != nil {
		return echo.NewHTTPError(http.StatusBadRequest, "missing audio file")
	}
	if fileHeader.Size > maxAudioUploadBytes {
		return echo.NewHTTPError(http.StatusRequestEntityTooLarge, "audio file too large")
	}
	file, err := fileHeader.Open()
	if err != nil {
		return echo.NewHTTPError(http.StatusBadRequest, "cannot read audio file")
	}
	defer file.Close()
	audio, err := io.ReadAll(file)
	if err != nil {
		return echo.NewHTTPError(http.StatusInternalServerError, "failed to read audio file").SetInternal(err)
	}

	lang := middleware.RequestLang(c)
	res, err := h.svc.Review(c.Request().Context(), uid, id, audio, lang)
	if err != nil {
		if errors.Is(err, repository.ErrNotFound) {
			return echo.NewHTTPError(http.StatusNotFound, "word not found")
		}
		if r := audioTooLong(c, lang, err); r != nil {
			return r
		}
		var noSpeech *service.NoSpeechError
		if errors.As(err, &noSpeech) {
			return echo.NewHTTPError(http.StatusUnprocessableEntity, i18n.T(lang, i18n.MsgNoSpeech))
		}
		log.Printf("review attempt: user=%s word=%s: %v", uid, id, err)
		return echo.NewHTTPError(http.StatusInternalServerError, i18n.T(lang, i18n.MsgScoringFailed)).SetInternal(err)
	}
	return c.JSON(http.StatusOK, toReviewAttemptJSON(res))
}

// Remove takes a word off the review list.
func (h *ReviewHandler) Remove(c echo.Context) error {
	uid, id, err := h.wordID(c)
	if err != nil {
		return err
	}
	ok, err := h.svc.Remove(c.Request().Context(), uid, id)
	if err != nil {
		return echo.NewHTTPError(http.StatusInternalServerError, "failed to remove word").SetInternal(err)
	}
	if !ok {
		return echo.NewHTTPError(http.StatusNotFound, "word not found")
	}
	return c.NoContent(http.StatusNoContent)
}
