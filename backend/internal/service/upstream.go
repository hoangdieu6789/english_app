package service

import (
	"context"
	"errors"
	"fmt"
)

// ErrUpstream marks a failed call to a paid AI provider (Azure speech / TTS, the LLMs) that
// did not produce a result. The meter gives the learner's unit back only for these (SUB-001
// P2 review): an answer Azure heard as silence (NoSpeechError) was billed and is not
// refunded, and nor is a request whose client went away after the provider answered.
var ErrUpstream = errors.New("AI provider call failed")

// asUpstream wraps a provider error with ErrUpstream (nil stays nil; NoSpeechError is a
// billed result, not a failure, and stays as it is).
func asUpstream(err error) error {
	if err == nil || errors.Is(err, ErrUpstream) {
		return err
	}
	var ns *NoSpeechError
	if errors.As(err, &ns) {
		return err
	}
	return fmt.Errorf("%w: %w", ErrUpstream, err)
}

// ErrNotDelivered marks a metered call that failed before any paid provider call (no AI
// provider configured, the mock-test session could not be saved): the learner got nothing
// and nothing was billed, so the unit is given back too.
var ErrNotDelivered = errors.New("nothing delivered")

// ErrNoProvider: no AI provider is configured on this server (refunded).
var ErrNoProvider = fmt.Errorf("%w: no AI provider configured", ErrNotDelivered)

// unavailable wraps a provider failure under a feature's error (ErrCoachUnavailable …) and
// keeps the typed upstream error visible to the meter: `<kind>: <ErrUpstream>: <cause>`. A
// reply that could not be used (unparseable) is also a failed call for the learner.
func unavailable(kind, err error) error {
	return fmt.Errorf("%w: %w", kind, asUpstream(err))
}

// IsRefundable reports whether a failed metered call gives its unit back: a provider failure
// (IsUpstreamFailure) or a failure before any provider call (ErrNotDelivered).
func IsRefundable(ctx context.Context, err error) bool {
	return errors.Is(err, ErrNotDelivered) || IsUpstreamFailure(ctx, err)
}

// IsUpstreamFailure reports a provider failure that cost nothing to refund: err wraps
// ErrUpstream and the request was not canceled by the client (a canceled call may still have
// been billed).
func IsUpstreamFailure(ctx context.Context, err error) bool {
	return errors.Is(err, ErrUpstream) && ctx.Err() == nil && !errors.Is(err, context.Canceled)
}
