package handler

import (
	"errors"
	"log"
	"net/http"

	"github.com/google/uuid"
	"github.com/labstack/echo/v4"

	"englishapp/backend/internal/repository"
	"englishapp/backend/internal/service"
)

type CoachHandler struct {
	svc *service.CoachService
}

func NewCoachHandler(svc *service.CoachService) *CoachHandler {
	return &CoachHandler{svc: svc}
}

func (h *CoachHandler) Routes(api *echo.Group, mw RouteMiddleware) {
	api.POST("/coach/sample", h.Sample, mw.RequireAuth, mw.Meter(service.MetricFeedback))
	api.POST("/pronunciation/attempts/:id/improve", h.Improve, mw.RequireAuth, mw.Meter(service.MetricFeedback))
}

const sampleRequestMsg = "taskType and question are required"

type sampleRequest struct {
	TaskType string `json:"taskType"`
	Question string `json:"question" validate:"required"` // the question, or the cue card text for Part 2
	Lang     string `json:"lang"`                         // language of the phrase meanings and tips (internal/i18n)
}

func coachError(err error) error {
	switch {
	case errors.Is(err, repository.ErrNotFound):
		return echo.NewHTTPError(http.StatusNotFound, "attempt not found")
	case errors.Is(err, service.ErrNotIELTSTask), errors.Is(err, service.ErrNoTranscript):
		return echo.NewHTTPError(http.StatusBadRequest, err.Error())
	case errors.Is(err, service.ErrCoachUnavailable):
		log.Printf("coach: %v", err)
		return echo.NewHTTPError(http.StatusServiceUnavailable, "AI is busy; try again in a few minutes").SetInternal(err)
	default:
		log.Printf("coach: %v", err)
		return echo.NewHTTPError(http.StatusInternalServerError, "failed to write the answer").SetInternal(err)
	}
}

// Sample returns a model answer at the learner's target band (cached and shared).
func (h *CoachHandler) Sample(c echo.Context) error {
	uid, err := requireUserID(c)
	if err != nil {
		return err
	}
	var req sampleRequest
	if err := bindValid(c, &req, sampleRequestMsg, sampleRequestMsg); err != nil {
		return err
	}
	out, err := h.svc.Sample(c.Request().Context(), uid, req.TaskType, req.Question, req.Lang)
	if err != nil {
		return coachError(err)
	}
	return c.JSON(http.StatusOK, out)
}

// Improve rewrites the learner's answer of an attempt at their target band.
func (h *CoachHandler) Improve(c echo.Context) error {
	uid, err := requireUserID(c)
	if err != nil {
		return err
	}
	id, err := uuid.Parse(c.Param("id"))
	if err != nil {
		return echo.NewHTTPError(http.StatusBadRequest, "invalid attempt id")
	}
	out, err := h.svc.Improve(c.Request().Context(), uid, id, c.QueryParam("lang"))
	if err != nil {
		return coachError(err)
	}
	return c.JSON(http.StatusOK, out)
}
