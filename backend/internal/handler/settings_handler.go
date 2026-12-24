package handler

import (
	"errors"
	"net/http"

	"github.com/labstack/echo/v4"

	"englishapp/backend/internal/middleware"
	"englishapp/backend/internal/service"
)

// SettingsHandler holds the learner settings that have no other home (the language is on
// PUT /settings/lang in review_handler.go, the band goal on PUT /goals).
type SettingsHandler struct {
	goals *service.DailyGoalService
}

func NewSettingsHandler(goals *service.DailyGoalService) *SettingsHandler {
	return &SettingsHandler{goals: goals}
}

func RegisterSettingsRoutes(api *echo.Group, h *SettingsHandler, jwtAuth *middleware.JWTAuth) {
	api.PUT("/settings/daily-goal", h.SetDailyGoal, jwtAuth.RequireAuth)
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
		return echo.NewHTTPError(http.StatusInternalServerError, "failed to save daily goal")
	}
	return c.JSON(http.StatusOK, map[string]any{"dailyGoal": req.DailyGoal})
}
