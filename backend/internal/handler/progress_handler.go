package handler

import (
	"net/http"
	"time"
	_ "time/tzdata" // the API image has no system zoneinfo

	"github.com/labstack/echo/v4"

	"englishapp/backend/internal/service"
)

const defaultProgressTZ = "Asia/Ho_Chi_Minh"

type ProgressHandler struct {
	svc   *service.ProgressService
	weeks *service.WeekCompareService
}

func NewProgressHandler(svc *service.ProgressService, weeks *service.WeekCompareService) *ProgressHandler {
	return &ProgressHandler{svc: svc, weeks: weeks}
}

func (h *ProgressHandler) Routes(api *echo.Group, mw RouteMiddleware) {
	api.GET("/progress/summary", h.Summary, mw.RequireAuth)
	api.GET("/progress/header", h.Header, mw.RequireAuth)
	api.GET("/progress/week", h.Week, mw.RequireAuth)
}

// progressTZ reads ?tz= (an IANA time zone, default Asia/Ho_Chi_Minh).
func progressTZ(c echo.Context) (string, *time.Location, error) {
	tz := c.QueryParam("tz")
	if tz == "" {
		tz = defaultProgressTZ
	}
	loc, err := time.LoadLocation(tz)
	if err != nil || tz == "Local" {
		return "", nil, echo.NewHTTPError(http.StatusBadRequest, "invalid tz")
	}
	return tz, loc, nil
}

// Week compares this week so far with the same span of last week (dashboard card).
// ?tz= as for Summary.
func (h *ProgressHandler) Week(c echo.Context) error {
	userID, err := requireUserID(c)
	if err != nil {
		return err
	}
	tz, loc, err := progressTZ(c)
	if err != nil {
		return err
	}
	w, err := h.weeks.Compare(c.Request().Context(), userID, loc)
	if err != nil {
		return echo.NewHTTPError(http.StatusInternalServerError, "failed to load progress").SetInternal(err)
	}
	return c.JSON(http.StatusOK, toWeekJSON(tz, w))
}

// Summary returns the learner's progress. ?tz= is an IANA time zone (default Asia/Ho_Chi_Minh)
// used for days, weeks and the streak.
func (h *ProgressHandler) Summary(c echo.Context) error {
	userID, err := requireUserID(c)
	if err != nil {
		return err
	}
	tz, loc, err := progressTZ(c)
	if err != nil {
		return err
	}
	sum, err := h.svc.Summary(c.Request().Context(), userID, loc)
	if err != nil {
		return echo.NewHTTPError(http.StatusInternalServerError, "failed to load progress").SetInternal(err)
	}
	return c.JSON(http.StatusOK, toProgressJSON(sum, tz))
}

// Header returns only the streak and the 30-day band of Summary (the app header on every
// page): the same numbers from two cheap queries. ?tz= as for Summary.
func (h *ProgressHandler) Header(c echo.Context) error {
	userID, err := requireUserID(c)
	if err != nil {
		return err
	}
	tz, loc, err := progressTZ(c)
	if err != nil {
		return err
	}
	head, err := h.svc.Header(c.Request().Context(), userID, loc)
	if err != nil {
		return echo.NewHTTPError(http.StatusInternalServerError, "failed to load progress").SetInternal(err)
	}
	return c.JSON(http.StatusOK, toProgressHeaderJSON(head, tz))
}
