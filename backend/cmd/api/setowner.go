package main

import (
	"context"
	"errors"
	"fmt"
	"io"
	"strings"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"englishapp/backend/internal/repository"
	"englishapp/backend/internal/service"
	"englishapp/backend/pkg/config"
)

// Owner bootstrap (SUB-001 P1): `api set-owner <email>` makes an existing account the owner,
// once. It is a one-off command, not an env var read at every start: it needs shell access
// to the API container (kubectl exec / docker compose exec), it cannot be triggered by
// whoever registers an e-mail first, and nothing stays in the config afterwards.
//
//	kubectl -n english-app exec deploy/english-api -- ./api set-owner you@example.com
//	docker compose exec api ./api set-owner you@example.com
//
// Idempotent (already the owner: nothing changes), never demotes anyone, refuses when
// another account is already the owner or the account is disabled; the change is written to
// the audit log (action owner.bootstrap, no actor).

const setOwnerUsage = "usage: api set-owner <email>"

// runCommand runs a one-off command named in args (os.Args[1:]); handled=false when args
// name none (start the API server).
func runCommand(args []string, out io.Writer) (handled bool, err error) {
	if len(args) > 0 && args[0] == "grant-founding" {
		return true, runGrantFounding(args[1:], out)
	}
	if len(args) == 0 || args[0] != "set-owner" {
		return false, nil
	}
	if len(args) != 2 || !strings.Contains(args[1], "@") {
		return true, errors.New(setOwnerUsage)
	}
	cfg := config.Load()
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	pool, err := pgxpool.New(ctx, cfg.DatabaseURL)
	if err != nil {
		return true, fmt.Errorf("connect db: %w", err)
	}
	defer pool.Close()
	return true, setOwner(ctx, pool, args[1], out)
}

func setOwner(ctx context.Context, pool *pgxpool.Pool, email string, out io.Writer) error {
	svc := service.NewAdminService(repository.NewAdminRepository(pool), repository.NewAdminTxRunner(pool), nil)
	changed, err := svc.SetOwner(ctx, email)
	switch {
	case errors.Is(err, service.ErrUserNotFound):
		return fmt.Errorf("no account with e-mail %s: sign up first, then run this again", service.NormalizeEmail(email))
	case err != nil:
		return err
	case changed:
		fmt.Fprintf(out, "%s is now the owner\n", service.NormalizeEmail(email))
	default:
		fmt.Fprintf(out, "%s is already the owner; nothing changed\n", service.NormalizeEmail(email))
	}
	return nil
}
