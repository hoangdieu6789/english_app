package service

import (
	"context"
	"errors"
	"fmt"
	"net/mail"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"

	"englishapp/backend/internal/domain"
	"englishapp/backend/internal/rbac"
	"englishapp/backend/internal/repository"
	"englishapp/backend/pkg/config"
)

// Admin console rules (SUB-001 P1). The route middleware already checked the permission;
// these are the rules about WHO may be changed:
//   - nobody acts on their own account (role, disable, sessions);
//   - an actor changes or disables only users ranked below them (rbac.Rank): an admin can
//     never touch another admin or the owner, and the owner cannot be changed through the API
//     at all (so there is always an owner);
//   - roles set through the API are learner, teacher (P4) or admin, by the owner only
//     (admin.roles.write); owner only via `api set-owner`; invites give learner or admin;
//   - every change is written to the audit log in the same transaction; a role change or a
//     disable also revokes every refresh token of the account.
var (
	ErrUserNotFound     = errors.New("user not found")
	ErrInviteNotFound   = errors.New("invite not found or already revoked")
	ErrSelfAction       = errors.New("you cannot do this to your own account")
	ErrOutranked        = errors.New("you cannot change a user with the same or a higher role")
	ErrRoleNotAllowed   = errors.New("this role cannot be set here")
	ErrInviteRoleDenied = errors.New("only the owner can invite an admin")
	ErrInviteBadInput   = errors.New("invalid invite")
	ErrOwnerExists      = errors.New("another account is already the owner")
	ErrOwnerDisabled    = errors.New("the account is disabled")
)

// Actor is who does an admin action: the signed-in user, their role (read from the DB by
// RequirePermission) and the client IP for the audit log.
type Actor struct {
	ID    uuid.UUID
	Role  rbac.Role
	IP    string
	Email string // filled from the actor's row inside the transaction (lockActor)
}

// Admin list page sizes.
const (
	AdminDefaultPageSize = 25
	AdminMaxPageSize     = 100
)

// Invite limits.
const (
	InviteDefaultDays = 7
	InviteMaxDays     = 90
	InviteMaxUses     = 500
	InviteMaxNote     = 200
)

type AdminService struct {
	repo repository.AdminRepository
	tx   repository.AdminTxRunner
	cfg  *config.Config
	now  func() time.Time
}

func NewAdminService(repo repository.AdminRepository, tx repository.AdminTxRunner, cfg *config.Config) *AdminService {
	return &AdminService{repo: repo, tx: tx, cfg: cfg, now: time.Now}
}

// Page turns a 1-based page and a page size into limit/offset (defaults and caps applied).
func Page(page, size int) (limit, offset, normPage, normSize int) {
	if size <= 0 {
		size = AdminDefaultPageSize
	}
	if size > AdminMaxPageSize {
		size = AdminMaxPageSize
	}
	if page < 1 {
		page = 1
	}
	if page > 10000 {
		page = 10000
	}
	return size, (page - 1) * size, page, size
}

func (s *AdminService) ListUsers(ctx context.Context, f domain.UserFilter) ([]domain.AdminUser, int64, error) {
	return s.repo.ListUsers(ctx, f)
}

// UserDetail is one user with their usage.
type UserDetail struct {
	User  *domain.User
	Usage *domain.UserUsage
}

func (s *AdminService) GetUser(ctx context.Context, id uuid.UUID) (*UserDetail, error) {
	u, err := s.repo.GetUser(ctx, id)
	if errors.Is(err, repository.ErrNotFound) {
		return nil, ErrUserNotFound
	}
	if err != nil {
		return nil, err
	}
	usage, err := s.repo.UserUsage(ctx, id)
	if err != nil {
		return nil, err
	}
	return &UserDetail{User: u, Usage: usage}, nil
}

func (s *AdminService) Overview(ctx context.Context) (*domain.AdminOverview, error) {
	return s.repo.Overview(ctx)
}

func (s *AdminService) ListAudit(ctx context.Context, f domain.AuditFilter) ([]domain.AuditEntry, int64, error) {
	return s.repo.ListAudit(ctx, f)
}

// mayAct checks the target rules for actor on target (locked row).
func mayAct(actor Actor, target *domain.User) error {
	if actor.ID == target.ID {
		return ErrSelfAction
	}
	if rbac.Rank(rbac.Role(target.Role)) >= rbac.Rank(actor.Role) {
		return ErrOutranked
	}
	return nil
}

// lockActor re-reads the acting admin's row FOR SHARE inside the transaction and re-checks
// permission p with the role found there (not the one read by the route middleware a moment
// earlier): an admin demoted or disabled while the request is in flight gets ErrOutranked,
// and a demotion running at the same time waits for this transaction. The returned Actor has
// the fresh role and the e-mail.
func lockActor(ctx context.Context, r repository.AdminRepository, actor Actor, p rbac.Permission) (Actor, error) {
	row, err := r.LockActor(ctx, actor.ID)
	if errors.Is(err, repository.ErrNotFound) {
		return Actor{}, ErrOutranked
	}
	if err != nil {
		return Actor{}, err
	}
	if row.Disabled() || !rbac.Can(rbac.Role(row.Role), p) {
		return Actor{}, ErrOutranked
	}
	actor.Role, actor.Email = rbac.Role(row.Role), row.Email
	return actor, nil
}

// lockTarget locks the target user row and checks mayAct.
func lockTarget(ctx context.Context, r repository.AdminRepository, actor Actor, id uuid.UUID) (*domain.User, error) {
	target, err := r.LockUser(ctx, id)
	if errors.Is(err, repository.ErrNotFound) {
		return nil, ErrUserNotFound
	}
	if err != nil {
		return nil, err
	}
	if err := mayAct(actor, target); err != nil {
		return nil, err
	}
	return target, nil
}

func cleanReason(reason string) string {
	reason = strings.TrimSpace(reason)
	if utf8.RuneCountInString(reason) > InviteMaxNote {
		reason = string([]rune(reason)[:InviteMaxNote])
	}
	return reason
}

// SetRole sets a user's role (learner, teacher or admin) and signs them out everywhere. A
// teacher demoted to learner keeps their classes in the database, but every teacher route
// refuses them (403) and nobody can join their classes until they are a teacher again.
// Setting the
// role they already have changes nothing and writes no audit row.
func (s *AdminService) SetRole(ctx context.Context, actor Actor, id uuid.UUID, role rbac.Role, reason string) error {
	if !rbac.Can(actor.Role, rbac.RolesWrite) {
		return ErrOutranked
	}
	if !rbac.Assignable(role) {
		return ErrRoleNotAllowed
	}
	return s.tx.InTx(ctx, func(r repository.AdminRepository) error {
		actor, err := lockActor(ctx, r, actor, rbac.RolesWrite)
		if err != nil {
			return err
		}
		target, err := lockTarget(ctx, r, actor, id)
		if err != nil {
			return err
		}
		if target.Role == string(role) {
			return nil
		}
		if err := r.SetRole(ctx, id, string(role)); err != nil {
			return fmt.Errorf("set role: %w", err)
		}
		if err := r.RevokeSessions(ctx, id); err != nil {
			return fmt.Errorf("revoke sessions: %w", err)
		}
		return r.InsertAudit(ctx, domain.AuditRecord{
			ActorID: &actor.ID, Action: AuditUserRoleSet, TargetType: "user", TargetID: id.String(),
			Detail: map[string]any{"from": target.Role, "to": string(role), "reason": cleanReason(reason)},
			IP:     actor.IP,
		})
	})
}

// SetDisabled disables (revoking every refresh token) or enables an account. Doing what is
// already the case changes nothing and writes no audit row.
func (s *AdminService) SetDisabled(ctx context.Context, actor Actor, id uuid.UUID, disabled bool, reason string) error {
	return s.tx.InTx(ctx, func(r repository.AdminRepository) error {
		actor, err := lockActor(ctx, r, actor, rbac.UsersWrite)
		if err != nil {
			return err
		}
		target, err := lockTarget(ctx, r, actor, id)
		if err != nil {
			return err
		}
		if target.Disabled() == disabled {
			return nil
		}
		if err := r.SetDisabled(ctx, id, disabled); err != nil {
			return fmt.Errorf("set disabled: %w", err)
		}
		action := AuditUserEnable
		if disabled {
			action = AuditUserDisable
			if err := r.RevokeSessions(ctx, id); err != nil {
				return fmt.Errorf("revoke sessions: %w", err)
			}
		}
		return r.InsertAudit(ctx, domain.AuditRecord{
			ActorID: &actor.ID, Action: action, TargetType: "user", TargetID: id.String(),
			Detail: map[string]any{"reason": cleanReason(reason)}, IP: actor.IP,
		})
	})
}

// RevokeSessions signs a user out on every device (their access token still works until it
// expires, at most 15 minutes, on learner routes).
func (s *AdminService) RevokeSessions(ctx context.Context, actor Actor, id uuid.UUID) error {
	return s.tx.InTx(ctx, func(r repository.AdminRepository) error {
		actor, err := lockActor(ctx, r, actor, rbac.UsersWrite)
		if err != nil {
			return err
		}
		if _, err := lockTarget(ctx, r, actor, id); err != nil {
			return err
		}
		if err := r.RevokeSessions(ctx, id); err != nil {
			return fmt.Errorf("revoke sessions: %w", err)
		}
		return r.InsertAudit(ctx, domain.AuditRecord{
			ActorID: &actor.ID, Action: AuditUserRevoke, TargetType: "user", TargetID: id.String(), IP: actor.IP,
		})
	})
}

// InviteInput is what an admin fills in to create an invite.
type InviteInput struct {
	Email   string // optional: only this e-mail can use it
	Role    rbac.Role
	MaxUses int // 0 = 1
	Days    int // valid for; 0 = InviteDefaultDays
	Note    string
	// Label (optional): cohort / channel copied to the new account's signup_source, e.g.
	// "founding", "tutor:lan". Trimmed and lower-cased; then [a-z0-9:_-], at most 40.
	Label string
}

// InviteMaxLabel is the longest invite label (the DB CHECK says the same).
const InviteMaxLabel = 40

var inviteLabelRE = regexp.MustCompile(`^[a-z0-9:_-]{1,40}$`)

// ErrInviteBadLabel is an invite label outside [a-z0-9:_-]{1,40} (still an ErrInviteBadInput).
var ErrInviteBadLabel = fmt.Errorf("%w: label must be 1-40 of a-z 0-9 : _ -", ErrInviteBadInput)

// NormalizeInviteLabel trims and lower-cases a label and checks it; "" stays "" (no label).
func NormalizeInviteLabel(label string) (string, error) {
	label = strings.ToLower(strings.TrimSpace(label))
	if label == "" {
		return "", nil
	}
	if !inviteLabelRE.MatchString(label) {
		return "", ErrInviteBadLabel
	}
	return label, nil
}

// CreatedInvite is a new invite with its raw token and link: shown once, never stored.
type CreatedInvite struct {
	Invite *domain.Invite
	Token  string
	Link   string
}

// CreateInvite creates an invite. Admin invites need the owner (admin.roles.write), an
// e-mail and a single use.
func (s *AdminService) CreateInvite(ctx context.Context, actor Actor, in InviteInput) (*CreatedInvite, error) {
	if in.Role == "" {
		in.Role = rbac.Learner
	}
	if !rbac.InviteRole(in.Role) {
		return nil, ErrRoleNotAllowed
	}
	email := NormalizeEmail(in.Email)
	if email != "" {
		if a, err := mail.ParseAddress(email); err != nil || a.Address != email {
			return nil, ErrInviteBadInput
		}
	}
	if in.MaxUses == 0 {
		in.MaxUses = 1
	}
	if in.Days == 0 {
		in.Days = InviteDefaultDays
	}
	note := strings.TrimSpace(in.Note)
	if in.MaxUses < 1 || in.MaxUses > InviteMaxUses || in.Days < 1 || in.Days > InviteMaxDays ||
		utf8.RuneCountInString(note) > InviteMaxNote {
		return nil, ErrInviteBadInput
	}
	if in.Role == rbac.Admin {
		if !rbac.Can(actor.Role, rbac.RolesWrite) {
			return nil, ErrInviteRoleDenied
		}
		if email == "" || in.MaxUses != 1 {
			return nil, ErrInviteBadInput
		}
	}
	label, err := NormalizeInviteLabel(in.Label)
	if err != nil {
		return nil, err
	}
	raw, err := generateRandomToken()
	if err != nil {
		return nil, fmt.Errorf("generate invite token: %w", err)
	}
	var inv *domain.Invite
	err = s.tx.InTx(ctx, func(r repository.AdminRepository) error {
		actor, err := lockActor(ctx, r, actor, rbac.InvitesWrite)
		if err != nil {
			return err
		}
		if in.Role == rbac.Admin && !rbac.Can(actor.Role, rbac.RolesWrite) {
			return ErrInviteRoleDenied
		}
		inv, err = r.CreateInvite(ctx, domain.NewInvite{
			TokenHash: hashToken(raw), Email: email, Role: string(in.Role), MaxUses: in.MaxUses,
			Note: note, Label: label, CreatedBy: actor.ID, ExpiresAt: s.now().Add(time.Duration(in.Days) * 24 * time.Hour),
		})
		if err != nil {
			return fmt.Errorf("create invite: %w", err)
		}
		inv.CreatedByEmail = actor.Email
		// No plain e-mail in the audit log: a bound e-mail is kept masked only.
		return r.InsertAudit(ctx, domain.AuditRecord{
			ActorID: &actor.ID, Action: AuditInviteCreate, TargetType: "invite", TargetID: inv.ID.String(),
			Detail: map[string]any{
				"email": MaskEmail(email), "role": string(in.Role), "maxUses": in.MaxUses,
				"expiresAt": inv.ExpiresAt.UTC().Format(time.RFC3339), "note": note, "label": label,
			},
			IP: actor.IP,
		})
	})
	if err != nil {
		return nil, err
	}
	return &CreatedInvite{Invite: inv, Token: raw, Link: s.InviteLink(raw)}, nil
}

// InviteLink is the sign-up link of an invite token.
func (s *AdminService) InviteLink(raw string) string {
	origin := ""
	if s.cfg != nil {
		origin = strings.TrimRight(s.cfg.FrontendOrigin, "/")
	}
	return origin + "/register#invite=" + raw
}

func (s *AdminService) ListInvites(ctx context.Context) ([]domain.Invite, error) {
	return s.repo.ListInvites(ctx)
}

// RevokeInvite stops an invite from working. An admin invite (it would give admin rights) can
// only be revoked by the owner (admin.roles.write), like it can only be created by the owner.
func (s *AdminService) RevokeInvite(ctx context.Context, actor Actor, id uuid.UUID) error {
	return s.tx.InTx(ctx, func(r repository.AdminRepository) error {
		actor, err := lockActor(ctx, r, actor, rbac.InvitesWrite)
		if err != nil {
			return err
		}
		cur, err := r.GetInviteForUpdate(ctx, id)
		if errors.Is(err, repository.ErrNotFound) {
			return ErrInviteNotFound
		}
		if err != nil {
			return fmt.Errorf("load invite: %w", err)
		}
		if cur.Role == string(rbac.Admin) && !rbac.Can(actor.Role, rbac.RolesWrite) {
			return ErrInviteRoleDenied
		}
		inv, err := r.RevokeInvite(ctx, id)
		if errors.Is(err, repository.ErrNotFound) {
			return ErrInviteNotFound
		}
		if err != nil {
			return fmt.Errorf("revoke invite: %w", err)
		}
		return r.InsertAudit(ctx, domain.AuditRecord{
			ActorID: &actor.ID, Action: AuditInviteRevoke, TargetType: "invite", TargetID: id.String(),
			Detail: map[string]any{"email": MaskEmail(inv.Email), "role": inv.Role}, IP: actor.IP,
		})
	})
}

// SetOwner makes the account with email the owner: the one-off bootstrap command
// (`api set-owner <email>`), run by whoever can exec into the API container. It is
// idempotent (already the owner → nothing changes), never demotes anyone, refuses when
// another account is already the owner or the account is disabled, and is audited with no
// actor. Returns whether something changed.
func (s *AdminService) SetOwner(ctx context.Context, email string) (bool, error) {
	email = NormalizeEmail(email)
	changed := false
	err := s.tx.InTx(ctx, func(r repository.AdminRepository) error {
		u, err := r.LockUserByEmail(ctx, email)
		if errors.Is(err, repository.ErrNotFound) {
			return ErrUserNotFound
		}
		if err != nil {
			return err
		}
		if u.Role == string(rbac.Owner) {
			return nil
		}
		owners, err := r.ListOwners(ctx)
		if err != nil {
			return err
		}
		if len(owners) > 0 {
			return fmt.Errorf("%w (%s)", ErrOwnerExists, owners[0].Email)
		}
		if u.Disabled() {
			return ErrOwnerDisabled
		}
		from := u.Role
		if err := r.SetRole(ctx, u.ID, string(rbac.Owner)); err != nil {
			// users_one_owner: another set-owner won the race between ListOwners and here.
			if repository.IsUniqueViolation(err) {
				return fmt.Errorf("%w (made owner at the same moment by another run; check with SELECT email FROM users WHERE role = 'owner')", ErrOwnerExists)
			}
			return err
		}
		changed = true
		return r.InsertAudit(ctx, domain.AuditRecord{
			Action: AuditOwnerBootstrap, TargetType: "user", TargetID: u.ID.String(),
			Detail: map[string]any{"from": from, "to": string(rbac.Owner), "via": "cli"},
		})
	})
	return changed, err
}
