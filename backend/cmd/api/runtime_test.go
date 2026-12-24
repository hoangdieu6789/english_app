package main

import (
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
)

func TestSetPoolDefaults(t *testing.T) {
	const base = "postgres://u:p@localhost:5432/db?sslmode=disable"
	cases := []struct {
		url               string
		maxConns, minConn int32
		idle              time.Duration
	}{
		{base, 10, 1, 5 * time.Minute},
		{base + "&pool_max_conns=3", 3, 1, 5 * time.Minute},
		{base + "&pool_min_conns=2&pool_max_conn_idle_time=1m", 10, 2, time.Minute},
		{"host=localhost dbname=db pool_max_conns=7", 7, 1, 5 * time.Minute},
	}
	for _, tc := range cases {
		c, err := pgxpool.ParseConfig(tc.url)
		if err != nil {
			t.Fatal(err)
		}
		setPoolDefaults(c, tc.url)
		if c.MaxConns != tc.maxConns || c.MinConns != tc.minConn || c.MaxConnIdleTime != tc.idle {
			t.Errorf("%s: got max %d min %d idle %s", tc.url, c.MaxConns, c.MinConns, c.MaxConnIdleTime)
		}
	}
}
