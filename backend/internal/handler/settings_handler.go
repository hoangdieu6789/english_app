package handler

import (
	"errors"
	"log"
	"net/http"

	"github.com/labstack/echo/v4"

	"englishapp/backend/internal/i18n"
	"englishapp/backend/internal/service"
)

// SettingsHandler holds the learner's settings: the band goals (GET/PUT /goals), the language,
// the daily goal and the sample voice (PUT /settings/*). GET /auth/me returns them too.
type SettingsHandler struct {
	goals  *service.DailyGoalService
	voices *service.SampleVoiceService
	vocab  *service.VocabService // band goals and language
}

func NewSettingsHandler(goals *service.DailyGoalService, voices *service.SampleVoiceService, vocab *service.VocabService) *SettingsHandler {
	return &SettingsHandler{goals: goals, voices: voices, vocab: vocab}
}

func (h *SettingsHandler) Routes(api *echo.Group, mw RouteMiddleware) {
	api.GET("/goals", h.Goals, mw.RequireAuth)
	api.PUT("/goals", h.SetGoals, mw.RequireAuth)
	api.PUT("/settings/lang", h.SetLang, mw.RequireAuth)
	api.PUT("/settings/daily-goal", h.SetDailyGoal, mw.RequireAuth)
	api.PUT("/settings/sample-voice", h.SetSampleVoice, mw.RequireAuth)
}

// SetDailyGoal saves the daily goal: {"dailyGoal": 5-50} (recorded answers per day). It
// answers {"dailyGoal": n}; GET /auth/me returns it too.
func (h *SettingsHandler) SetDailyGoal(c echo.Context) error {
	uid, err := requireUserID(c)
	if err != nil {
		return err
	}
	var req struct {
		DailyGoal int `json:"dailyGoal"`
	}
	if err := c.Bind(&req); err != nil {
		return echo.NewHTTPError(http.StatusBadRequest, "invalid request body")
	}
	if err := h.goals.Set(c.Request().Context(), uid, req.DailyGoal); err != nil {
		if errors.Is(err, service.ErrInvalidDailyGoal) {
			return echo.NewHTTPError(http.StatusBadRequest, err.Error())
		}
		return echo.NewHTTPError(http.StatusInternalServerError, "failed to save daily goal").SetInternal(err)
	}
	return c.JSON(http.StatusOK, map[string]any{"dailyGoal": req.DailyGoal})
}

// SetSampleVoice saves the voice for sample sentences: {"sampleVoice": one of
// service.SampleVoices}. An unknown voice is a 400. It answers {"sampleVoice": v}; GET
// /auth/me returns it too.
func (h *SettingsHandler) SetSampleVoice(c echo.Context) error {
	uid, err := requireUserID(c)
	if err != nil {
		return err
	}
	var req struct {
		SampleVoice string `json:"sampleVoice"`
	}
	if err := c.Bind(&req); err != nil {
		return echo.NewHTTPError(http.StatusBadRequest, "invalid request body")
	}
	if !service.ValidSampleVoice(req.SampleVoice) {
		return echo.NewHTTPError(http.StatusBadRequest, service.ErrInvalidSampleVoice.Error())
	}
	if err := h.voices.Set(c.Request().Context(), uid, req.SampleVoice); err != nil {
		if errors.Is(err, service.ErrInvalidSampleVoice) {
			return echo.NewHTTPError(http.StatusBadRequest, err.Error())
		}
		return echo.NewHTTPError(http.StatusInternalServerError, "failed to save sample voice").SetInternal(err)
	}
	return c.JSON(http.StatusOK, map[string]any{"sampleVoice": req.SampleVoice})
}

func goalsJSON(g *service.Goals) map[string]any {
	return map[string]any{
		"measuredBand": g.MeasuredBand,
		"selfBand":     g.SelfBand,
		"targetBand":   g.TargetBand,
		"lang":         g.Lang,
		"currentBand":  g.CurrentBand,
		"bandFrom":     g.BandFrom,
		"bandTo":       g.BandTo,
		"remaining":    g.Remaining,
	}
}

// Goals returns the learner's bands and the band range of new words.
func (h *SettingsHandler) Goals(c echo.Context) error {
	uid, err := requireUserID(c)
	if err != nil {
		return err
	}
	g, err := h.vocab.Goals(c.Request().Context(), uid)
	if err != nil {
		log.Printf("goals: %v", err)
		return echo.NewHTTPError(http.StatusInternalServerError, "failed to load goals").SetInternal(err)
	}
	return c.JSON(http.StatusOK, goalsJSON(g))
}

type goalsRequest struct {
	SelfBand   *float32 `json:"selfBand"`
	TargetBand *float32 `json:"targetBand"`
}

// SetGoals saves the self-estimated and target bands (null clears one).
func (h *SettingsHandler) SetGoals(c echo.Context) error {
	uid, err := requireUserID(c)
	if err != nil {
		return err
	}
	var req goalsRequest
	if err := c.Bind(&req); err != nil {
		return echo.NewHTTPError(http.StatusBadRequest, "invalid request body")
	}
	ctx := c.Request().Context()
	if err := h.vocab.SetGoals(ctx, uid, req.SelfBand, req.TargetBand); err != nil {
		if errors.Is(err, service.ErrInvalidBand) {
			return echo.NewHTTPError(http.StatusBadRequest, err.Error())
		}
		return echo.NewHTTPError(http.StatusInternalServerError, "failed to save goals").SetInternal(err)
	}
	g, err := h.vocab.Goals(ctx, uid)
	if err != nil {
		return echo.NewHTTPError(http.StatusInternalServerError, "failed to load goals").SetInternal(err)
	}
	return c.JSON(http.StatusOK, goalsJSON(g))
}

// SetLang saves the learner's language: {"lang": "<code>"} (internal/i18n).
func (h *SettingsHandler) SetLang(c echo.Context) error {
	uid, err := requireUserID(c)
	if err != nil {
		return err
	}
	var req struct {
		Lang string `json:"lang"`
	}
	if err := c.Bind(&req); err != nil {
		return echo.NewHTTPError(http.StatusBadRequest, "invalid request body")
	}
	if err := h.vocab.SetLang(c.Request().Context(), uid, req.Lang); err != nil {
		if errors.Is(err, service.ErrInvalidLang) {
			return echo.NewHTTPError(http.StatusBadRequest, err.Error())
		}
		return echo.NewHTTPError(http.StatusInternalServerError, "failed to save the setting").SetInternal(err)
	}
	return c.JSON(http.StatusOK, map[string]string{"lang": i18n.Normalize(req.Lang)})
}
