package service

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"log"
	"strings"
	"time"

	"github.com/golang-jwt/jwt/v5"
	"github.com/google/uuid"
	"golang.org/x/crypto/bcrypt"

	"englishapp/backend/internal/domain"
	"englishapp/backend/internal/i18n"
	"englishapp/backend/internal/repository"
	"englishapp/backend/internal/safego"
	"englishapp/backend/pkg/config"
)

var (
	ErrInvalidCredentials  = errors.New("invalid email or password")
	ErrEmailTaken          = errors.New("email already registered")
	ErrInvalidRefreshToken = errors.New("invalid or expired refresh token")
	// ErrAccountDisabled: an admin disabled the account; it cannot sign in or refresh.
	ErrAccountDisabled = errors.New("account disabled")
	// ErrTermsRequired: sign-up without the consent box (terms + privacy, 16+ or a parent's /
	// guardian's consent) ticked.
	ErrTermsRequired = errors.New("terms not accepted")
)

// TermsVersion is the version of the terms + privacy text a new account accepts, stored in
// users.terms_version with terms_accepted_at. Bump it when the text changes (the real text is
// still to come: /terms and /privacy are DRAFT placeholders).
const TermsVersion = "2026-12-draft"

// SignupInput is one sign-up.
type SignupInput struct {
	Email, Password string
	// InviteToken (optional, from an invite link): a valid invite skips the
	// SIGNUP_ALLOWED_EMAILS allowlist and gives the account the invite's role and label.
	InviteToken string
	// AcceptedTerms: the consent box was ticked; required (ErrTermsRequired).
	AcceptedTerms bool
	IP            string // client IP, for the audit row of an invite sign-up
}

type AuthTokens struct {
	AccessToken  string
	RefreshToken string
	AccessTTL    time.Duration
	RefreshTTL   time.Duration
	// Remember: false = "remember me" was unticked; the refresh cookie is a browser-session
	// cookie and the token lives sessionRefreshTTL (renewed on every refresh).
	Remember bool
}

// sessionRefreshTTL bounds a session that is not remembered.
const sessionRefreshTTL = 24 * time.Hour

// NormalizeEmail makes e-mail lookups case-insensitive: "Me@X.com " and "me@x.com" are one
// account (migration 000010 adds a unique index on lower(email)).
func NormalizeEmail(email string) string {
	return strings.ToLower(strings.TrimSpace(email))
}

var ErrInvalidResetToken = errors.New("invalid or expired reset link")

const (
	passwordResetTTL      = 30 * time.Minute
	passwordResetsPerHour = 3
)

type AuthService struct {
	users         repository.UserRepository
	refreshTokens repository.RefreshTokenRepository
	cfg           *config.Config
	resets        repository.PasswordResetRepository // nil = password reset off
	mailer        Mailer
	tx            repository.AuthTxRunner // nil = no transactions (tests with in-memory repos)
	// Invites (EnableInvites); nil = sign-up with an invite is refused.
	adminRepo repository.AdminRepository
	adminTx   repository.AdminTxRunner
}

func NewAuthService(users repository.UserRepository, refreshTokens repository.RefreshTokenRepository, cfg *config.Config) *AuthService {
	return &AuthService{users: users, refreshTokens: refreshTokens, cfg: cfg}
}

// UseTransactions runs refresh rotation and password reset in DB transactions (main sets it;
// in-memory test repositories run without one).
func (s *AuthService) UseTransactions(tx repository.AuthTxRunner) { s.tx = tx }

func (s *AuthService) inTx(ctx context.Context, fn func(r repository.AuthRepos) error) error {
	if s.tx == nil {
		return fn(repository.AuthRepos{Users: s.users, RefreshTokens: s.refreshTokens, Resets: s.resets})
	}
	return s.tx.InTx(ctx, fn)
}

// EnablePasswordReset turns on "forgot password": links are stored in resets and sent with
// mailer, pointing to cfg.FrontendOrigin + "/reset-password?token=...".
func (s *AuthService) EnablePasswordReset(resets repository.PasswordResetRepository, mailer Mailer) {
	s.resets, s.mailer = resets, mailer
}

// RequestPasswordReset e-mails a one-time link (valid 30 minutes) when the account exists.
// It reports nothing about whether the e-mail is registered, and sends at most 3 links per
// account per hour. The e-mail is sent in the background.
func (s *AuthService) RequestPasswordReset(ctx context.Context, email string) error {
	if s.resets == nil {
		return errors.New("password reset is not configured")
	}
	user, err := s.users.GetByEmail(ctx, NormalizeEmail(email))
	if errors.Is(err, repository.ErrNotFound) {
		return nil
	}
	if err != nil {
		return fmt.Errorf("get user: %w", err)
	}
	n, err := s.resets.CountRecent(ctx, user.ID)
	if err != nil {
		return fmt.Errorf("count reset links: %w", err)
	}
	if n >= passwordResetsPerHour {
		log.Printf("auth: password reset rate limit for user %s", user.ID)
		return nil
	}
	raw, err := generateRandomToken()
	if err != nil {
		return fmt.Errorf("generate reset token: %w", err)
	}
	if err := s.resets.Create(ctx, user.ID, hashToken(raw), time.Now().Add(passwordResetTTL)); err != nil {
		return fmt.Errorf("store reset token: %w", err)
	}
	link := strings.TrimRight(s.cfg.FrontendOrigin, "/") + "/reset-password?token=" + raw
	body := fmt.Sprintf(i18n.T(user.Lang, i18n.MsgResetBody), user.Email, link)
	subject := i18n.T(user.Lang, i18n.MsgResetSubject)
	to := user.Email
	safego.Go(nil, "password reset e-mail", func() {
		sendCtx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
		defer cancel()
		if err := s.mailer.Send(sendCtx, to, subject, body); err != nil {
			log.Printf("auth: send password reset e-mail: %v", err)
		}
	})
	return nil
}

// ResetPassword sets a new password with a reset link token and signs the account out
// everywhere (all refresh tokens revoked). Using the link, changing the hash and revoking
// the sessions are one transaction: either all of it happens or none.
func (s *AuthService) ResetPassword(ctx context.Context, rawToken, newPassword string) error {
	if s.resets == nil {
		return errors.New("password reset is not configured")
	}
	// bcrypt is slow (~100 ms): hash before the transaction so it holds no locks meanwhile.
	hash, err := bcrypt.GenerateFromPassword([]byte(newPassword), bcrypt.DefaultCost)
	if err != nil {
		return fmt.Errorf("hash password: %w", err)
	}
	return s.inTx(ctx, func(r repository.AuthRepos) error {
		userID, err := r.Resets.Use(ctx, hashToken(strings.TrimSpace(rawToken)))
		if errors.Is(err, repository.ErrNotFound) {
			return ErrInvalidResetToken
		}
		if err != nil {
			return fmt.Errorf("use reset token: %w", err)
		}
		if err := r.Users.UpdatePassword(ctx, userID, string(hash)); err != nil {
			return fmt.Errorf("update password: %w", err)
		}
		if err := r.RefreshTokens.RevokeAllForUser(ctx, userID); err != nil {
			return fmt.Errorf("revoke sessions: %w", err)
		}
		return nil
	})
}

// Signup creates the account and signs the learner in (remembered), so they go straight into
// the app. The consent record (TermsVersion, now) is stored in the same row. With an invite,
// using the invite, creating the account and the audit row are one transaction.
func (s *AuthService) Signup(ctx context.Context, in SignupInput) (*domain.User, *AuthTokens, error) {
	if !in.AcceptedTerms {
		return nil, nil, ErrTermsRequired
	}
	email, password, ip := NormalizeEmail(in.Email), in.Password, in.IP
	inviteToken := strings.TrimSpace(in.InviteToken)
	if inviteToken == "" && !SignupAllowed(s.cfg.SignupAllowedEmails, email) {
		return nil, nil, ErrSignupClosed
	}
	if inviteToken != "" && s.adminTx == nil {
		return nil, nil, ErrInviteInvalid
	}
	_, err := s.users.GetByEmail(ctx, email)
	if err == nil {
		return nil, nil, ErrEmailTaken
	}
	if !errors.Is(err, repository.ErrNotFound) {
		return nil, nil, fmt.Errorf("check existing user: %w", err)
	}

	hash, err := bcrypt.GenerateFromPassword([]byte(password), bcrypt.DefaultCost)
	if err != nil {
		return nil, nil, fmt.Errorf("hash password: %w", err)
	}

	var user *domain.User
	if inviteToken == "" {
		user, err = s.users.Create(ctx, email, string(hash), TermsVersion)
	} else {
		user, err = s.createInvited(ctx, email, string(hash), inviteToken, ip)
	}
	if err != nil {
		if repository.IsUniqueViolation(err) { // registered at the same moment
			return nil, nil, ErrEmailTaken
		}
		if errors.Is(err, ErrInviteInvalid) || errors.Is(err, ErrInviteEmailMismatch) {
			return nil, nil, err
		}
		return nil, nil, fmt.Errorf("create user: %w", err)
	}
	tokens, err := s.issueTokens(ctx, user.ID, user.Email, true)
	if err != nil {
		return nil, nil, err
	}
	touchLastSeen(ctx, s.users, user.ID)
	return user, tokens, nil
}

func (s *AuthService) Login(ctx context.Context, email, password string, remember bool) (*domain.User, *AuthTokens, error) {
	user, err := s.users.GetByEmail(ctx, NormalizeEmail(email))
	if err != nil {
		if errors.Is(err, repository.ErrNotFound) {
			return nil, nil, ErrInvalidCredentials
		}
		return nil, nil, fmt.Errorf("get user: %w", err)
	}

	if err := bcrypt.CompareHashAndPassword([]byte(user.PasswordHash), []byte(password)); err != nil {
		return nil, nil, ErrInvalidCredentials
	}
	// Only after the password matched, so the answer tells nothing about other accounts.
	if user.Disabled() {
		return nil, nil, ErrAccountDisabled
	}

	tokens, err := s.issueTokens(ctx, user.ID, user.Email, remember)
	if err != nil {
		return nil, nil, err
	}
	touchLastSeen(ctx, s.users, user.ID)
	return user, tokens, nil
}

// touchLastSeen records a sign-in or refresh when the repository supports it (the real one
// does; test fakes need not). A failure is only logged: it must not block the sign-in.
func touchLastSeen(ctx context.Context, users repository.UserRepository, id uuid.UUID) {
	if t, ok := users.(repository.LastSeenToucher); ok {
		if err := t.TouchLastSeen(ctx, id); err != nil {
			log.Printf("auth: last seen: %v", err)
		}
	}
}

// reuseGrace: a rotated token presented again within this time is only refused (likely a
// parallel refresh from a second tab); after it, it counts as a replayed (stolen) token.
const reuseGrace = 30 * time.Second

// Refresh rotates the refresh token: the presented token is revoked and a new pair is
// issued in the same transaction. The revoke is one conditional UPDATE, so of two parallel
// refreshes with the same token exactly one wins; the other gets ErrInvalidRefreshToken.
//
// Reuse detection: presenting a token that was already rotated (more than reuseGrace ago)
// means a copy of it leaked, so every refresh token of that user is revoked and all their
// devices must sign in again. Tokens revoked by logout or a password reset are only refused.
func (s *AuthService) Refresh(ctx context.Context, rawRefreshToken string) (*AuthTokens, error) {
	hash := hashToken(rawRefreshToken)
	var tokens *AuthTokens
	err := s.inTx(ctx, func(r repository.AuthRepos) error {
		existing, err := r.RefreshTokens.Rotate(ctx, hash)
		if errors.Is(err, repository.ErrNotFound) {
			return ErrInvalidRefreshToken
		}
		if err != nil {
			return fmt.Errorf("rotate refresh token: %w", err)
		}
		user, err := r.Users.GetByID(ctx, existing.UserID)
		if err != nil {
			return fmt.Errorf("get user: %w", err)
		}
		// A disabled account gets no new tokens; the rollback keeps this token unrotated
		// (disabling already revoked every refresh token of the account).
		if user.Disabled() {
			return ErrAccountDisabled
		}
		tokens, err = s.issueTokensWith(ctx, r.RefreshTokens, user.ID, user.Email, existing.Remember)
		if err != nil {
			return err
		}
		touchLastSeen(ctx, r.Users, user.ID)
		return nil
	})
	if errors.Is(err, ErrInvalidRefreshToken) {
		if n, rerr := s.refreshTokens.RevokeFamilyOnReuse(ctx, hash, reuseGrace); rerr != nil {
			log.Printf("auth: reuse check: %v", rerr)
		} else if n > 0 {
			log.Printf("auth: refresh token reused; revoked %d sessions of its user", n)
		}
	}
	if err != nil {
		return nil, err
	}
	return tokens, nil
}

func (s *AuthService) Logout(ctx context.Context, rawRefreshToken string) error {
	hash := hashToken(rawRefreshToken)
	existing, err := s.refreshTokens.GetByHash(ctx, hash)
	if err != nil {
		if errors.Is(err, repository.ErrNotFound) {
			return nil
		}
		return fmt.Errorf("get refresh token: %w", err)
	}
	if err := s.refreshTokens.Revoke(ctx, existing.ID); err != nil {
		return fmt.Errorf("revoke refresh token: %w", err)
	}
	return nil
}

func (s *AuthService) Me(ctx context.Context, userID uuid.UUID) (*domain.User, error) {
	user, err := s.users.GetByID(ctx, userID)
	if err != nil {
		if errors.Is(err, repository.ErrNotFound) {
			return nil, ErrInvalidCredentials
		}
		return nil, fmt.Errorf("get user: %w", err)
	}
	return user, nil
}

func (s *AuthService) issueTokens(ctx context.Context, userID uuid.UUID, email string, remember bool) (*AuthTokens, error) {
	return s.issueTokensWith(ctx, s.refreshTokens, userID, email, remember)
}

// issueTokensWith stores the new refresh token with tokens (the transaction's repository
// during a refresh).
func (s *AuthService) issueTokensWith(ctx context.Context, tokens repository.RefreshTokenRepository, userID uuid.UUID, email string, remember bool) (*AuthTokens, error) {
	accessToken, err := s.generateAccessToken(userID, email)
	if err != nil {
		return nil, fmt.Errorf("generate access token: %w", err)
	}

	rawRefresh, err := generateRandomToken()
	if err != nil {
		return nil, fmt.Errorf("generate refresh token: %w", err)
	}

	refreshTTL := s.cfg.RefreshTokenTTL
	if !remember && sessionRefreshTTL < refreshTTL {
		refreshTTL = sessionRefreshTTL
	}
	_, err = tokens.Create(ctx, userID, hashToken(rawRefresh), time.Now().Add(refreshTTL), remember)
	if err != nil {
		return nil, fmt.Errorf("store refresh token: %w", err)
	}

	return &AuthTokens{
		AccessToken:  accessToken,
		RefreshToken: rawRefresh,
		AccessTTL:    s.cfg.AccessTokenTTL,
		RefreshTTL:   refreshTTL,
		Remember:     remember,
	}, nil
}

func (s *AuthService) generateAccessToken(userID uuid.UUID, email string) (string, error) {
	claims := jwt.MapClaims{
		"sub":   userID.String(),
		"email": email,
		"exp":   time.Now().Add(s.cfg.AccessTokenTTL).Unix(),
	}
	token := jwt.NewWithClaims(jwt.SigningMethodHS256, claims)
	return token.SignedString([]byte(s.cfg.JWTAccessSecret))
}

func generateRandomToken() (string, error) {
	buf := make([]byte, 32)
	if _, err := rand.Read(buf); err != nil {
		return "", err
	}
	return hex.EncodeToString(buf), nil
}

// hashToken is a plain SHA-256: refresh and reset tokens are 256-bit random values, so a
// leaked hash cannot be reversed or guessed (no pepper / HMAC key needed).
func hashToken(raw string) string {
	sum := sha256.Sum256([]byte(raw))
	return hex.EncodeToString(sum[:])
}
