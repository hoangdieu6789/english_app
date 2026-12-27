package main

import (
	"context"
	"errors"
	"fmt"
	"io"
	"strconv"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"englishapp/backend/internal/repository"
	"englishapp/backend/internal/service"
	"englishapp/backend/pkg/config"
)

// Founding grant (SUB-001 P2, default answer 6): `api grant-founding [--days N] [--yes]`
// gives every enabled account without a founding grant N days of Premium (default 30;
// campaign "founding", which also opens the founding prices for 30 days). Without --yes it
// only lists who would get it (dry run). Idempotent: run it again and nobody gets a second
// grant. Each grant is one audited row (subscription.grant, no actor, via the CLI).
//
//	kubectl -n english-app exec deploy/english-api -- ./api grant-founding            # dry run
//	kubectl -n english-app exec deploy/english-api -- ./api grant-founding --yes      # grant
//
// NOT run by the build: David runs it once at the P2 launch.

const grantFoundingUsage = "usage: api grant-founding [--days N] [--yes]"

func runGrantFounding(args []string, out io.Writer) error {
	days, yes := 30, false
	for i := 0; i < len(args); i++ {
		switch args[i] {
		case "--yes":
			yes = true
		case "--days":
			if i+1 >= len(args) {
				return errors.New(grantFoundingUsage)
			}
			n, err := strconv.Atoi(args[i+1])
			if err != nil || n < 1 || n > 366 {
				return errors.New(grantFoundingUsage)
			}
			days = n
			i++
		default:
			return errors.New(grantFoundingUsage)
		}
	}
	cfg := config.Load()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Minute)
	defer cancel()
	pool, err := pgxpool.New(ctx, cfg.DatabaseURL)
	if err != nil {
		return fmt.Errorf("connect db: %w", err)
	}
	defer pool.Close()
	return grantFounding(ctx, pool, days, !yes, out)
}

func grantFounding(ctx context.Context, pool *pgxpool.Pool, days int, dryRun bool, out io.Writer) error {
	db := repository.NewBilling(pool)
	ent := service.NewEntitlementService(db, 0, 0)
	res, err := service.NewBillingService(db, ent, service.BankConfig{}, service.DefaultCosts).GrantFounding(ctx, days, dryRun)
	if err != nil {
		return err
	}
	if dryRun {
		fmt.Fprintf(out, "dry run: %d accounts would get %d days of Premium (founding):\n", res.Candidates, days)
		for _, e := range res.Emails {
			fmt.Fprintf(out, "  %s\n", e)
		}
		fmt.Fprintln(out, "run again with --yes to grant")
		return nil
	}
	fmt.Fprintf(out, "granted %d days of Premium (founding) to %d accounts\n", days, res.Granted)
	return nil
}

// bankConfig is the VietQR account from the config (empty = payments off).
func bankConfig(cfg *config.Config) service.BankConfig {
	return service.BankConfig{BIN: cfg.BankBIN, AccountNo: cfg.BankAccountNo, AccountName: cfg.BankAccountName}
}

// costConfig is the AI cost estimate prices from the config.
func costConfig(cfg *config.Config) service.Costs {
	c := service.DefaultCosts
	c.SpeechPerSecond, c.TTSPerChar = cfg.CostSpeechPerSecond, cfg.CostTTSPerChar
	c.LLMFeedback, c.LLMGrading, c.LLMLesson = cfg.CostLLMFeedback, cfg.CostLLMGrading, cfg.CostLLMLesson
	return c
}
