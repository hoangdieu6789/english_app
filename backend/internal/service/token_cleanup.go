package service

import (
	"context"
	"log"
	"time"

	"englishapp/backend/internal/repository"
	"englishapp/backend/internal/safego"
)

const (
	// RefreshTokenKeep: expired refresh tokens, and ones revoked by logout/reset, are deleted this
	// long after. Rotated tokens are kept until they expire (see DeleteStaleRefreshTokens), so a
	// replayed rotated token always trips reuse detection; a deleted token is unknown (401).
	RefreshTokenKeep = 7 * 24 * time.Hour
	// ResetTokenKeep: used or expired password reset tokens are deleted this long after (the
	// reset request limit counts only the last hour).
	ResetTokenKeep = 24 * time.Hour
	// TokenCleanupEvery: how often the clean-up runs.
	TokenCleanupEvery = time.Hour
)

// TokenCleanup deletes refresh and password reset tokens that can no longer be used.
type TokenCleanup struct {
	repo repository.TokenCleanupRepository
}

func NewTokenCleanup(repo repository.TokenCleanupRepository) *TokenCleanup {
	return &TokenCleanup{repo: repo}
}

// Once runs one clean-up pass and returns how many tokens of each kind it deleted. A failure
// of the first delete does not skip the second.
func (c *TokenCleanup) Once(ctx context.Context) (refresh, reset int64, err error) {
	refresh, err = c.repo.DeleteStaleRefreshTokens(ctx, RefreshTokenKeep)
	if err != nil {
		log.Printf("token clean-up: refresh tokens: %v", err)
	}
	reset, rerr := c.repo.DeleteStaleResetTokens(ctx, ResetTokenKeep)
	if rerr != nil {
		log.Printf("token clean-up: reset tokens: %v", rerr)
		if err == nil {
			err = rerr
		}
	}
	return refresh, reset, err
}

// Run cleans up now and then every `every` until ctx is done. A panic in one pass is
// recovered and logged; the next pass still runs.
func (c *TokenCleanup) Run(ctx context.Context, every time.Duration) {
	t := time.NewTicker(every)
	defer t.Stop()
	for {
		safego.Run(nil, "token clean-up", func() {
			passCtx, cancel := context.WithTimeout(ctx, time.Minute)
			defer cancel()
			if refresh, reset, err := c.Once(passCtx); err == nil && refresh+reset > 0 {
				log.Printf("token clean-up: deleted %d refresh and %d password reset tokens", refresh, reset)
			}
		})
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		}
	}
}
