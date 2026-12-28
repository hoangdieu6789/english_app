package service

import (
	"context"
	"errors"
	"testing"

	"englishapp/backend/internal/domain"
	"englishapp/backend/pkg/config"
)

// Register is a plain sign-up with the consent box ticked: the tests' shorthand for Signup.
// It lives in a _test file on purpose, so production code cannot sign up without consent.
func (s *AuthService) Register(ctx context.Context, email, password string) (*domain.User, *AuthTokens, error) {
	return s.Signup(ctx, SignupInput{Email: email, Password: password, AcceptedTerms: true})
}

// P1-b: no consent, no account; with consent the record (version + time) is stored.
func TestSignupNeedsConsent(t *testing.T) {
	users := &memUsers{}
	svc := NewAuthService(users, &memTokens{}, &config.Config{JWTAccessSecret: "s"})
	ctx := context.Background()
	if _, _, err := svc.Signup(ctx, SignupInput{Email: "a@b.co", Password: "Passw0rd!long"}); !errors.Is(err, ErrTermsRequired) {
		t.Fatalf("no consent: %v", err)
	}
	if _, err := users.GetByEmail(ctx, "a@b.co"); err == nil {
		t.Fatal("an account was created without consent")
	}
	// Consent is checked before the invite: an invite does not skip it either.
	if _, _, err := svc.Signup(ctx, SignupInput{Email: "a@b.co", Password: "Passw0rd!long", InviteToken: "x"}); !errors.Is(err, ErrTermsRequired) {
		t.Fatalf("invite without consent: %v", err)
	}
	u, _, err := svc.Signup(ctx, SignupInput{Email: "a@b.co", Password: "Passw0rd!long", AcceptedTerms: true})
	if err != nil {
		t.Fatal(err)
	}
	if u.TermsVersion != TermsVersion || u.TermsAcceptedAt == nil {
		t.Fatalf("consent record: version=%q at=%v", u.TermsVersion, u.TermsAcceptedAt)
	}
}

func TestNormalizeInviteLabel(t *testing.T) {
	ok := map[string]string{"": "", "  ": "", "founding": "founding", " Tutor:Lan ": "tutor:lan", "a_b-c:9": "a_b-c:9",
		"x234567890123456789012345678901234567890"[:40]: "x234567890123456789012345678901234567890"[:40]}
	for in, want := range ok {
		got, err := NormalizeInviteLabel(in)
		if err != nil || got != want {
			t.Errorf("NormalizeInviteLabel(%q) = %q, %v", in, got, err)
		}
	}
	for _, in := range []string{"x2345678901234567890123456789012345678901", "tutor lan", "tutor/lan", "lan.anh", "ồ", "a;drop", "<b>"} {
		if _, err := NormalizeInviteLabel(in); !errors.Is(err, ErrInviteBadInput) {
			t.Errorf("NormalizeInviteLabel(%q): %v, want ErrInviteBadInput", in, err)
		}
	}
}
