package service

import (
	"context"
	"errors"
	"fmt"
	"log"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgtype"

	"englishapp/backend/internal/rbac"
	"englishapp/backend/internal/repository"
	"englishapp/backend/internal/repository/sqlcgen"
)

// CLS-002 A2: class seats and the class grading pool.
//
// A teacher's class gets seats from the owner after a manual VietQR transfer (or an admin's
// free grant / the tutor trial). Seats go to the class's current members in join order. Each
// active seat adds SeatGradingUnits class_grading + SeatSpeechUnits class_speech per UTC
// month to the class pool. A homework answer of a learner who holds a seat takes its units
// from the pool FIRST (atomic per class), then from the learner's own plan, then the answer is
// locked (locked_pool: the class pool is the cause, no Premium upsell). Safety: at most
// PoolDailyAnswers pool-graded answers and PoolDailySpeech pool pronunciation scores per
// learner per UTC day, 2 graded tries per item, the AI_DAILY_LIMIT_PER_USER kill switch
// counts pool answers too, and every outcome except a billed provider call gives the pool
// unit back (a request refused before the provider call, a provider failure).
const (
	MetricClassGrading = "class_grading"
	MetricClassSpeech  = "class_speech"

	SeatGradingUnits   = 40  // class_grading per active seat per month
	SeatSpeechUnits    = 150 // class_speech per active seat per month
	PoolDailyAnswers   = 20  // pool-graded answers per learner per UTC day
	PoolDailySpeech    = 80  // pool pronunciation scores per learner per UTC day (a 30-word list twice + some)
	SeatPremiumMin     = 5   // a teacher with this many active seats has Premium
	SeatMinPaid        = 5   // paid grants: at least 5 seats
	SeatMaxSeats       = 200 //
	SeatPriceMonth     = 49000
	SeatPrice3Months   = 129000
	SeatPriceFounding  = 35000 // per seat per month, at most SeatFoundingMonths
	SeatFoundingMonths = 12
	SeatFoundingMax    = 10 // the first 10 teachers
	SeatTrialSeats     = 10
	SeatTrialDays      = 30

	SeatTrial    = "trial"
	SeatFounding = "founding"
	SeatManual   = "manual_payment"
	SeatFree     = "grant"

	AuditSeatsGrant  = "seats.grant"
	AuditSeatsCancel = "seats.cancel"
)

var (
	ErrSeatInvalid        = errors.New("invalid seat grant")
	ErrSeatTrialUsed      = errors.New("the teacher had the trial")
	ErrSeatFoundingClosed = errors.New("founding price not available")
	ErrSeatNotTeacher     = errors.New("the class has no active teacher")
	ErrSeatNotFound       = errors.New("seat grant not found")
)

// SeatAmountError: a paid grant whose amount is not the price.
type SeatAmountError struct{ Want int64 }

func (e *SeatAmountError) Error() string { return fmt.Sprintf("amount must be %d VND", e.Want) }

// SeatPrice is the price of a paid grant (0, false for free sources or a wrong period).
func SeatPrice(source string, seats, months int) (int64, bool) {
	switch source {
	case SeatManual:
		switch months {
		case 1:
			return int64(seats) * SeatPriceMonth, true
		case 3:
			return int64(seats) * SeatPrice3Months, true
		}
	case SeatFounding:
		if months >= 1 && months <= SeatFoundingMonths {
			return int64(seats) * SeatPriceFounding * int64(months), true
		}
	}
	return 0, false
}

// SeatGrantInput is a grant of seats to a class.
type SeatGrantInput struct {
	Seats      int
	Months     int
	Source     string
	AmountVnd  *int64
	PaymentRef string
	Reason     string
}

// SeatGrant is one grant row.
type SeatGrant struct {
	ID           uuid.UUID
	ClassID      *uuid.UUID
	ClassName    string
	TeacherID    uuid.UUID
	TeacherEmail string
	Seats        int
	Source       string
	Months       int
	StartsAt     time.Time
	EndsAt       time.Time
	AmountVnd    *int64
	PaymentRef   string
	Reason       string
	CanceledAt   *time.Time
	CreatedAt    time.Time
}

func seatFromRow(g sqlcgen.ClassSeatGrant) SeatGrant {
	return SeatGrant{
		ID: g.ID, ClassID: repository.UUIDPtr(g.ClassID), TeacherID: g.TeacherID, Seats: int(g.Seats), Source: g.Source, Months: int(g.Months),
		StartsAt: g.StartsAt.Time, EndsAt: g.EndsAt.Time, AmountVnd: repository.Int8Ptr(g.AmountVnd), PaymentRef: g.PaymentRef.String,
		Reason: g.Reason.String, CanceledAt: repository.TimePtr(g.CanceledAt), CreatedAt: g.CreatedAt.Time,
	}
}

// GrantSeats gives a teacher's class seats (route: admin.users.grant). Free sources (trial,
// grant) may be given by an admin; a grant with money (manual_payment, founding) needs
// admin.billing.write (owner), a payment reference and exactly the price. The trial is 10
// seats for 30 days, once per teacher. Founding: the first SeatFoundingMax teachers, within
// 12 months of their first founding grant. Audited seats.grant in the same transaction.
func (s *HomeworkService) GrantSeats(ctx context.Context, actor Actor, classID uuid.UUID, in SeatGrantInput) (*SeatGrant, error) {
	in.PaymentRef, in.Reason = strings.TrimSpace(in.PaymentRef), strings.TrimSpace(in.Reason)
	if len(in.PaymentRef) > 120 || len([]rune(in.Reason)) > 500 {
		return nil, ErrSeatInvalid
	}
	paid := in.Source == SeatManual || in.Source == SeatFounding
	switch in.Source {
	case SeatTrial:
		if in.Seats == 0 {
			in.Seats = SeatTrialSeats
		}
		if in.Seats != SeatTrialSeats || (in.AmountVnd != nil && *in.AmountVnd != 0) {
			return nil, ErrSeatInvalid
		}
		in.Months = 0
	case SeatFree:
		if in.Seats < 1 || in.Seats > SeatMaxSeats || in.Months < 1 || in.Months > 12 || (in.AmountVnd != nil && *in.AmountVnd != 0) || in.Reason == "" {
			return nil, ErrSeatInvalid
		}
	case SeatManual, SeatFounding:
		if in.Seats < SeatMinPaid || in.Seats > SeatMaxSeats || in.PaymentRef == "" {
			return nil, ErrSeatInvalid
		}
		want, ok := SeatPrice(in.Source, in.Seats, in.Months)
		if !ok {
			return nil, ErrSeatInvalid
		}
		if in.AmountVnd == nil || *in.AmountVnd != want {
			return nil, &SeatAmountError{Want: want}
		}
	default:
		return nil, ErrSeatInvalid
	}
	now := s.now()
	var out SeatGrant
	err := s.db.InTx(ctx, func(tx *repository.Billing) error {
		perm := rbac.UsersGrant
		if paid {
			perm = rbac.BillingWrite
		}
		actor, err := lockHomeworkActor(ctx, tx, actor, perm)
		if err != nil {
			return err
		}
		cl, err := tx.SeatClassForGrant(ctx, classID)
		if repository.IsNoRows(err) {
			return ErrClassNotFound
		}
		if err != nil {
			return err
		}
		if cl.TeacherDisabledAt.Valid || !rbac.Can(rbac.Role(cl.TeacherRole), rbac.ClassesManage) {
			return ErrSeatNotTeacher
		}
		ends := now.AddDate(0, in.Months, 0)
		switch in.Source {
		case SeatTrial:
			used, err := tx.SeatTrialUsed(ctx, cl.TeacherID)
			if err != nil {
				return err
			}
			if used {
				return ErrSeatTrialUsed
			}
			ends = now.Add(SeatTrialDays * 24 * time.Hour)
		case SeatFounding:
			first, err := tx.SeatFirstFounding(ctx, cl.TeacherID)
			if err != nil {
				return err
			}
			if first.Valid {
				if now.After(first.Time.AddDate(0, SeatFoundingMonths, 0)) {
					return ErrSeatFoundingClosed
				}
			} else {
				n, err := tx.SeatFoundingTeachers(ctx)
				if err != nil {
					return err
				}
				if n >= SeatFoundingMax {
					return ErrSeatFoundingClosed
				}
			}
		}
		var amount pgtype.Int8
		if paid {
			amount = repository.Int8(in.AmountVnd)
		}
		g, err := tx.SeatInsert(ctx, sqlcgen.SeatInsertParams{
			ClassID: pgtype.UUID{Bytes: classID, Valid: true}, TeacherID: cl.TeacherID, Seats: int32(in.Seats), Source: in.Source,
			Months: int32(in.Months), StartsAt: repository.TS(now), EndsAt: repository.TS(ends), AmountVnd: amount,
			PaymentRef: repository.Text(in.PaymentRef), Reason: repository.Text(in.Reason),
			CreatedBy: pgtype.UUID{Bytes: actor.ID, Valid: true}, CreatedAt: repository.TS(now),
		})
		if repository.IsUniqueViolation(err) {
			return ErrSeatTrialUsed // the trial index: a parallel trial grant won
		}
		if err != nil {
			return err
		}
		out = seatFromRow(g)
		out.ClassName, out.TeacherEmail = cl.Name, cl.TeacherEmail
		detail := map[string]any{
			"grantId": g.ID.String(), "teacherId": cl.TeacherID.String(), "seats": in.Seats, "source": in.Source, "months": in.Months,
			"endsAt": ends.UTC().Format(time.RFC3339),
		}
		if paid {
			detail["amountVnd"], detail["paymentRef"] = *in.AmountVnd, in.PaymentRef
		}
		if in.Reason != "" {
			detail["reason"] = in.Reason
		}
		return s.audit(ctx, tx, actor, AuditSeatsGrant, "class", classID.String(), detail)
	})
	if err != nil {
		return nil, err
	}
	return &out, nil
}

// CancelSeats ends a grant at once (route: admin.billing.write, owner). Audited
// seats.cancel; a second cancel changes nothing.
func (s *HomeworkService) CancelSeats(ctx context.Context, actor Actor, grantID uuid.UUID, reason string) (*SeatGrant, error) {
	reason = strings.TrimSpace(reason)
	if reason == "" || len([]rune(reason)) > 500 {
		return nil, ErrSeatInvalid
	}
	var out SeatGrant
	err := s.db.InTx(ctx, func(tx *repository.Billing) error {
		actor, err := lockHomeworkActor(ctx, tx, actor, rbac.BillingWrite)
		if err != nil {
			return err
		}
		cur, err := tx.SeatLock(ctx, grantID)
		if repository.IsNoRows(err) {
			return ErrSeatNotFound
		}
		if err != nil {
			return err
		}
		if cur.CanceledAt.Valid {
			out = seatFromRow(cur)
			return nil
		}
		g, err := tx.SeatCancel(ctx, sqlcgen.SeatCancelParams{ID: grantID, Now: repository.TS(s.now()), CanceledBy: pgtype.UUID{Bytes: actor.ID, Valid: true}})
		if err != nil {
			return err
		}
		out = seatFromRow(g)
		target := ""
		if g.ClassID.Valid {
			target = uuid.UUID(g.ClassID.Bytes).String()
		}
		return s.audit(ctx, tx, actor, AuditSeatsCancel, "class", target, map[string]any{"grantId": grantID.String(), "reason": reason, "seats": g.Seats, "source": g.Source})
	})
	if err != nil {
		return nil, err
	}
	return &out, nil
}

// ClassPool is the seats and this month's pool of one class.
type ClassPool struct {
	ClassID        uuid.UUID
	ClassName      string
	TeacherEmail   string
	Archived       bool
	Members        int
	Seats          int
	SeatsEndAt     *time.Time
	GradingUsed    int
	GradingLimit   int
	SpeechUsed     int
	SpeechLimit    int
	WithoutSeat    int // current members beyond the seats
	PeriodResetsAt time.Time
}

func (s *HomeworkService) period() (pgtype.Date, time.Time) {
	now := s.now().UTC()
	start := time.Date(now.Year(), now.Month(), 1, 0, 0, 0, 0, time.UTC)
	return repository.Date(start), start.AddDate(0, 1, 0)
}

// TeacherPool is the teacher's classes with seats and pool use, whether the trial was used,
// and the teacher's active seats (Premium from SeatPremiumMin).
type TeacherPool struct {
	Classes     []ClassPool
	TrialUsed   bool
	ActiveSeats int
	Premium     bool
}

// Pool is the pool page of the teacher (own classes only; no learner data).
func (s *HomeworkService) Pool(ctx context.Context, actor Actor) (*TeacherPool, error) {
	start, resets := s.period()
	rows, err := s.db.SeatTeacherPool(ctx, sqlcgen.SeatTeacherPoolParams{PeriodStart: start, Now: repository.TS(s.now()), TeacherID: actor.ID})
	if err != nil {
		return nil, err
	}
	trial, err := s.db.SeatTrialUsed(ctx, actor.ID)
	if err != nil {
		return nil, err
	}
	out := &TeacherPool{Classes: []ClassPool{}, TrialUsed: trial}
	for _, r := range rows {
		cp := ClassPool{
			ClassID: r.ID, ClassName: r.Name, Archived: r.ArchivedAt.Valid, Members: int(r.MemberCount), Seats: int(r.Seats),
			SeatsEndAt: repository.TimePtr(r.SeatsEnd), GradingUsed: int(r.GradingUsed), SpeechUsed: int(r.SpeechUsed),
			GradingLimit: int(r.Seats) * SeatGradingUnits, SpeechLimit: int(r.Seats) * SeatSpeechUnits, PeriodResetsAt: resets,
		}
		if cp.Members > cp.Seats {
			cp.WithoutSeat = cp.Members - cp.Seats
		}
		out.ActiveSeats += cp.Seats
		out.Classes = append(out.Classes, cp)
	}
	out.Premium = out.ActiveSeats >= SeatPremiumMin
	return out, nil
}

// AdminSeats is the admin page: grants (newest first) and the classes with seats or pool use.
func (s *HomeworkService) AdminSeats(ctx context.Context, q string, limit, offset int) ([]SeatGrant, int64, []ClassPool, error) {
	pat := repository.LikePattern(q)
	total, err := s.db.AdminCountSeatGrants(ctx, pat)
	if err != nil {
		return nil, 0, nil, err
	}
	rows, err := s.db.AdminListSeatGrants(ctx, sqlcgen.AdminListSeatGrantsParams{Q: pat, PageSize: int32(limit), PageOffset: int32(offset)})
	if err != nil {
		return nil, 0, nil, err
	}
	grants := make([]SeatGrant, 0, len(rows))
	for _, r := range rows {
		g := seatFromRow(sqlcgen.ClassSeatGrant{
			ID: r.ID, ClassID: r.ClassID, TeacherID: r.TeacherID, Seats: r.Seats, Source: r.Source, Months: r.Months, StartsAt: r.StartsAt,
			EndsAt: r.EndsAt, AmountVnd: r.AmountVnd, PaymentRef: r.PaymentRef, Reason: r.Reason, CreatedBy: r.CreatedBy,
			CanceledAt: r.CanceledAt, CanceledBy: r.CanceledBy, CreatedAt: r.CreatedAt,
		})
		g.TeacherEmail, g.ClassName = r.TeacherEmail, r.ClassName.String
		grants = append(grants, g)
	}
	start, resets := s.period()
	prow, err := s.db.AdminPools(ctx, sqlcgen.AdminPoolsParams{Now: repository.TS(s.now()), PeriodStart: start})
	if err != nil {
		return nil, 0, nil, err
	}
	pools := make([]ClassPool, 0, len(prow))
	for _, r := range prow {
		cp := ClassPool{
			ClassID: r.ID, ClassName: r.Name, TeacherEmail: r.TeacherEmail, Members: int(r.MemberCount), Seats: int(r.Seats),
			GradingUsed: int(r.GradingUsed), SpeechUsed: int(r.SpeechUsed), GradingLimit: int(r.Seats) * SeatGradingUnits,
			SpeechLimit: int(r.Seats) * SeatSpeechUnits, PeriodResetsAt: resets,
		}
		if cp.Members > cp.Seats {
			cp.WithoutSeat = cp.Members - cp.Seats
		}
		pools = append(pools, cp)
	}
	return grants, total, pools, nil
}

// --- the pool on a homework answer ---

// PoolReservation is one pool unit a homework answer took (Release gives it back).
type PoolReservation struct {
	ClassID uuid.UUID
	UserID  uuid.UUID
	Metric  string
	start   pgtype.Date
	day     pgtype.Date
	daily   bool // a class_pool_daily unit of Metric
	aiTotal bool // a kill-switch unit
}

// PoolMiss says why ReservePool took no pool unit.
type PoolMiss int

const (
	PoolTaken    PoolMiss = iota // a unit was taken (the reservation is not nil)
	PoolNoSeat                   // the learner holds no seat (or the class has none): their own plan pays
	PoolEmpty                    // the learner holds a seat but this month's pool is used up
	PoolDailyCap                 // the learner holds a seat but reached the pool's daily cap
)

// poolDailyCap is the per-learner daily cap of a pool metric.
func poolDailyCap(metric string) int {
	if metric == MetricClassGrading {
		return PoolDailyAnswers
	}
	return PoolDailySpeech
}

// poolUnits is the per-seat units of a pool metric.
func poolUnits(metric string) int {
	if metric == MetricClassGrading {
		return SeatGradingUnits
	}
	return SeatSpeechUnits
}

// ReservePool takes one unit of metric (class_grading or class_speech) from the class pool
// of the ticket's class, if the learner holds a seat (join order up to the active seats), the
// pool has units and the learner is under the pool's daily cap of metric (PoolDailyAnswers /
// PoolDailySpeech). nil + a PoolMiss = no pool unit (no seat, empty pool, cap reached): the
// caller falls back to the learner's own plan. A disabled account: ErrAccountDisabled. The
// kill switch counts the unit too (over it: *QuotaError with Cap, no fallback: every plan has
// the same cap).
func (s *HomeworkService) ReservePool(ctx context.Context, t *HomeworkTicket, metric string) (*PoolReservation, PoolMiss, error) {
	if t == nil || (metric != MetricClassGrading && metric != MetricClassSpeech) {
		return nil, PoolNoSeat, nil
	}
	now := s.now()
	start, _ := s.period()
	r := &PoolReservation{ClassID: t.ClassID, UserID: t.UserID, Metric: metric, start: start, day: repository.Date(now)}
	got, miss := false, PoolNoSeat
	err := s.db.InTx(ctx, func(tx *repository.Billing) error {
		dis, err := tx.UserDisabledAt(ctx, t.UserID)
		if repository.IsNoRows(err) || (err == nil && dis.Valid) {
			return ErrAccountDisabled
		}
		if err != nil {
			return fmt.Errorf("read account: %w", err)
		}
		seats, err := tx.SeatActiveForClass(ctx, sqlcgen.SeatActiveForClassParams{ClassID: pgtype.UUID{Bytes: t.ClassID, Valid: true}, Now: repository.TS(now)})
		if err != nil {
			return err
		}
		if seats.Seats <= 0 {
			return nil
		}
		rank, err := tx.SeatMemberRank(ctx, sqlcgen.SeatMemberRankParams{ClassID: t.ClassID, UserID: t.UserID})
		if err != nil {
			return err
		}
		if rank < 1 || rank > seats.Seats {
			return nil
		}
		if _, err := tx.PoolReserve(ctx, sqlcgen.PoolReserveParams{
			ClassID: t.ClassID, Metric: metric, PeriodStart: start, MaxUnits: seats.Seats * int32(poolUnits(metric)),
		}); err != nil {
			if repository.IsNoRows(err) {
				miss = PoolEmpty
				return nil
			}
			return err
		}
		if _, err := tx.PoolDailyReserve(ctx, sqlcgen.PoolDailyReserveParams{UserID: t.UserID, Metric: metric, Day: r.day, MaxUnits: int32(poolDailyCap(metric))}); err != nil {
			if repository.IsNoRows(err) {
				miss = PoolDailyCap
				return errPoolSkip // roll back the pool unit, fall back to the own plan
			}
			return err
		}
		r.daily = true
		if s.ent != nil && s.ent.dayCap > 0 {
			if _, err := tx.ReserveUsage(ctx, sqlcgen.ReserveUsageParams{
				UserID: t.UserID, Metric: MetricAITotal, Period: PeriodDay, PeriodStart: r.day, MaxUnits: int32(s.ent.dayCap),
			}); err != nil {
				if repository.IsNoRows(err) {
					return &QuotaError{Metric: metricOfPool(metric), Period: PeriodDay, Limit: s.ent.dayCap, ResetsAt: resetsAt(PeriodDay, now), Cap: true}
				}
				return err
			}
			r.aiTotal = true
		}
		got = true
		return nil
	})
	if errors.Is(err, errPoolSkip) {
		return nil, miss, nil
	}
	if err != nil {
		return nil, PoolNoSeat, err
	}
	if !got {
		return nil, miss, nil
	}
	return r, PoolTaken, nil
}

var errPoolSkip = errors.New("pool skipped")

// metricOfPool is the learner metric a pool metric stands for (messages).
func metricOfPool(m string) string {
	if m == MetricClassGrading {
		return MetricGrading
	}
	return MetricSpeech
}

// ReleasePool gives back a pool unit that was not billed (and its daily and kill-switch units).
func (s *HomeworkService) ReleasePool(ctx context.Context, r *PoolReservation) {
	if r == nil {
		return
	}
	ctx = context.WithoutCancel(ctx)
	if err := s.db.PoolRelease(ctx, sqlcgen.PoolReleaseParams{ClassID: r.ClassID, Metric: r.Metric, PeriodStart: r.start}); err != nil {
		log.Printf("homework: release pool unit: %v", err)
	}
	if r.daily {
		if err := s.db.PoolDailyRelease(ctx, sqlcgen.PoolDailyReleaseParams{UserID: r.UserID, Metric: r.Metric, Day: r.day}); err != nil {
			log.Printf("homework: release pool day: %v", err)
		}
	}
	if r.aiTotal {
		if err := s.db.ReleaseUsage(ctx, sqlcgen.ReleaseUsageParams{UserID: r.UserID, Metric: MetricAITotal, Period: PeriodDay, PeriodStart: r.day}); err != nil {
			log.Printf("homework: release ai_total: %v", err)
		}
	}
}

// RecordUsage stores the provider units of a homework call with its assignment (cost per
// assignment / seat); coveredBy = GradedByPool when the class pool paid.
func (s *HomeworkService) RecordUsage(ctx context.Context, t *HomeworkTicket, metric string, u UsageUnits, coveredBy string) {
	if u.Unit == "" {
		u = DefaultUnits(metric)
	}
	uid := t.UserID
	if err := s.db.InsertHomeworkUsageEvent(context.WithoutCancel(ctx), sqlcgen.InsertHomeworkUsageEventParams{
		UserID: repository.UUIDParam(&uid), Metric: metric, Provider: u.Provider, Unit: u.Unit, Units: repository.Numeric(u.Units),
		CoveredBy: repository.Text(coveredBy), AssignmentID: pgtype.UUID{Bytes: t.AssignmentID, Valid: true},
	}); err != nil {
		log.Printf("homework: usage event: %v", err)
	}
}
