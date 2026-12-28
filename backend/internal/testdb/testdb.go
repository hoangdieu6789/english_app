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
//
// One database per test package: `go test ./...` runs the packages in parallel, and their
// job-style code under test (the payOS reconcile run, renewal reminders, the usage clean-up)
// works on every row, so packages sharing one database broke each other's tests. The first
// Pool call of a test binary drops and re-creates "<db>_t_<package>_<hash>" as a copy of the
// migrated TEST_DATABASE_URL database (CREATE DATABASE … TEMPLATE), and every test of the
// package uses it. The migrated database itself is only the template, never written by a
// test. The role needs CREATEDB (the postgres superuser in CI and Compose). TESTDB_SHARED=1
// turns this off (every package on TEST_DATABASE_URL itself).
package testdb

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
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

var (
	pkgOnce sync.Once
	pkgURL  string
	pkgErr  error
)

// URL returns the URL of this test package's database (see the package comment). Without
// TEST_DATABASE_URL the test is skipped, or fails when CI_REQUIRE_DB is set.
func URL(t testing.TB) string {
	t.Helper()
	base, reason, fail := lookup(os.Getenv)
	if base == "" {
		if fail {
			t.Fatal(reason)
		}
		t.Skip(reason)
		return ""
	}
	if v := os.Getenv("TESTDB_SHARED"); v != "" && v != "0" && v != "false" {
		return base
	}
	pkgOnce.Do(func() {
		wd, _ := os.Getwd()
		pkgURL, pkgErr = packageDatabase(context.Background(), base, wd)
	})
	if pkgErr != nil {
		t.Fatalf("testdb: per-package database: %v (set TESTDB_SHARED=1 to use TEST_DATABASE_URL directly)", pkgErr)
	}
	return pkgURL
}

// Pool opens a pool on this package's database (see URL), closed when the test ends.
func Pool(t testing.TB) *pgxpool.Pool {
	t.Helper()
	pool, err := pgxpool.New(context.Background(), URL(t))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	return pool
}

var nonWord = regexp.MustCompile(`[^a-z0-9]+`)

// packageDBName is "<base>_t_<dir>_<hash of the package dir>", at most 63 bytes.
func packageDBName(base, dir string) string {
	sum := sha256.Sum256([]byte(dir))
	leaf := nonWord.ReplaceAllString(strings.ToLower(filepath.Base(dir)), "")
	if len(leaf) > 16 {
		leaf = leaf[:16]
	}
	suffix := "_t_" + leaf + "_" + hex.EncodeToString(sum[:4])
	if len(base)+len(suffix) > 63 {
		base = base[:63-len(suffix)]
	}
	return base + suffix
}

// packageDatabase re-creates this package's database from the migrated one and returns its
// URL. Creation is serialized across packages with an advisory lock; a template that is busy
// for a moment is retried.
func packageDatabase(ctx context.Context, baseURL, dir string) (string, error) {
	u, err := url.Parse(baseURL)
	if err != nil {
		return "", err
	}
	base := strings.TrimPrefix(u.Path, "/")
	if base == "" {
		return "", errors.New("TEST_DATABASE_URL has no database name")
	}
	name := packageDBName(base, dir)
	// The maintenance connection must not be on the template database (CREATE DATABASE …
	// TEMPLATE refuses while anyone is connected to it).
	maint := *u
	maint.Path = "/postgres"
	if base == "postgres" {
		maint.Path = "/template1"
	}
	cctx, cancel := context.WithTimeout(ctx, 2*time.Minute)
	defer cancel()
	conn, err := pgx.Connect(cctx, maint.String())
	if err != nil {
		return "", fmt.Errorf("connect %s: %w", maint.Path, err)
	}
	defer conn.Close(context.Background())
	if _, err := conn.Exec(cctx, `SELECT pg_advisory_lock(hashtext('speakup-testdb-create'))`); err != nil {
		return "", err
	}
	defer func() {
		_, _ = conn.Exec(context.Background(), `SELECT pg_advisory_unlock(hashtext('speakup-testdb-create'))`)
	}()
	q := pgx.Identifier{name}.Sanitize()
	if _, err := conn.Exec(cctx, `DROP DATABASE IF EXISTS `+q+` WITH (FORCE)`); err != nil {
		return "", fmt.Errorf("drop %s: %w", name, err)
	}
	for attempt := 0; ; attempt++ {
		_, err = conn.Exec(cctx, `CREATE DATABASE `+q+` TEMPLATE `+pgx.Identifier{base}.Sanitize())
		var pe *pgconn.PgError
		// 55006 object_in_use: someone is connected to the template right now.
		if err == nil || !errors.As(err, &pe) || pe.Code != "55006" || attempt >= 40 {
			break
		}
		time.Sleep(250 * time.Millisecond)
	}
	if err != nil {
		return "", fmt.Errorf("create %s from %s: %w", name, base, err)
	}
	out := *u
	out.Path = "/" + name
	return out.String(), nil
}
