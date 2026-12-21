package service

import (
	"context"
	"errors"
	"testing"
)

func TestSignupAllowed(t *testing.T) {
	cases := []struct {
		list, email string
		want        bool
	}{
		{"", "anyone@example.com", true},
		{"  ", "anyone@example.com", true},
		{"none", "me@example.com", false},
		{"me@example.com", "me@example.com", true},
		{"me@example.com", " ME@Example.com ", true},
		{"me@example.com", "you@example.com", false},
		{"a@x.com, B@Y.com ,", "b@y.com", true},
		{"*@family.vn", "mom@family.vn", true},
		{"*@family.vn", "mom@notfamily.vn", false},
		{"*@family.vn", "mom@sub.family.vn", false},
		{"*@family.vn", "family.vn", false},
		{"*@family.vn", "@family.vn", false},
		{"none,me@example.com", "me@example.com", true},
	}
	for _, c := range cases {
		if got := SignupAllowed(c.list, c.email); got != c.want {
			t.Errorf("SignupAllowed(%q, %q) = %v, want %v", c.list, c.email, got, c.want)
		}
	}
}

func TestRegisterRespectsAllowlist(t *testing.T) {
	svc := newTestAuth()
	svc.cfg.SignupAllowedEmails = "*@family.vn"
	ctx := context.Background()
	if _, _, err := svc.Register(ctx, "stranger@example.com", "Passw0rd!long"); !errors.Is(err, ErrSignupClosed) {
		t.Fatalf("stranger: err = %v, want ErrSignupClosed", err)
	}
	if _, _, err := svc.Login(ctx, "stranger@example.com", "Passw0rd!long", true); !errors.Is(err, ErrInvalidCredentials) {
		t.Fatalf("no account must exist for the stranger: login err = %v", err)
	}
	if _, _, err := svc.Register(ctx, "Kid@Family.vn", "Passw0rd!long"); err != nil {
		t.Fatalf("allowed e-mail: %v", err)
	}
	svc.cfg.SignupAllowedEmails = "none"
	if _, _, err := svc.Login(ctx, "kid@family.vn", "Passw0rd!long", true); err != nil {
		t.Fatalf("closing sign-up must not block login of existing accounts: %v", err)
	}
}
