package repository

import (
	"context"
	"encoding/json"
	"errors"
	"net/netip"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/jackc/pgx/v5/pgxpool"

	"englishapp/backend/internal/domain"
	"englishapp/backend/internal/repository/sqlcgen"
)

// UserAccess is what RequirePermission needs about the signed-in user.
type UserAccess struct {
	Role     string
	Disabled bool
}

// AccessRepository reads a user's role and status (one primary-key read per admin request).
type AccessRepository interface {
	GetAccess(ctx context.Context, id uuid.UUID) (UserAccess, error) // ErrNotFound when gone
}

// LastSeenToucher records a sign-in or refresh (users.last_seen_at). userRepository has it;
// the auth service uses it when its UserRepository does (test fakes need not).
type LastSeenToucher interface {
	TouchLastSeen(ctx context.Context, id uuid.UUID) error
}

func (r *userRepository) TouchLastSeen(ctx context.Context, id uuid.UUID) error {
	return r.q.TouchUserLastSeen(ctx, id)
}

func (r *userRepository) GetAccess(ctx context.Context, id uuid.UUID) (UserAccess, error) {
	row, err := r.q.GetUserAccess(ctx, id)
	if errors.Is(err, pgx.ErrNoRows) {
		return UserAccess{}, ErrNotFound
	}
	if err != nil {
		return UserAccess{}, err
	}
	return UserAccess{Role: row.Role, Disabled: row.DisabledAt.Valid}, nil
}

// NewAccessRepository returns the users table as an AccessRepository.
func NewAccessRepository(pool *pgxpool.Pool) AccessRepository {
	return &userRepository{q: sqlcgen.New(pool)}
}

// AdminRepository is the data of the admin console, the audit log and invites.
type AdminRepository interface {
	ListUsers(ctx context.Context, f domain.UserFilter) ([]domain.AdminUser, int64, error)
	GetUser(ctx context.Context, id uuid.UUID) (*domain.User, error) // ErrNotFound
	UserUsage(ctx context.Context, id uuid.UUID) (*domain.UserUsage, error)
	Overview(ctx context.Context) (*domain.AdminOverview, error)
	// LockUser reads the user FOR UPDATE (inside a transaction). ErrNotFound when gone.
	LockUser(ctx context.Context, id uuid.UUID) (*domain.User, error)
	// LockActor re-reads the acting admin FOR SHARE inside the transaction (ErrNotFound).
	LockActor(ctx context.Context, id uuid.UUID) (*domain.User, error)
	// GetInviteForUpdate locks one invite (ErrNotFound).
	GetInviteForUpdate(ctx context.Context, id uuid.UUID) (*domain.Invite, error)
	LockUserByEmail(ctx context.Context, email string) (*domain.User, error) // ErrNotFound
	ListOwners(ctx context.Context) ([]domain.User, error)
	SetRole(ctx context.Context, id uuid.UUID, role string) error
	SetDisabled(ctx context.Context, id uuid.UUID, disabled bool) error
	RevokeSessions(ctx context.Context, id uuid.UUID) error
	InsertAudit(ctx context.Context, rec domain.AuditRecord) error
	ListAudit(ctx context.Context, f domain.AuditFilter) ([]domain.AuditEntry, int64, error)
	CreateInvite(ctx context.Context, in domain.NewInvite) (*domain.Invite, error)
	ListInvites(ctx context.Context) ([]domain.Invite, error)
	RevokeInvite(ctx context.Context, id uuid.UUID) (*domain.Invite, error) // ErrNotFound
	GetInviteByHash(ctx context.Context, tokenHash string) (*domain.Invite, error)
	// RedeemInvite uses one use of a valid invite for email; ErrNotFound when the invite is
	// unknown, revoked, expired, used up or bound to another e-mail.
	RedeemInvite(ctx context.Context, tokenHash, email string) (*domain.Invite, error)
	// CreateUserWithRole creates an invited account: the invite's role and label (signup_source,
	// "" = NULL) and the consent record (terms_accepted_at = now(), termsVersion).
	CreateUserWithRole(ctx context.Context, email, passwordHash, role, signupSource, termsVersion string) (*domain.User, error)
}

// AdminTxRunner runs multi-step admin writes (change + session revoke + audit row) in one
// transaction.
type AdminTxRunner interface {
	InTx(ctx context.Context, fn func(r AdminRepository) error) error
}

type adminRepository struct{ q *sqlcgen.Queries }

func NewAdminRepository(pool *pgxpool.Pool) AdminRepository {
	return &adminRepository{q: sqlcgen.New(pool)}
}

type adminTxRunner struct{ pool *pgxpool.Pool }

func NewAdminTxRunner(pool *pgxpool.Pool) AdminTxRunner { return adminTxRunner{pool: pool} }

func (a adminTxRunner) InTx(ctx context.Context, fn func(r AdminRepository) error) error {
	return WithTx(ctx, a.pool, func(q *sqlcgen.Queries) error { return fn(&adminRepository{q: q}) })
}

// likePattern escapes the LIKE wildcards of a search (the query uses ESCAPE '\').
func likePattern(s string) pgtype.Text {
	s = strings.TrimSpace(s)
	if s == "" {
		return pgtype.Text{}
	}
	s = strings.NewReplacer(`\`, `\\`, `%`, `\%`, `_`, `\_`).Replace(s)
	return pgtype.Text{String: s, Valid: true}
}

func optText(s string) pgtype.Text { return pgtype.Text{String: s, Valid: s != ""} }

func optBool(b *bool) pgtype.Bool {
	if b == nil {
		return pgtype.Bool{}
	}
	return pgtype.Bool{Bool: *b, Valid: true}
}

func optUUID(id *uuid.UUID) pgtype.UUID {
	if id == nil {
		return pgtype.UUID{}
	}
	return pgtype.UUID{Bytes: *id, Valid: true}
}

func uuidPtr(id pgtype.UUID) *uuid.UUID {
	if !id.Valid {
		return nil
	}
	v := uuid.UUID(id.Bytes)
	return &v
}

func (r *adminRepository) ListUsers(ctx context.Context, f domain.UserFilter) ([]domain.AdminUser, int64, error) {
	q, role, disabled := likePattern(f.Query), optText(f.Role), optBool(f.Disabled)
	total, err := r.q.AdminCountUsers(ctx, sqlcgen.AdminCountUsersParams{Q: q, Role: role, Disabled: disabled})
	if err != nil {
		return nil, 0, err
	}
	rows, err := r.q.AdminListUsers(ctx, sqlcgen.AdminListUsersParams{
		Q: q, Role: role, Disabled: disabled, PageSize: int32(f.Limit), PageOffset: int32(f.Offset),
	})
	if err != nil {
		return nil, 0, err
	}
	out := make([]domain.AdminUser, 0, len(rows))
	for _, row := range rows {
		out = append(out, domain.AdminUser{
			ID: row.ID, Email: row.Email, Role: row.Role, DisabledAt: timePtr(row.DisabledAt),
			LastSeenAt: timePtr(row.LastSeenAt), CreatedAt: row.CreatedAt.Time, Attempts: row.Attempts,
			Attempts7d: row.Attempts7d, ActivatedAt: timePtr(row.FirstAttemptAt), SignupSource: row.SignupSource.String,
		})
	}
	return out, total, nil
}

func (r *adminRepository) GetUser(ctx context.Context, id uuid.UUID) (*domain.User, error) {
	row, err := r.q.GetUserByID(ctx, id)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	return toDomainUser(row), nil
}

func (r *adminRepository) UserUsage(ctx context.Context, id uuid.UUID) (*domain.UserUsage, error) {
	row, err := r.q.AdminUserStats(ctx, id)
	if err != nil {
		return nil, err
	}
	return &domain.UserUsage{
		AttemptsTotal: row.AttemptsTotal, Attempts7d: row.Attempts7d, LastAttemptAt: timePtr(row.LastAttemptAt), ActivatedAt: timePtr(row.FirstAttemptAt),
		Lessons: row.Lessons, ReviewWords: row.ReviewWords, GamePlays: row.GamePlays, LiveSessions: row.LiveSessions,
	}, nil
}

func (r *adminRepository) Overview(ctx context.Context) (*domain.AdminOverview, error) {
	row, err := r.q.AdminOverviewStats(ctx)
	if err != nil {
		return nil, err
	}
	return &domain.AdminOverview{
		UsersTotal: row.UsersTotal, Admins: row.Admins, Disabled: row.Disabled, New7d: row.New7d,
		Active7d: row.Active7d, AttemptsToday: row.AttemptsToday, Attempts7d: row.Attempts7d, Lessons7d: row.Lessons7d,
	}, nil
}

func (r *adminRepository) LockUser(ctx context.Context, id uuid.UUID) (*domain.User, error) {
	row, err := r.q.AdminLockUser(ctx, id)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	return &domain.User{ID: row.ID, Email: row.Email, Role: row.Role, DisabledAt: timePtr(row.DisabledAt)}, nil
}

func (r *adminRepository) LockUserByEmail(ctx context.Context, email string) (*domain.User, error) {
	row, err := r.q.AdminLockUserByEmail(ctx, email)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	return &domain.User{ID: row.ID, Email: row.Email, Role: row.Role, DisabledAt: timePtr(row.DisabledAt)}, nil
}

func (r *adminRepository) ListOwners(ctx context.Context) ([]domain.User, error) {
	rows, err := r.q.AdminListOwners(ctx)
	if err != nil {
		return nil, err
	}
	out := make([]domain.User, 0, len(rows))
	for _, row := range rows {
		out = append(out, domain.User{ID: row.ID, Email: row.Email, Role: "owner"})
	}
	return out, nil
}

func (r *adminRepository) SetRole(ctx context.Context, id uuid.UUID, role string) error {
	return r.q.AdminSetUserRole(ctx, sqlcgen.AdminSetUserRoleParams{ID: id, Role: role})
}

func (r *adminRepository) SetDisabled(ctx context.Context, id uuid.UUID, disabled bool) error {
	return r.q.AdminSetUserDisabled(ctx, sqlcgen.AdminSetUserDisabledParams{ID: id, Disabled: disabled})
}

func (r *adminRepository) RevokeSessions(ctx context.Context, id uuid.UUID) error {
	return r.q.RevokeAllUserRefreshTokens(ctx, id)
}

func (r *adminRepository) InsertAudit(ctx context.Context, rec domain.AuditRecord) error {
	detail := []byte("{}")
	if len(rec.Detail) > 0 {
		b, err := json.Marshal(rec.Detail)
		if err != nil {
			return err
		}
		detail = b
	}
	var ip *netip.Addr
	if a, err := netip.ParseAddr(strings.TrimSpace(rec.IP)); err == nil {
		ip = &a
	}
	_, err := r.q.InsertAudit(ctx, sqlcgen.InsertAuditParams{
		ActorID: optUUID(rec.ActorID), Action: rec.Action, TargetType: rec.TargetType,
		TargetID: rec.TargetID, Detail: detail, Ip: ip,
	})
	return err
}

func (r *adminRepository) ListAudit(ctx context.Context, f domain.AuditFilter) ([]domain.AuditEntry, int64, error) {
	actor, tt, tid, action := optUUID(f.ActorID), optText(f.TargetType), optText(f.TargetID), optText(f.Action)
	total, err := r.q.CountAudit(ctx, sqlcgen.CountAuditParams{ActorID: actor, TargetType: tt, TargetID: tid, Action: action})
	if err != nil {
		return nil, 0, err
	}
	rows, err := r.q.ListAudit(ctx, sqlcgen.ListAuditParams{
		ActorID: actor, TargetType: tt, TargetID: tid, Action: action,
		PageSize: int32(f.Limit), PageOffset: int32(f.Offset),
	})
	if err != nil {
		return nil, 0, err
	}
	out := make([]domain.AuditEntry, 0, len(rows))
	for _, row := range rows {
		out = append(out, domain.AuditEntry{
			ID: row.ID, ActorID: uuidPtr(row.ActorID), ActorEmail: row.ActorEmail.String,
			Action: row.Action, TargetType: row.TargetType, TargetID: row.TargetID,
			TargetEmail: row.TargetEmail.String, Detail: json.RawMessage(row.Detail), CreatedAt: row.CreatedAt.Time,
		})
	}
	return out, total, nil
}

func toDomainInvite(row sqlcgen.Invite) *domain.Invite {
	return &domain.Invite{
		ID: row.ID, Email: row.Email.String, Role: row.Role, MaxUses: int(row.MaxUses), Uses: int(row.Uses),
		Note: row.Note, Label: row.Label.String, CreatedBy: uuidPtr(row.CreatedBy), ExpiresAt: row.ExpiresAt.Time,
		RevokedAt: timePtr(row.RevokedAt), CreatedAt: row.CreatedAt.Time,
	}
}

func (r *adminRepository) CreateInvite(ctx context.Context, in domain.NewInvite) (*domain.Invite, error) {
	row, err := r.q.CreateInvite(ctx, sqlcgen.CreateInviteParams{
		TokenHash: in.TokenHash, Email: optText(in.Email), Role: in.Role, MaxUses: int32(in.MaxUses),
		Note: in.Note, Label: optText(in.Label), CreatedBy: optUUID(&in.CreatedBy),
		ExpiresAt: pgtype.Timestamptz{Time: in.ExpiresAt, Valid: true},
	})
	if err != nil {
		return nil, err
	}
	return toDomainInvite(row), nil
}

func (r *adminRepository) ListInvites(ctx context.Context) ([]domain.Invite, error) {
	rows, err := r.q.ListInvites(ctx)
	if err != nil {
		return nil, err
	}
	out := make([]domain.Invite, 0, len(rows))
	for _, row := range rows {
		out = append(out, domain.Invite{
			ID: row.ID, Email: row.Email.String, Role: row.Role, MaxUses: int(row.MaxUses), Uses: int(row.Uses),
			Note: row.Note, Label: row.Label.String, CreatedBy: uuidPtr(row.CreatedBy), CreatedByEmail: row.CreatedByEmail.String,
			ExpiresAt: row.ExpiresAt.Time, RevokedAt: timePtr(row.RevokedAt), CreatedAt: row.CreatedAt.Time,
		})
	}
	return out, nil
}

func (r *adminRepository) RevokeInvite(ctx context.Context, id uuid.UUID) (*domain.Invite, error) {
	row, err := r.q.RevokeInvite(ctx, id)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	now := time.Now()
	return &domain.Invite{ID: row.ID, Email: row.Email.String, Role: row.Role, RevokedAt: &now}, nil
}

func (r *adminRepository) GetInviteByHash(ctx context.Context, tokenHash string) (*domain.Invite, error) {
	row, err := r.q.GetInviteByHash(ctx, tokenHash)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	return toDomainInvite(row), nil
}

func (r *adminRepository) RedeemInvite(ctx context.Context, tokenHash, email string) (*domain.Invite, error) {
	row, err := r.q.RedeemInvite(ctx, sqlcgen.RedeemInviteParams{TokenHash: tokenHash, Email: email})
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	return toDomainInvite(row), nil
}

func (r *adminRepository) CreateUserWithRole(ctx context.Context, email, passwordHash, role, signupSource, termsVersion string) (*domain.User, error) {
	row, err := r.q.CreateUserWithRole(ctx, sqlcgen.CreateUserWithRoleParams{
		Email: email, PasswordHash: passwordHash, Role: role,
		SignupSource: optText(signupSource), TermsVersion: pgtype.Text{String: termsVersion, Valid: true},
	})
	if err != nil {
		return nil, err
	}
	return toDomainUser(row), nil
}

func (r *adminRepository) LockActor(ctx context.Context, id uuid.UUID) (*domain.User, error) {
	row, err := r.q.AdminLockActor(ctx, id)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	return &domain.User{ID: row.ID, Email: row.Email, Role: row.Role, DisabledAt: timePtr(row.DisabledAt)}, nil
}

func (r *adminRepository) GetInviteForUpdate(ctx context.Context, id uuid.UUID) (*domain.Invite, error) {
	row, err := r.q.GetInviteForUpdate(ctx, id)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	return toDomainInvite(row), nil
}
