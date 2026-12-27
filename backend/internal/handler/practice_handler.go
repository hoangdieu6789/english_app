package handler

import (
	"errors"
	"log"
	"net/http"

	"github.com/labstack/echo/v4"

	"englishapp/backend/internal/i18n"
	"englishapp/backend/internal/middleware"
	"englishapp/backend/internal/service"
)

type PracticeHandler struct {
	svc *service.PracticeSentenceService
}

func NewPracticeHandler(svc *service.PracticeSentenceService) *PracticeHandler {
	return &PracticeHandler{svc: svc}
}

func (h *PracticeHandler) Routes(api *echo.Group, mw RouteMiddleware) {
	practice := api.Group("/practice")
	practice.GET("/sentence", h.NextSentence, mw.RequireAuth)
}

func (h *PracticeHandler) NextSentence(c echo.Context) error {
	userID, err := requireUserID(c)
	if err != nil {
		return err
	}

	lang := middleware.RequestLang(c)
	sentence, err := h.svc.NextSentence(c.Request().Context(), userID, lang)
	if errors.Is(err, service.ErrSentenceAIBusy) {
		return echo.NewHTTPError(http.StatusServiceUnavailable, i18n.T(lang, i18n.MsgSentenceBusy)).SetInternal(err)
	}
	if err != nil {
		log.Printf("practice sentence: %v", err)
		return echo.NewHTTPError(http.StatusInternalServerError, "failed to generate sentence").SetInternal(err)
	}

	return c.JSON(http.StatusOK, map[string]any{
		"id":       sentence.ID,
		"text":     sentence.Text,
		"phonetic": sentence.Phonetic,
		"gloss":    sentence.Gloss,
	})
}
