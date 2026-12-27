package repository

import (
	"context"
	"errors"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/jackc/pgx/v5/pgxpool"

	"englishapp/backend/internal/domain"
	"englishapp/backend/internal/repository/sqlcgen"
)

var ErrNotFound = errors.New("not found")

// IsUniqueViolation reports a Postgres unique-constraint error (SQLSTATE 23505), e.g. two
// registrations of one e-mail at the same moment.
func IsUniqueViolation(err error) bool {
	var pgErr *pgconn.PgError
	return errors.As(err, &pgErr) && pgErr.Code == "23505"
}

type UserRepository interface {
	// Create stores the account with its consent record (terms_accepted_at = now(),
	// termsVersion: the version of the terms + privacy text the person accepted).
	Create(ctx context.Context, email, passwordHash, termsVersion string) (*domain.User, error)
	GetByEmail(ctx context.Context, email string) (*domain.User, error)
	GetByID(ctx context.Context, id uuid.UUID) (*domain.User, error)
	UpdatePassword(ctx context.Context, id uuid.UUID, passwordHash string) error
	// UpdateGoals sets the self-estimated and target bands (nil clears).
	UpdateGoals(ctx context.Context, id uuid.UUID, selfBand, targetBand *float32) error
	UpdateLang(ctx context.Context, id uuid.UUID, lang string) error
}

type userRepository struct {
	q *sqlcgen.Queries
}

func NewUserRepository(pool *pgxpool.Pool) UserRepository {
	return &userRepository{q: sqlcgen.New(pool)}
}

func (r *userRepository) Create(ctx context.Context, email, passwordHash, termsVersion string) (*domain.User, error) {
	row, err := r.q.CreateUser(ctx, sqlcgen.CreateUserParams{
		Email: email, PasswordHash: passwordHash, TermsVersion: pgtype.Text{String: termsVersion, Valid: true},
	})
	if err != nil {
		return nil, err
	}
	return toDomainUser(row), nil
}

func (r *userRepository) GetByEmail(ctx context.Context, email string) (*domain.User, error) {
	row, err := r.q.GetUserByEmail(ctx, email)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, ErrNotFound
		}
		return nil, err
	}
	return toDomainUser(row), nil
}

func (r *userRepository) GetByID(ctx context.Context, id uuid.UUID) (*domain.User, error) {
	row, err := r.q.GetUserByID(ctx, id)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, ErrNotFound
		}
		return nil, err
	}
	return toDomainUser(row), nil
}

func (r *userRepository) UpdatePassword(ctx context.Context, id uuid.UUID, passwordHash string) error {
	return r.q.UpdateUserPassword(ctx, sqlcgen.UpdateUserPasswordParams{ID: id, PasswordHash: passwordHash})
}

func (r *userRepository) UpdateLang(ctx context.Context, id uuid.UUID, lang string) error {
	return r.q.UpdateUserLang(ctx, sqlcgen.UpdateUserLangParams{ID: id, Lang: lang})
}

// DailyGoalRepository saves the learner's daily goal. It is apart from UserRepository so the
// user fakes in tests need not implement it; userRepository implements both.
type DailyGoalRepository interface {
	UpdateDailyGoal(ctx context.Context, id uuid.UUID, goal int) error
}

// NewDailyGoalRepository returns the users table as a DailyGoalRepository.
func NewDailyGoalRepository(pool *pgxpool.Pool) DailyGoalRepository {
	return &userRepository{q: sqlcgen.New(pool)}
}

// UpdateDailyGoal sets users.daily_goal (the column has a CHECK for 5–50).
func (r *userRepository) UpdateDailyGoal(ctx context.Context, id uuid.UUID, goal int) error {
	return r.q.UpdateUserDailyGoal(ctx, sqlcgen.UpdateUserDailyGoalParams{ID: id, DailyGoal: int32(goal)})
}

// SampleVoiceRepository saves the learner's sample voice (apart from UserRepository, like
// DailyGoalRepository).
type SampleVoiceRepository interface {
	UpdateSampleVoice(ctx context.Context, id uuid.UUID, voice string) error
}

// NewSampleVoiceRepository returns the users table as a SampleVoiceRepository.
func NewSampleVoiceRepository(pool *pgxpool.Pool) SampleVoiceRepository {
	return &userRepository{q: sqlcgen.New(pool)}
}

// UpdateSampleVoice sets users.sample_voice; "" stores NULL (the default voice). The column
// has a CHECK for the allowed voices.
func (r *userRepository) UpdateSampleVoice(ctx context.Context, id uuid.UUID, voice string) error {
	return r.q.UpdateUserSampleVoice(ctx, sqlcgen.UpdateUserSampleVoiceParams{ID: id, SampleVoice: pgtype.Text{String: voice, Valid: voice != ""}})
}

func (r *userRepository) UpdateGoals(ctx context.Context, id uuid.UUID, selfBand, targetBand *float32) error {
	return r.q.UpdateUserGoals(ctx, sqlcgen.UpdateUserGoalsParams{ID: id, SelfBand: float4(selfBand), TargetBand: float4(targetBand)})
}

func float4(v *float32) pgtype.Float4 {
	if v == nil {
		return pgtype.Float4{}
	}
	return pgtype.Float4{Float32: *v, Valid: true}
}

func toDomainUser(row sqlcgen.User) *domain.User {
	u := &domain.User{
		ID:           row.ID,
		Email:        row.Email,
		PasswordHash: row.PasswordHash,
		CreatedAt:    row.CreatedAt.Time,
	}
	if row.Level.Valid {
		u.Level = &row.Level.String
	}
	if row.TargetGoal.Valid {
		u.TargetGoal = &row.TargetGoal.String
	}
	if row.SelfBand.Valid {
		u.SelfBand = &row.SelfBand.Float32
	}
	if row.TargetBand.Valid {
		u.TargetBand = &row.TargetBand.Float32
	}
	u.Lang = row.Lang
	u.DailyGoal = int(row.DailyGoal)
	if row.SampleVoice.Valid {
		u.SampleVoice = row.SampleVoice.String
	}
	u.Role = row.Role
	u.DisabledAt = timePtr(row.DisabledAt)
	u.LastSeenAt = timePtr(row.LastSeenAt)
	u.SignupSource = row.SignupSource.String
	u.TermsAcceptedAt = timePtr(row.TermsAcceptedAt)
	u.TermsVersion = row.TermsVersion.String
	return u
}

// timePtr is a nullable timestamptz as a *time.Time (nil when NULL).
func timePtr(t pgtype.Timestamptz) *time.Time {
	if !t.Valid {
		return nil
	}
	v := t.Time
	return &v
}
