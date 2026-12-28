package repository

import (
	"context"
	"errors"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/jackc/pgx/v5/pgxpool"

	"englishapp/backend/internal/domain"
	"englishapp/backend/internal/repository/sqlcgen"
)

// ClassRepository is the data of teachers' classes (SUB-001 P4). Every teacher method takes
// the class id AND the teacher id and filters by both in SQL: another teacher's class is
// ErrNotFound. Member data comes only from current memberships (left_at IS NULL).
type ClassRepository interface {
	Create(ctx context.Context, teacherID uuid.UUID, name, code string, codeExpires *time.Time) (*domain.Class, error)
	CountActiveByTeacher(ctx context.Context, teacherID uuid.UUID) (int, error)
	ListByTeacher(ctx context.Context, teacherID uuid.UUID) ([]domain.Class, error)
	GetForTeacher(ctx context.Context, id, teacherID uuid.UUID) (*domain.Class, error)  // ErrNotFound
	LockForTeacher(ctx context.Context, id, teacherID uuid.UUID) (*domain.Class, error) // ErrNotFound
	Update(ctx context.Context, id, teacherID uuid.UUID, name string, archivedAt *time.Time) error
	SetCode(ctx context.Context, id, teacherID uuid.UUID, code string, expires *time.Time) error // "" = off
	Delete(ctx context.Context, id, teacherID uuid.UUID) error                                   // ErrNotFound
	Members(ctx context.Context, id, teacherID uuid.UUID) ([]domain.ClassMember, error)
	RemoveMember(ctx context.Context, id, teacherID, userID uuid.UUID) error // ErrNotFound
	ProgressSummary(ctx context.Context, id, teacherID uuid.UUID) ([]domain.ClassMemberSummary, error)
	// MemberActiveDays: local days (tz) with practice since joining, per current member,
	// newest first.
	MemberActiveDays(ctx context.Context, id, teacherID uuid.UUID, tz string) (map[uuid.UUID][]time.Time, error)

	// ClaimJoinAttempt counts one join-code attempt of the learner in the current 15-minute
	// window and returns the attempts so far (this one included).
	ClaimJoinAttempt(ctx context.Context, userID uuid.UUID) (int, error)
	RefundJoinAttempt(ctx context.Context, userID uuid.UUID) error
	FindByCode(ctx context.Context, code string) (*domain.JoinableClass, error) // ErrNotFound
	LockByCode(ctx context.Context, code string) (*domain.JoinableClass, error) // ErrNotFound; FOR UPDATE
	CountCurrentMembers(ctx context.Context, classID uuid.UUID) (int, error)
	// RemovedSince: the teacher removed the learner from the class after since.
	RemovedSince(ctx context.Context, classID, userID uuid.UUID, since time.Time) (bool, error)
	// AddMember adds a current membership; created=false when the learner already is one.
	// AddMember adds a current membership; for a learner who is already a member it stores a
	// newer consent version (reconsented) or changes nothing.
	AddMember(ctx context.Context, classID, userID uuid.UUID, consentVersion string) (joinedAt time.Time, created, reconsented bool, err error)
	ListForLearner(ctx context.Context, userID uuid.UUID) ([]domain.LearnerClass, error)
	Leave(ctx context.Context, classID, userID uuid.UUID) error // ErrNotFound when not a current member
	// DeleteHomeworkResults deletes a learner's homework results of a class with their
	// attempt links and unlinks their homework usage events (CLS-002: on leave / remove, and
	// on a re-join); returns how many results. The try counts stay. Call inside InTx.
	DeleteHomeworkResults(ctx context.Context, classID, userID uuid.UUID) (int64, error)
	// ActivePaidSeats: paid seats (VietQR transfer, founding price) of the class active at now.
	ActivePaidSeats(ctx context.Context, classID uuid.UUID, now time.Time) (int, error)
	// UnlinkClassUsage removes the class's assignments from usage events (class delete).
	UnlinkClassUsage(ctx context.Context, classID uuid.UUID) error

	AdminList(ctx context.Context, f domain.ClassFilter) ([]domain.AdminClass, int64, error)
	InsertAudit(ctx context.Context, rec domain.AuditRecord) error
}

// ClassTxRunner runs a class write and its audit row in one transaction.
type ClassTxRunner interface {
	InTx(ctx context.Context, fn func(r ClassRepository) error) error
}

type classRepository struct {
	q     *sqlcgen.Queries
	audit *adminRepository
}

func newClassRepository(q *sqlcgen.Queries) *classRepository {
	return &classRepository{q: q, audit: &adminRepository{q: q}}
}

func NewClassRepository(pool *pgxpool.Pool) ClassRepository {
	return newClassRepository(sqlcgen.New(pool))
}

type classTxRunner struct{ pool *pgxpool.Pool }

func NewClassTxRunner(pool *pgxpool.Pool) ClassTxRunner { return classTxRunner{pool: pool} }

func (a classTxRunner) InTx(ctx context.Context, fn func(r ClassRepository) error) error {
	return WithTx(ctx, a.pool, func(q *sqlcgen.Queries) error { return fn(newClassRepository(q)) })
}

func optTime(t *time.Time) pgtype.Timestamptz {
	if t == nil {
		return pgtype.Timestamptz{}
	}
	return pgtype.Timestamptz{Time: *t, Valid: true}
}

func notFound(err error) error {
	if errors.Is(err, pgx.ErrNoRows) {
		return ErrNotFound
	}
	return err
}

func classFromRow(c sqlcgen.Class, members int32) *domain.Class {
	return &domain.Class{
		ID: c.ID, TeacherID: c.TeacherID, Name: c.Name, JoinCode: c.JoinCode.String,
		JoinCodeExpiresAt: timePtr(c.JoinCodeExpiresAt), ArchivedAt: timePtr(c.ArchivedAt),
		CreatedAt: c.CreatedAt.Time, UpdatedAt: c.UpdatedAt.Time, MemberCount: int(members),
	}
}

func (r *classRepository) Create(ctx context.Context, teacherID uuid.UUID, name, code string, codeExpires *time.Time) (*domain.Class, error) {
	c, err := r.q.ClassCreate(ctx, sqlcgen.ClassCreateParams{
		TeacherID: teacherID, Name: name, JoinCode: optText(code), JoinCodeExpiresAt: optTime(codeExpires),
	})
	if err != nil {
		return nil, err
	}
	return classFromRow(c, 0), nil
}

func (r *classRepository) CountActiveByTeacher(ctx context.Context, teacherID uuid.UUID) (int, error) {
	n, err := r.q.ClassCountActiveByTeacher(ctx, teacherID)
	return int(n), err
}

func (r *classRepository) ListByTeacher(ctx context.Context, teacherID uuid.UUID) ([]domain.Class, error) {
	rows, err := r.q.ClassListByTeacher(ctx, teacherID)
	if err != nil {
		return nil, err
	}
	out := make([]domain.Class, 0, len(rows))
	for _, row := range rows {
		out = append(out, *classFromRow(sqlcgen.Class{
			ID: row.ID, TeacherID: row.TeacherID, Name: row.Name, JoinCode: row.JoinCode,
			JoinCodeExpiresAt: row.JoinCodeExpiresAt, ArchivedAt: row.ArchivedAt, CreatedAt: row.CreatedAt, UpdatedAt: row.UpdatedAt,
		}, row.MemberCount))
	}
	return out, nil
}

func (r *classRepository) GetForTeacher(ctx context.Context, id, teacherID uuid.UUID) (*domain.Class, error) {
	row, err := r.q.ClassGetForTeacher(ctx, sqlcgen.ClassGetForTeacherParams{ID: id, TeacherID: teacherID})
	if err != nil {
		return nil, notFound(err)
	}
	return classFromRow(sqlcgen.Class{
		ID: row.ID, TeacherID: row.TeacherID, Name: row.Name, JoinCode: row.JoinCode,
		JoinCodeExpiresAt: row.JoinCodeExpiresAt, ArchivedAt: row.ArchivedAt, CreatedAt: row.CreatedAt, UpdatedAt: row.UpdatedAt,
	}, row.MemberCount), nil
}

func (r *classRepository) LockForTeacher(ctx context.Context, id, teacherID uuid.UUID) (*domain.Class, error) {
	c, err := r.q.ClassLockForTeacher(ctx, sqlcgen.ClassLockForTeacherParams{ID: id, TeacherID: teacherID})
	if err != nil {
		return nil, notFound(err)
	}
	return classFromRow(c, 0), nil
}

func (r *classRepository) Update(ctx context.Context, id, teacherID uuid.UUID, name string, archivedAt *time.Time) error {
	_, err := r.q.ClassUpdate(ctx, sqlcgen.ClassUpdateParams{ID: id, TeacherID: teacherID, Name: name, ArchivedAt: optTime(archivedAt)})
	return notFound(err)
}

func (r *classRepository) SetCode(ctx context.Context, id, teacherID uuid.UUID, code string, expires *time.Time) error {
	if code == "" {
		expires = nil
	}
	_, err := r.q.ClassSetCode(ctx, sqlcgen.ClassSetCodeParams{ID: id, TeacherID: teacherID, JoinCode: optText(code), JoinCodeExpiresAt: optTime(expires)})
	return notFound(err)
}

func (r *classRepository) Delete(ctx context.Context, id, teacherID uuid.UUID) error {
	n, err := r.q.ClassDelete(ctx, sqlcgen.ClassDeleteParams{ID: id, TeacherID: teacherID})
	if err != nil {
		return err
	}
	if n == 0 {
		return ErrNotFound
	}
	return nil
}

func (r *classRepository) Members(ctx context.Context, id, teacherID uuid.UUID) ([]domain.ClassMember, error) {
	rows, err := r.q.ClassMembersForTeacher(ctx, sqlcgen.ClassMembersForTeacherParams{ID: id, TeacherID: teacherID})
	if err != nil {
		return nil, err
	}
	out := make([]domain.ClassMember, 0, len(rows))
	for _, row := range rows {
		out = append(out, domain.ClassMember{UserID: row.UserID, Email: row.Email, JoinedAt: row.JoinedAt.Time})
	}
	return out, nil
}

func (r *classRepository) RemoveMember(ctx context.Context, id, teacherID, userID uuid.UUID) error {
	_, err := r.q.ClassRemoveMember(ctx, sqlcgen.ClassRemoveMemberParams{ID: id, TeacherID: teacherID, UserID: userID})
	return notFound(err)
}

func (r *classRepository) ProgressSummary(ctx context.Context, id, teacherID uuid.UUID) ([]domain.ClassMemberSummary, error) {
	rows, err := r.q.ClassProgressSummary(ctx, sqlcgen.ClassProgressSummaryParams{ID: id, TeacherID: teacherID})
	if err != nil {
		return nil, err
	}
	out := make([]domain.ClassMemberSummary, 0, len(rows))
	for _, row := range rows {
		out = append(out, domain.ClassMemberSummary{
			UserID: row.UserID, Email: row.Email, JoinedAt: row.JoinedAt.Time,
			Attempts7d: int(row.Attempts7d), Attempts30d: int(row.Attempts30d), AttemptsTotal: int(row.AttemptsTotal),
			Score30d: row.Score30d, Fluency30d: row.Fluency30d, Band30d: row.Band30d, Banded30d: int(row.Banded30d),
			LastActiveAt: timePtr(row.LastActiveAt),
		})
	}
	return out, nil
}

func (r *classRepository) MemberActiveDays(ctx context.Context, id, teacherID uuid.UUID, tz string) (map[uuid.UUID][]time.Time, error) {
	rows, err := r.q.ClassMemberActiveDays(ctx, sqlcgen.ClassMemberActiveDaysParams{Tz: tz, ClassID: id, TeacherID: teacherID})
	if err != nil {
		return nil, err
	}
	out := map[uuid.UUID][]time.Time{}
	for _, row := range rows {
		if row.Day.Valid {
			out[row.UserID] = append(out[row.UserID], row.Day.Time)
		}
	}
	return out, nil
}

func (r *classRepository) ClaimJoinAttempt(ctx context.Context, userID uuid.UUID) (int, error) {
	row, err := r.q.ClassJoinAttemptClaim(ctx, userID)
	if err != nil {
		return 0, err
	}
	return int(row.Attempts), nil
}

func (r *classRepository) RefundJoinAttempt(ctx context.Context, userID uuid.UUID) error {
	return r.q.ClassJoinAttemptRefund(ctx, userID)
}

func (r *classRepository) FindByCode(ctx context.Context, code string) (*domain.JoinableClass, error) {
	row, err := r.q.ClassFindByCode(ctx, optText(code))
	if err != nil {
		return nil, notFound(err)
	}
	return &domain.JoinableClass{
		ID: row.ID, Name: row.Name, TeacherID: row.TeacherID, TeacherEmail: row.TeacherEmail, TeacherRole: row.TeacherRole,
		TeacherDisabled: row.TeacherDisabledAt.Valid, CodeExpiresAt: row.JoinCodeExpiresAt.Time, CodeSetAt: row.JoinCodeSetAt.Time,
	}, nil
}

func (r *classRepository) LockByCode(ctx context.Context, code string) (*domain.JoinableClass, error) {
	row, err := r.q.ClassLockByCode(ctx, optText(code))
	if err != nil {
		return nil, notFound(err)
	}
	return &domain.JoinableClass{
		ID: row.ID, Name: row.Name, TeacherID: row.TeacherID, TeacherEmail: row.TeacherEmail, TeacherRole: row.TeacherRole,
		TeacherDisabled: row.TeacherDisabledAt.Valid, CodeExpiresAt: row.JoinCodeExpiresAt.Time, CodeSetAt: row.JoinCodeSetAt.Time,
	}, nil
}

func (r *classRepository) RemovedSince(ctx context.Context, classID, userID uuid.UUID, since time.Time) (bool, error) {
	return r.q.ClassRemovedSince(ctx, sqlcgen.ClassRemovedSinceParams{ClassID: classID, UserID: userID, Since: pgtype.Timestamptz{Time: since, Valid: true}})
}

func (r *classRepository) CountCurrentMembers(ctx context.Context, classID uuid.UUID) (int, error) {
	n, err := r.q.ClassCountCurrentMembers(ctx, classID)
	return int(n), err
}

func (r *classRepository) AddMember(ctx context.Context, classID, userID uuid.UUID, consentVersion string) (time.Time, bool, bool, error) {
	row, err := r.q.ClassMemberInsert(ctx, sqlcgen.ClassMemberInsertParams{ClassID: classID, UserID: userID, ConsentVersion: consentVersion})
	if err == nil {
		return row.JoinedAt.Time, true, false, nil
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return time.Time{}, false, false, err
	}
	joined, err := r.q.ClassMemberReconsent(ctx, sqlcgen.ClassMemberReconsentParams{ClassID: classID, UserID: userID, ConsentVersion: consentVersion})
	if err == nil {
		return joined.Time, false, true, nil
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return time.Time{}, false, false, err
	}
	cur, err := r.q.ClassCurrentMembership(ctx, sqlcgen.ClassCurrentMembershipParams{ClassID: classID, UserID: userID})
	if err != nil {
		return time.Time{}, false, false, err
	}
	return cur.JoinedAt.Time, false, false, nil
}

func (r *classRepository) ListForLearner(ctx context.Context, userID uuid.UUID) ([]domain.LearnerClass, error) {
	rows, err := r.q.ClassListForLearner(ctx, userID)
	if err != nil {
		return nil, err
	}
	out := make([]domain.LearnerClass, 0, len(rows))
	for _, row := range rows {
		out = append(out, domain.LearnerClass{
			ID: row.ID, Name: row.Name, TeacherEmail: row.TeacherEmail, JoinedAt: row.JoinedAt.Time, Archived: row.ArchivedAt.Valid,
		})
	}
	return out, nil
}

func (r *classRepository) Leave(ctx context.Context, classID, userID uuid.UUID) error {
	_, err := r.q.ClassLeave(ctx, sqlcgen.ClassLeaveParams{ClassID: classID, UserID: userID})
	return notFound(err)
}

func (r *classRepository) DeleteHomeworkResults(ctx context.Context, classID, userID uuid.UUID) (int64, error) {
	n, err := r.q.HwDeleteMemberResults(ctx, sqlcgen.HwDeleteMemberResultsParams{ClassID: classID, UserID: userID})
	if err != nil {
		return 0, err
	}
	if _, err := r.q.HwDeleteMemberLinks(ctx, sqlcgen.HwDeleteMemberLinksParams{ClassID: classID, UserID: userID}); err != nil {
		return 0, err
	}
	if _, err := r.q.HwUnlinkMemberUsage(ctx, sqlcgen.HwUnlinkMemberUsageParams{ClassID: classID, UserID: pgtype.UUID{Bytes: userID, Valid: true}}); err != nil {
		return 0, err
	}
	return n, nil
}

func (r *classRepository) ActivePaidSeats(ctx context.Context, classID uuid.UUID, now time.Time) (int, error) {
	n, err := r.q.ClassActivePaidSeats(ctx, sqlcgen.ClassActivePaidSeatsParams{ClassID: pgtype.UUID{Bytes: classID, Valid: true}, Now: TS(now)})
	return int(n), err
}

func (r *classRepository) UnlinkClassUsage(ctx context.Context, classID uuid.UUID) error {
	_, err := r.q.HwUnlinkClassUsage(ctx, classID)
	return err
}

func (r *classRepository) AdminList(ctx context.Context, f domain.ClassFilter) ([]domain.AdminClass, int64, error) {
	q := likePattern(f.Query)
	total, err := r.q.AdminCountClasses(ctx, q)
	if err != nil {
		return nil, 0, err
	}
	rows, err := r.q.AdminListClasses(ctx, sqlcgen.AdminListClassesParams{Q: q, PageSize: int32(f.Limit), PageOffset: int32(f.Offset)})
	if err != nil {
		return nil, 0, err
	}
	out := make([]domain.AdminClass, 0, len(rows))
	for _, row := range rows {
		out = append(out, domain.AdminClass{
			ID: row.ID, Name: row.Name, TeacherID: row.TeacherID, TeacherEmail: row.TeacherEmail,
			ArchivedAt: timePtr(row.ArchivedAt), CreatedAt: row.CreatedAt.Time, CodeActive: row.CodeActive, MemberCount: int(row.MemberCount),
		})
	}
	return out, total, nil
}

func (r *classRepository) InsertAudit(ctx context.Context, rec domain.AuditRecord) error {
	return r.audit.InsertAudit(ctx, rec)
}

// LockActor re-reads the acting user FOR SHARE inside the transaction (as admin writes do).
func (r *classRepository) LockActor(ctx context.Context, id uuid.UUID) (*domain.User, error) {
	return r.audit.LockActor(ctx, id)
}
