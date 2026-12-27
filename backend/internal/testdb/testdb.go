// Package testdb opens the Postgres of the DB integration tests (repository and service
// packages). The database must have every migration applied, e.g.:
//
//	docker run -d --rm --name pg -e POSTGRES_PASSWORD=pw -p 55439:5432 postgres:16-alpine
//	export TEST_DATABASE_URL='postgres://postgres:pw@localhost:55439/postgres?sslmode=disable'
//	go run -tags postgres github.com/golang-migrate/migrate/v4/cmd/migrate@v4.19.1 \
//	  -path db/migrations -database "$TEST_DATABASE_URL" up
//	CI_REQUIRE_DB=1 go test ./...
//
// (the same migrate version as Compose and Kubernetes; CI runs exactly these steps).
package testdb

import (
	"context"
	"os"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"
)

// lookup returns the database URL, or why there is none and whether that is a failure:
// with CI_REQUIRE_DB set (CI) a missing TEST_DATABASE_URL must fail the run instead of
// skipping the DB tests silently.
func lookup(getenv func(string) string) (url, reason string, fail bool) {
	if url = getenv("TEST_DATABASE_URL"); url != "" {
		return url, "", false
	}
	if v := getenv("CI_REQUIRE_DB"); v != "" && v != "0" && v != "false" {
		return "", "TEST_DATABASE_URL is not set but CI_REQUIRE_DB is: the DB tests must run here", true
	}
	return "", "TEST_DATABASE_URL not set", false
}

// URL returns TEST_DATABASE_URL. Without it the test is skipped, or fails when
// CI_REQUIRE_DB is set.
func URL(t testing.TB) string {
	t.Helper()
	url, reason, fail := lookup(os.Getenv)
	if url != "" {
		return url
	}
	if fail {
		t.Fatal(reason)
	}
	t.Skip(reason)
	return ""
}

// Pool opens a pool on TEST_DATABASE_URL (see URL), closed when the test ends.
func Pool(t testing.TB) *pgxpool.Pool {
	t.Helper()
	pool, err := pgxpool.New(context.Background(), URL(t))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	return pool
}
