package main

import (
	"strings"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
)

// defaultMemoryLimit is the soft Go memory limit when GOMEMLIMIT is not set: below the
// 512Mi pod limit, with room for memory the Go heap limit does not see well (goroutine
// stacks, OS buffers).
const defaultMemoryLimit = 400 << 20

// Pool defaults for one small API replica. pgxpool's own default MaxConns is
// max(4, CPUs), MinConns 0 and MaxConnIdleTime 30 min.
const (
	poolMaxConns        = 10
	poolMinConns        = 1
	poolMaxConnIdleTime = 5 * time.Minute
)

// setPoolDefaults sets the pool size and idle time unless the connection string already
// gives them (pool_max_conns, pool_min_conns, pool_max_conn_idle_time).
func setPoolDefaults(c *pgxpool.Config, connString string) {
	if !strings.Contains(connString, "pool_max_conns") {
		c.MaxConns = poolMaxConns
	}
	if !strings.Contains(connString, "pool_min_conns") {
		c.MinConns = poolMinConns
	}
	if !strings.Contains(connString, "pool_max_conn_idle_time") {
		c.MaxConnIdleTime = poolMaxConnIdleTime
	}
}
