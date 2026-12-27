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

// Founding grant (SUB-001 P2, default answer 6):
//
//	api grant-founding [--days N] [--created-before RFC3339] [--again] [--yes]
//
// gives every enabled account created before the cutoff, without a founding grant, N days of
// Premium (default 30; campaign "founding", which also opens the founding prices for 30
// days). Without --yes it only lists who would get it (dry run).
//
//   - The cutoff is --created-before, default now, and the FIRST real run stores it
//     (billing_settings.founding_cutoff): later runs always use the stored one, so accounts
//     made after the launch never become founding learners.
//   - Once a founding grant exists, a run is refused unless --again (then it grants only the
//     accounts before the stored cutoff that still have none).
//
// Each grant is one audited row (subscription.grant, no actor, via the CLI).
//
//	kubectl -n english-app exec deploy/english-api -- ./api grant-founding            # dry run
//	kubectl -n english-app exec deploy/english-api -- ./api grant-founding --yes      # grant
//
// NOT run by the build: David runs it once at the P2 launch.

const grantFoundingUsage = "usage: api grant-founding [--days N] [--created-before 2027-01-15T00:00:00+07:00] [--again] [--yes]"

func parseFoundingArgs(args []string) (service.FoundingOptions, error) {
	o := service.FoundingOptions{Days: 30, DryRun: true}
	for i := 0; i < len(args); i++ {
		switch flag := args[i]; flag {
		case "--yes":
			o.DryRun = false
		case "--again":
			o.Again = true
		case "--days", "--created-before":
			if i+1 >= len(args) {
				return o, errors.New(grantFoundingUsage)
			}
			i++
			v := args[i]
			if flag == "--days" {
				n, err := strconv.Atoi(v)
				if err != nil || n < 1 || n > 366 {
					return o, errors.New(grantFoundingUsage)
				}
				o.Days = n
				continue
			}
			t, err := time.Parse(time.RFC3339, v)
			if err != nil {
				return o, errors.New(grantFoundingUsage)
			}
			o.CreatedBefore = &t
		default:
			return o, errors.New(grantFoundingUsage)
		}
	}
	return o, nil
}

func runGrantFounding(args []string, out io.Writer) error {
	o, err := parseFoundingArgs(args)
	if err != nil {
		return err
	}
	cfg := config.Load()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Minute)
	defer cancel()
	pool, err := pgxpool.New(ctx, cfg.DatabaseURL)
	if err != nil {
		return fmt.Errorf("connect db: %w", err)
	}
	defer pool.Close()
	return grantFounding(ctx, pool, o, out)
}

func grantFounding(ctx context.Context, pool *pgxpool.Pool, o service.FoundingOptions, out io.Writer) error {
	db := repository.NewBilling(pool)
	ent := service.NewEntitlementService(db, 0, 0)
	res, err := service.NewBillingService(db, ent, service.BankConfig{}, service.DefaultCosts).GrantFounding(ctx, o)
	if err != nil {
		return err
	}
	cutoff := res.Cutoff.UTC().Format(time.RFC3339)
	if o.DryRun {
		fmt.Fprintf(out, "dry run: %d accounts created before %s would get %d days of Premium (founding):\n", res.Candidates, cutoff, o.Days)
		for _, e := range res.Emails {
			fmt.Fprintf(out, "  %s\n", e)
		}
		fmt.Fprintln(out, "run again with --yes to grant")
		return nil
	}
	fmt.Fprintf(out, "granted %d days of Premium (founding) to %d accounts created before %s\n", o.Days, res.Granted, cutoff)
	return nil
}

// bankConfig is the VietQR account from the config (invalid or empty = payments off).
func bankConfig(cfg *config.Config) service.BankConfig {
	return service.BankConfig{BIN: cfg.BankBIN, AccountNo: cfg.BankAccountNo, AccountName: cfg.BankAccountName, BankName: cfg.BankName}
}

// costConfig is the AI cost estimate prices from the config.
func costConfig(cfg *config.Config) service.Costs {
	c := service.DefaultCosts
	c.SpeechPerSecond, c.TTSPerChar = cfg.CostSpeechPerSecond, cfg.CostTTSPerChar
	c.LLMFeedback, c.LLMGrading, c.LLMLesson = cfg.CostLLMFeedback, cfg.CostLLMGrading, cfg.CostLLMLesson
	return c
}
