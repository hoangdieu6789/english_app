package handler

import (
	"context"
	"log"
	"net/http"
	"time"

	"github.com/labstack/echo/v4"
)

// readyTimeout bounds the DB ping of /readyz (the kubelet probe itself times out after 1 s
// by default; a hung DB must not pile up probe requests).
const readyTimeout = 2 * time.Second

// Pinger is the database check of /readyz (*pgxpool.Pool).
type Pinger interface {
	Ping(ctx context.Context) error
}

// HealthHandler answers the readiness probe. Liveness (/healthz, main.go) does not touch
// the database: a DB outage must take the pod out of the Service, not restart it.
type HealthHandler struct {
	db Pinger // nil = never ready
}

func NewHealthHandler(db Pinger) *HealthHandler { return &HealthHandler{db: db} }

// Routes adds GET /readyz: no auth and no rate limit (probes and load balancers call it).
func (h *HealthHandler) Routes(e *echo.Echo) {
	e.GET("/readyz", h.Ready)
}

// Ready pings the database: 200 {"status":"ok"} or 503 {"status":"db unavailable"}. The
// cause is only logged, never sent.
func (h *HealthHandler) Ready(c echo.Context) error {
	if h.db == nil {
		return c.JSON(http.StatusServiceUnavailable, map[string]string{"status": "db unavailable"})
	}
	ctx, cancel := context.WithTimeout(c.Request().Context(), readyTimeout)
	defer cancel()
	if err := h.db.Ping(ctx); err != nil {
		log.Printf("readyz: db ping: %v", err)
		return c.JSON(http.StatusServiceUnavailable, map[string]string{"status": "db unavailable"})
	}
	return c.JSON(http.StatusOK, map[string]string{"status": "ok"})
}
