package service

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"

	"englishapp/backend/internal/domain"
	"englishapp/backend/internal/repository"
)

var (
	// ErrInviteInvalid: the invite is unknown, revoked, expired or used up. One error for all
	// four, so a guessed token learns nothing.
	ErrInviteInvalid = errors.New("invalid or expired invite")
	// ErrInviteEmailMismatch: the invite is valid but bound to another e-mail.
	ErrInviteEmailMismatch = errors.New("invite is for another e-mail")
)

// Audit actions written by the invite flow and the admin console.
const (
	AuditInviteCreate   = "invite.create"
	AuditInviteRevoke   = "invite.revoke"
	AuditInviteRedeem   = "invite.redeem"
	AuditUserRoleSet    = "user.role.set"
	AuditUserDisable    = "user.disable"
	AuditUserEnable     = "user.enable"
	AuditUserRevoke     = "user.sessions.revoke"
	AuditOwnerBootstrap = "owner.bootstrap"
)

// EnableInvites turns on sign-up with an invite (RegisterWithInvite, CheckInvite).
func (s *AuthService) EnableInvites(repo repository.AdminRepository, tx repository.AdminTxRunner) {
	s.adminRepo, s.adminTx = repo, tx
}

// CheckInvite returns the invite of a token when it can be used now (the sign-up page shows
// who it is for). ErrInviteInvalid otherwise.
func (s *AuthService) CheckInvite(ctx context.Context, rawToken string) (*domain.Invite, error) {
	rawToken = strings.TrimSpace(rawToken)
	if s.adminRepo == nil || rawToken == "" {
		return nil, ErrInviteInvalid
	}
	inv, err := s.adminRepo.GetInviteByHash(ctx, hashToken(rawToken))
	if errors.Is(err, repository.ErrNotFound) {
		return nil, ErrInviteInvalid
	}
	if err != nil {
		return nil, fmt.Errorf("get invite: %w", err)
	}
	if inv.Status(time.Now()) != "active" {
		return nil, ErrInviteInvalid
	}
	return inv, nil
}

// createInvited uses one use of the invite and creates the account with the invite's role,
// in one transaction with the audit row (a failed create gives the use back).
func (s *AuthService) createInvited(ctx context.Context, email, passwordHash, rawToken, ip string) (*domain.User, error) {
	hash := hashToken(rawToken)
	var user *domain.User
	err := s.adminTx.InTx(ctx, func(r repository.AdminRepository) error {
		inv, err := r.RedeemInvite(ctx, hash, email)
		if errors.Is(err, repository.ErrNotFound) {
			// Tell a wrong e-mail apart from a dead invite (only to someone holding the token).
			if cur, gerr := r.GetInviteByHash(ctx, hash); gerr == nil &&
				cur.Status(time.Now()) == "active" && cur.Email != "" && cur.Email != email {
				return ErrInviteEmailMismatch
			}
			return ErrInviteInvalid
		}
		if err != nil {
			return fmt.Errorf("redeem invite: %w", err)
		}
		user, err = r.CreateUserWithRole(ctx, email, passwordHash, inv.Role, inv.Label, TermsVersion)
		if err != nil {
			return err
		}
		return r.InsertAudit(ctx, domain.AuditRecord{
			ActorID: &user.ID, Action: AuditInviteRedeem, TargetType: "invite", TargetID: inv.ID.String(),
			// The new account is the actor (actor_id = user id); no e-mail in the audit log.
			Detail: map[string]any{"userId": user.ID.String(), "role": inv.Role, "label": inv.Label},
			IP:     ip,
		})
	})
	if err != nil {
		return nil, err
	}
	return user, nil
}

// MaskEmail hides most of the local part ("david@gmail.com" → "d***@gmail.com") for the
// public invite check.
func MaskEmail(email string) string {
	at := strings.LastIndex(email, "@")
	if at <= 0 {
		return ""
	}
	return email[:1] + "***" + email[at:]
}
