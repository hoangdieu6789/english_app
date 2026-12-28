package service

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/google/uuid"
	"golang.org/x/crypto/bcrypt"

	"englishapp/backend/internal/domain"
	"englishapp/backend/internal/rbac"
	"englishapp/backend/internal/repository"
	"englishapp/backend/pkg/config"
)

// ownerRepo is an in-memory AdminRepository with just what SetOwner uses (the embedded nil
// interface panics on anything else).
type ownerRepo struct {
	repository.AdminRepository
	users  map[string]*domain.User
	audits []domain.AuditRecord
}

func (r *ownerRepo) LockUserByEmail(_ context.Context, email string) (*domain.User, error) {
	if u, ok := r.users[email]; ok {
		return u, nil
	}
	return nil, repository.ErrNotFound
}

func (r *ownerRepo) ListOwners(context.Context) ([]domain.User, error) {
	var out []domain.User
	for _, u := range r.users {
		if u.Role == string(rbac.Owner) {
			out = append(out, *u)
		}
	}
	return out, nil
}

func (r *ownerRepo) SetRole(_ context.Context, id uuid.UUID, role string) error {
	for _, u := range r.users {
		if u.ID == id {
			u.Role = role
		}
	}
	return nil
}

func (r *ownerRepo) InsertAudit(_ context.Context, rec domain.AuditRecord) error {
	r.audits = append(r.audits, rec)
	return nil
}

type ownerTx struct{ r *ownerRepo }

func (t ownerTx) InTx(_ context.Context, fn func(repository.AdminRepository) error) error {
	return fn(t.r)
}

func TestSetOwnerBootstrap(t *testing.T) {
	now := time.Now()
	repo := &ownerRepo{users: map[string]*domain.User{
		"david@x.com": {ID: uuid.New(), Email: "david@x.com", Role: "learner"},
		"eve@x.com":   {ID: uuid.New(), Email: "eve@x.com", Role: "admin"},
		"off@x.com":   {ID: uuid.New(), Email: "off@x.com", Role: "learner", DisabledAt: &now},
	}}
	svc := NewAdminService(repo, ownerTx{repo}, nil)
	ctx := context.Background()

	if _, err := svc.SetOwner(ctx, "nobody@x.com"); !errors.Is(err, ErrUserNotFound) {
		t.Fatalf("unknown e-mail: %v", err)
	}
	if _, err := svc.SetOwner(ctx, "off@x.com"); !errors.Is(err, ErrOwnerDisabled) {
		t.Fatalf("disabled account: %v", err)
	}
	changed, err := svc.SetOwner(ctx, "  David@X.com ")
	if err != nil || !changed || repo.users["david@x.com"].Role != "owner" {
		t.Fatalf("first run: changed=%t err=%v role=%s", changed, err, repo.users["david@x.com"].Role)
	}
	if len(repo.audits) != 1 || repo.audits[0].Action != AuditOwnerBootstrap || repo.audits[0].ActorID != nil ||
		repo.audits[0].Detail["from"] != "learner" {
		t.Fatalf("audit: %+v", repo.audits)
	}
	// Idempotent: nothing changes, no second audit row.
	if changed, err := svc.SetOwner(ctx, "david@x.com"); err != nil || changed {
		t.Fatalf("second run: changed=%t err=%v", changed, err)
	}
	// Another account cannot take over, and nobody is demoted.
	if _, err := svc.SetOwner(ctx, "eve@x.com"); !errors.Is(err, ErrOwnerExists) {
		t.Fatalf("second owner: %v", err)
	}
	if repo.users["eve@x.com"].Role != "admin" || repo.users["david@x.com"].Role != "owner" || len(repo.audits) != 1 {
		t.Fatalf("roles changed: eve=%s david=%s audits=%d", repo.users["eve@x.com"].Role, repo.users["david@x.com"].Role, len(repo.audits))
	}
}

func TestMayAct(t *testing.T) {
	me := uuid.New()
	cases := []struct {
		actor, target rbac.Role
		self          bool
		want          error
	}{
		{rbac.Owner, rbac.Admin, false, nil},
		{rbac.Owner, rbac.Learner, false, nil},
		{rbac.Owner, rbac.Owner, false, ErrOutranked},
		{rbac.Owner, rbac.Owner, true, ErrSelfAction},
		{rbac.Admin, rbac.Learner, false, nil},
		{rbac.Admin, rbac.Teacher, false, nil},
		{rbac.Admin, rbac.Admin, false, ErrOutranked},
		{rbac.Admin, rbac.Owner, false, ErrOutranked},
		{rbac.Admin, rbac.Admin, true, ErrSelfAction},
		{rbac.Learner, rbac.Learner, false, ErrOutranked},
		{"", rbac.Learner, false, ErrOutranked},
	}
	for _, c := range cases {
		target := &domain.User{ID: uuid.New(), Role: string(c.target)}
		if c.self {
			target.ID = me
		}
		if err := mayAct(Actor{ID: me, Role: c.actor}, target); !errors.Is(err, c.want) && err != c.want {
			t.Errorf("%s on %s (self=%t): %v, want %v", c.actor, c.target, c.self, err, c.want)
		}
	}
}

// An admin cannot set roles even if a handler forgot the route permission.
func TestSetRoleNeedsRolesWrite(t *testing.T) {
	svc := NewAdminService(nil, nil, nil)
	err := svc.SetRole(context.Background(), Actor{ID: uuid.New(), Role: rbac.Admin}, uuid.New(), rbac.Learner, "")
	if !errors.Is(err, ErrOutranked) {
		t.Fatalf("admin SetRole: %v", err)
	}
	err = svc.SetRole(context.Background(), Actor{ID: uuid.New(), Role: rbac.Owner}, uuid.New(), rbac.Owner, "")
	if !errors.Is(err, ErrRoleNotAllowed) {
		t.Fatalf("owner → owner: %v", err)
	}
}

func TestPage(t *testing.T) {
	for _, c := range []struct{ page, size, limit, offset int }{
		{0, 0, AdminDefaultPageSize, 0}, {2, 10, 10, 10}, {3, 1000, AdminMaxPageSize, 200}, {-5, -1, AdminDefaultPageSize, 0},
	} {
		l, o, _, _ := Page(c.page, c.size)
		if l != c.limit || o != c.offset {
			t.Errorf("Page(%d,%d) = %d,%d", c.page, c.size, l, o)
		}
	}
}

func TestMaskEmail(t *testing.T) {
	for in, want := range map[string]string{"david@gmail.com": "d***@gmail.com", "": "", "x": "", "a@b.c": "a***@b.c"} {
		if got := MaskEmail(in); got != want {
			t.Errorf("MaskEmail(%q) = %q", in, got)
		}
	}
}

// Disabled accounts: no sign-in (only after a correct password), no refresh.
func TestDisabledAccountCannotSignInOrRefresh(t *testing.T) {
	users, tokens := &memUsers{}, &memTokens{}
	cfg := &config.Config{JWTAccessSecret: "s", AccessTokenTTL: time.Minute, RefreshTokenTTL: time.Hour}
	svc := NewAuthService(users, tokens, cfg)
	ctx := context.Background()
	hash, _ := bcrypt.GenerateFromPassword([]byte("Passw0rd!"), bcrypt.MinCost)
	u, _ := users.Create(ctx, "a@b.co", string(hash), TermsVersion)
	_, tok, err := svc.Login(ctx, "a@b.co", "Passw0rd!", true)
	if err != nil {
		t.Fatal(err)
	}
	now := time.Now()
	u.DisabledAt = &now
	if _, _, err := svc.Login(ctx, "a@b.co", "wrong", true); !errors.Is(err, ErrInvalidCredentials) {
		t.Fatalf("wrong password on a disabled account: %v", err)
	}
	if _, _, err := svc.Login(ctx, "a@b.co", "Passw0rd!", true); !errors.Is(err, ErrAccountDisabled) {
		t.Fatalf("login: %v", err)
	}
	if _, err := svc.Refresh(ctx, tok.RefreshToken); !errors.Is(err, ErrAccountDisabled) {
		t.Fatalf("refresh: %v", err)
	}
	u.DisabledAt = nil
	if _, _, err := svc.Login(ctx, "a@b.co", "Passw0rd!", true); err != nil {
		t.Fatalf("login after enable: %v", err)
	}
}

// Sign-up with an invite token but no invite store is refused (not silently allowed).
func TestInviteSignupWithoutStore(t *testing.T) {
	svc := NewAuthService(&memUsers{}, &memTokens{}, &config.Config{JWTAccessSecret: "s"})
	if _, _, err := svc.Signup(context.Background(), SignupInput{Email: "a@b.co", Password: "Passw0rd!", InviteToken: "tok", AcceptedTerms: true}); !errors.Is(err, ErrInviteInvalid) {
		t.Fatalf("got %v", err)
	}
	if _, err := svc.CheckInvite(context.Background(), "tok"); !errors.Is(err, ErrInviteInvalid) {
		t.Fatalf("check: %v", err)
	}
}
