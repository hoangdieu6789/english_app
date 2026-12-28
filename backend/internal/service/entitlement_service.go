package service

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"math"
	"slices"
	"sort"
	"time"

	"github.com/google/uuid"

	"englishapp/backend/internal/repository"
	"englishapp/backend/internal/repository/sqlcgen"
)

// SUB-001 P2: plans are entitlements (never roles). The effective plan of a user is the best
// subscription block that covers now (plus the plan's grace days), else Free; the limits of
// that plan are rows in plan_limits; every metered call takes one unit with an atomic
// check-and-increment in Postgres (ReserveUsage), so counts survive restarts and are shared by
// every API replica (CODE-29). A failed call gives its unit back (Release).

// Metrics (plan_limits.metric).
const (
	MetricSpeech   = "speech_scoring" // Azure pronunciation: drills, shadowing, IELTS answers
	MetricGrading  = "ielts_grading"  // the LLM criteria (FC, LR, GRA) of an IELTS answer
	MetricMock     = "mock_tests"     // reserved once when a mock test starts
	MetricFeedback = "ai_feedback"    // coach sample/improve, notebook, vocab, follow-ups
	MetricLessons  = "ai_lessons"     // AI listening lessons
	MetricTTS      = "tts_clips"      // new Azure TTS clips (cache misses)
)

// Metrics lists every metric in display order.
var Metrics = []string{MetricSpeech, MetricGrading, MetricMock, MetricFeedback, MetricLessons, MetricTTS}

// Periods (plan_limits.period). Day and month are UTC (a day starts at 07:00 Vietnam time);
// total = during the current block of the plan (the trial's 3 mock tests).
const (
	PeriodDay   = "day"
	PeriodMonth = "month"
	PeriodTotal = "total"
)

// Plans (plans.code).
const (
	PlanFree    = "free"
	PlanTrial   = "trial"
	PlanPremium = "premium"
)

const (
	// TrialDays is the reverse trial every new account gets.
	TrialDays = 7
	// MockSessionMaxUses bounds the calls one mock test covers: a full test is 9 answers
	// (Part 1: 4, Part 2: 1, Part 3: 4) and 2 follow-ups, plus 3 retries.
	MockSessionMaxUses = 14
	// MockSessionTTL is how long a started mock test covers its answers.
	MockSessionTTL = 3 * time.Hour
	// Unlimited is plan_limits.max_units for no limit.
	Unlimited = -1
	// MetricAITotal is the counter of the AI_DAILY_LIMIT_PER_USER kill switch: every AI
	// metric of a learner's UTC day together (not TTS clips, which have their own cap).
	MetricAITotal = "ai_total"
	// EventRatePerMinute bounds POST /api/events per learner.
	EventRatePerMinute = 60
)

// MockCoveredTasks are the answers a running mock test covers (IELTS speaking parts only;
// a shadowing drill sent with the header is metered normally).
var MockCoveredTasks = map[string]bool{"part1": true, "part2": true, "part3": true, "full_test": true}

// ErrEventRateLimited: more than EventRatePerMinute product events in the last minute.
var ErrEventRateLimited = errors.New("too many events")

// ValidMetric reports a known metric.
func ValidMetric(m string) bool {
	for _, x := range Metrics {
		if x == m {
			return true
		}
	}
	return false
}

// ValidPeriod reports a known period.
func ValidPeriod(p string) bool { return p == PeriodDay || p == PeriodMonth || p == PeriodTotal }

// Limit is one limit of the effective plan for a metric and period.
type Limit struct {
	Metric string
	Period string
	Max    int // Unlimited (-1) or >= 0
}

// PlanState is a user's effective plan at a moment.
type PlanState struct {
	Code        string     // free, trial, premium
	StartedAt   *time.Time // start of the current run of blocks of this plan (nil: free)
	EndsAt      *time.Time // end of that run (stacked blocks included)
	InGrace     bool       // the run ended; grace days left (Premium: 3)
	GraceEndsAt *time.Time
	TrialUsed   bool       // the account had its trial
	LastPremium *time.Time // end of the latest Premium run, when not current (renewal banner)
}

// QuotaError is a reservation refused because a limit is reached.
type QuotaError struct {
	Metric   string
	Period   string
	Limit    int
	Plan     string
	ResetsAt *time.Time // nil: does not reset by itself (a trial's total)
	// Cap: the AI_DAILY_LIMIT_PER_USER kill switch refused it (no plan has more: no
	// upgrade hint).
	Cap bool
}

func (e *QuotaError) Error() string {
	msg := fmt.Sprintf("quota exceeded: %s %d per %s", e.Metric, e.Limit, e.Period)
	if e.Cap {
		msg += " (daily AI limit)"
	}
	if e.Plan != "" {
		msg += " on " + e.Plan
	}
	return msg
}

// Reservation is the units one call took; Release gives them back.
type Reservation struct {
	UserID uuid.UUID
	Metric string
	keys   []counterKey
}

type counterKey struct {
	metric string
	period string
	start  time.Time
}

// UsageUnits are the provider units of a call, for the cost estimate.
type UsageUnits struct {
	Provider string  // azure_speech, azure_tts, llm
	Unit     string  // seconds, chars, calls
	Units    float64 // e.g. seconds of audio
}

// DefaultUnits is what a call of metric costs when the handler did not measure it.
func DefaultUnits(metric string) UsageUnits {
	switch metric {
	case MetricSpeech:
		return UsageUnits{Provider: "azure_speech", Unit: "calls", Units: 1}
	case MetricTTS:
		return UsageUnits{Provider: "azure_tts", Unit: "calls", Units: 1}
	case MetricMock:
		return UsageUnits{Provider: "none", Unit: "calls", Units: 1}
	}
	return UsageUnits{Provider: "llm", Unit: "calls", Units: 1}
}

// App event names (app_events.name).
const (
	EventPaywallShown   = "paywall_shown"
	EventUpgradeClicked = "upgrade_clicked"
	EventOrderCreated   = "order_created"
	EventTrialStarted   = "trial_started"
	EventRenewBanner    = "renew_banner_clicked"
	EventQuotaExceeded  = "quota_exceeded"
	EventCheckoutViewed = "checkout_viewed"
)

// ClientEvents are the names the frontend may send (POST /api/events).
var ClientEvents = map[string]bool{
	EventPaywallShown: true, EventUpgradeClicked: true, EventRenewBanner: true, EventCheckoutViewed: true,
}

// EntitlementService resolves plans, meters usage and records usage/product events.
type EntitlementService struct {
	db  *repository.Billing
	now func() time.Time
	// dayCap (AI_DAILY_LIMIT_PER_USER, 0 = none) is the kill switch: at most this many AI
	// calls (every metric but TTS, together) per learner per UTC day, whatever the plan.
	// ttsCap (TTS_DAILY_MISS_LIMIT, 0 = none) caps the per-day TTS limit.
	dayCap, ttsCap int
}

// NewEntitlementService returns the service on db with the env caps (0 = none).
func NewEntitlementService(db *repository.Billing, dayCap, ttsCap int) *EntitlementService {
	return &EntitlementService{db: db, now: time.Now, dayCap: dayCap, ttsCap: ttsCap}
}

// SetClock replaces time.Now (tests).
func (s *EntitlementService) SetClock(now func() time.Time) { s.now = now }

// Now is the service clock.
func (s *EntitlementService) Now() time.Time { return s.now() }

// planBlock is one subscription block with its plan's rank and grace.
type planBlock struct {
	plan      string
	rank      int
	grace     time.Duration
	start     time.Time
	end       time.Time
	source    string
	createdAt time.Time
}

func toBlocks(rows []sqlcgen.ListUserSubscriptionsRow) []planBlock {
	out := make([]planBlock, 0, len(rows))
	for _, r := range rows {
		out = append(out, planBlock{
			plan: r.PlanCode, rank: int(r.Rank), grace: time.Duration(r.GraceDays) * 24 * time.Hour,
			start: r.StartsAt.Time, end: r.EndsAt.Time, source: r.Source, createdAt: r.CreatedAt.Time,
		})
	}
	return out
}

// ResolvePlan picks the effective plan at now from the user's blocks (not canceled): the
// highest rank among the blocks that cover now, then among those in their grace days. The
// run of a plan is its blocks chained end to start (a block bought while active starts at the
// current end), so EndsAt is the end of the last stacked block.
func ResolvePlan(blocks []planBlock, now time.Time) PlanState {
	st := PlanState{Code: PlanFree}
	var best *planBlock
	bestGrace := false
	for i := range blocks {
		b := &blocks[i]
		if b.source == "trial" {
			st.TrialUsed = true
		}
		active := !now.Before(b.start) && now.Before(b.end)
		grace := !active && !now.Before(b.end) && now.Before(b.end.Add(b.grace))
		if !active && !grace {
			continue
		}
		switch {
		case best == nil,
			b.rank > best.rank,
			b.rank == best.rank && bestGrace && active:
			best, bestGrace = b, grace
		}
	}
	if best != nil {
		start, end := runOf(blocks, best.plan, *best)
		st.Code = best.plan
		st.StartedAt, st.EndsAt = &start, &end
		// The run may extend past now even when best was found in grace (a later block).
		if !now.Before(end) {
			st.InGrace = true
			g := end.Add(best.grace)
			st.GraceEndsAt = &g
		}
	}
	if st.Code != PlanPremium {
		var last *time.Time
		for i := range blocks {
			if b := blocks[i]; b.plan == PlanPremium && !b.end.After(now) {
				if last == nil || b.end.After(*last) {
					e := b.end
					last = &e
				}
			}
		}
		st.LastPremium = last
	}
	return st
}

// runOf extends b with the other blocks of the same plan that touch or overlap it.
func runOf(blocks []planBlock, plan string, b planBlock) (time.Time, time.Time) {
	start, end := b.start, b.end
	for changed := true; changed; {
		changed = false
		for _, o := range blocks {
			if o.plan != plan {
				continue
			}
			if !o.start.After(end) && o.end.After(end) {
				end, changed = o.end, true
			}
			if !o.end.Before(start) && o.start.Before(start) {
				start, changed = o.start, true
			}
		}
	}
	return start, end
}

// seatPremiumRank is plans.rank of premium (000026 seed: free 0, trial 1, premium 2; ranks
// are not editable in the admin).
const seatPremiumRank = 2

// seatSpan is one active seat grant (seats, start, end).
type seatSpan struct {
	seats      int
	start, end time.Time
}

func seatSpans(rows []sqlcgen.SeatTeacherPremiumRow) []seatSpan {
	out := make([]seatSpan, 0, len(rows))
	for _, r := range rows {
		out = append(out, seatSpan{seats: int(r.Seats), start: r.StartsAt.Time, end: r.EndsAt.Time})
	}
	return out
}

// seatPremiumRun is the Premium run of a teacher's ACTIVE seat grants (round-1 review): ok
// when they hold SeatPremiumMin+ seats now; end is the first moment the total drops below
// SeatPremiumMin (grants walked in end order), not the end of the longest grant, so the plan's
// end date and the renewal banner are right (5 seats for 3 days + 1 for 12 months: 3 days).
func seatPremiumRun(grants []seatSpan) (start, end time.Time, ok bool) {
	total := 0
	for _, g := range grants {
		total += g.seats
		if start.IsZero() || g.start.Before(start) {
			start = g.start
		}
	}
	if total < SeatPremiumMin {
		return time.Time{}, time.Time{}, false
	}
	sorted := slices.Clone(grants)
	slices.SortStableFunc(sorted, func(a, b seatSpan) int { return a.end.Compare(b.end) })
	for _, g := range sorted {
		total -= g.seats
		if total < SeatPremiumMin {
			return start, g.end, true
		}
	}
	return start, sorted[len(sorted)-1].end, true // not reached: the total ends at 0
}

// State is the user's effective plan and its limits.
func (s *EntitlementService) State(ctx context.Context, userID uuid.UUID) (PlanState, []Limit, error) {
	return s.stateOn(ctx, s.db, userID)
}

func (s *EntitlementService) stateOn(ctx context.Context, db *repository.Billing, userID uuid.UUID) (PlanState, []Limit, error) {
	rows, err := db.ListUserSubscriptions(ctx, userID)
	if err != nil {
		return PlanState{}, nil, fmt.Errorf("list subscriptions: %w", err)
	}
	blocks := toBlocks(rows)
	// CLS-002 A2: a teacher with SeatPremiumMin+ active class seats has Premium meanwhile
	// (one Premium block over the active seat grants; no grace after them).
	if grants, err := db.SeatTeacherPremium(ctx, sqlcgen.SeatTeacherPremiumParams{TeacherID: userID, Now: repository.TS(s.now())}); err != nil {
		return PlanState{}, nil, fmt.Errorf("teacher seats: %w", err)
	} else if start, end, ok := seatPremiumRun(seatSpans(grants)); ok {
		blocks = append(blocks, planBlock{plan: PlanPremium, rank: seatPremiumRank, start: start, end: end, source: "class_seats"})
	}
	st := ResolvePlan(blocks, s.now())
	lrows, err := db.ListPlanLimitsFor(ctx, st.Code)
	if err != nil {
		return PlanState{}, nil, fmt.Errorf("list limits: %w", err)
	}
	limits := make([]Limit, 0, len(lrows))
	for _, l := range lrows {
		limits = append(limits, s.capped(Limit{Metric: l.Metric, Period: l.Period, Max: int(l.MaxUnits)}))
	}
	return st, limits, nil
}

// capped applies the TTS emergency cap to the per-day TTS limit (the AI cap is a separate
// counter: see Reserve).
func (s *EntitlementService) capped(l Limit) Limit {
	if l.Period != PeriodDay || l.Metric != MetricTTS {
		return l
	}
	if c := s.ttsCap; c > 0 && (l.Max == Unlimited || l.Max > c) {
		l.Max = c
	}
	return l
}

// periodStart is the counter's period start for a limit (UTC day/month, run start).
func periodStart(period string, now time.Time, st PlanState) time.Time {
	u := now.UTC()
	switch period {
	case PeriodMonth:
		return time.Date(u.Year(), u.Month(), 1, 0, 0, 0, 0, time.UTC)
	case PeriodTotal:
		if st.StartedAt != nil {
			t := st.StartedAt.UTC()
			return time.Date(t.Year(), t.Month(), t.Day(), 0, 0, 0, 0, time.UTC)
		}
	}
	return time.Date(u.Year(), u.Month(), u.Day(), 0, 0, 0, 0, time.UTC)
}

// resetsAt is when a period's counter starts again (nil for a total: when the plan ends).
func resetsAt(period string, now time.Time) *time.Time {
	u := now.UTC()
	var t time.Time
	switch period {
	case PeriodDay:
		t = time.Date(u.Year(), u.Month(), u.Day()+1, 0, 0, 0, 0, time.UTC)
	case PeriodMonth:
		t = time.Date(u.Year(), u.Month()+1, 1, 0, 0, 0, 0, time.UTC)
	default:
		return nil
	}
	return &t
}

// Reserve takes one unit of metric for the user under every limit of their plan for it (a
// metric may have a per-day and a per-month limit). All counters move in one transaction:
// each step is the atomic ReserveUsage, and a refused step rolls back the others. Over a
// limit: *QuotaError. A metric the plan does not list is refused (deny by default).
func (s *EntitlementService) Reserve(ctx context.Context, userID uuid.UUID, metric string) (*Reservation, error) {
	if !ValidMetric(metric) {
		return nil, fmt.Errorf("unknown metric %q", metric)
	}
	now := s.now()
	r := &Reservation{UserID: userID, Metric: metric}
	err := s.db.InTx(ctx, func(tx *repository.Billing) error {
		// A disabled account gets nothing, even with an access token that is still valid.
		dis, err := tx.UserDisabledAt(ctx, userID)
		if repository.IsNoRows(err) || (err == nil && dis.Valid) {
			return ErrAccountDisabled
		}
		if err != nil {
			return fmt.Errorf("read account: %w", err)
		}
		st, limits, err := s.stateOn(ctx, tx, userID)
		if err != nil {
			return err
		}
		var mine []Limit
		for _, l := range limits {
			if l.Metric == metric {
				mine = append(mine, l)
			}
		}
		if len(mine) == 0 {
			return &QuotaError{Metric: metric, Period: PeriodDay, Limit: 0, Plan: st.Code, ResetsAt: resetsAt(PeriodDay, now)}
		}
		// Day first, then month, then total: the shortest period is the one learners hit.
		sort.Slice(mine, func(i, j int) bool { return periodOrder(mine[i].Period) < periodOrder(mine[j].Period) })
		for _, l := range mine {
			max := l.Max
			if max == Unlimited {
				max = math.MaxInt32
			}
			start := periodStart(l.Period, now, st)
			_, err := tx.ReserveUsage(ctx, sqlcgen.ReserveUsageParams{
				UserID: userID, Metric: metric, Period: l.Period, PeriodStart: repository.Date(start), MaxUnits: int32(max),
			})
			if repository.IsNoRows(err) {
				qe := &QuotaError{Metric: metric, Period: l.Period, Limit: l.Max, Plan: st.Code, ResetsAt: resetsAt(l.Period, now)}
				if l.Period == PeriodTotal {
					qe.ResetsAt = st.EndsAt
				}
				return qe
			}
			if err != nil {
				return fmt.Errorf("reserve usage: %w", err)
			}
			r.keys = append(r.keys, counterKey{metric: metric, period: l.Period, start: start})
		}
		// The kill switch: every AI metric of the day together (as the old in-memory quota).
		if s.dayCap > 0 && metric != MetricTTS {
			start := periodStart(PeriodDay, now, st)
			_, err := tx.ReserveUsage(ctx, sqlcgen.ReserveUsageParams{
				UserID: userID, Metric: MetricAITotal, Period: PeriodDay, PeriodStart: repository.Date(start), MaxUnits: int32(s.dayCap),
			})
			if repository.IsNoRows(err) {
				return &QuotaError{Metric: metric, Period: PeriodDay, Limit: s.dayCap, Plan: st.Code, ResetsAt: resetsAt(PeriodDay, now), Cap: true}
			}
			if err != nil {
				return fmt.Errorf("reserve usage: %w", err)
			}
			r.keys = append(r.keys, counterKey{metric: MetricAITotal, period: PeriodDay, start: start})
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	return r, nil
}

func periodOrder(p string) int {
	switch p {
	case PeriodDay:
		return 0
	case PeriodMonth:
		return 1
	}
	return 2
}

// Release gives back the units of a failed call. Errors are logged (the call already failed).
func (s *EntitlementService) Release(ctx context.Context, r *Reservation) {
	if r == nil {
		return
	}
	for _, k := range r.keys {
		if err := s.db.ReleaseUsage(context.WithoutCancel(ctx), sqlcgen.ReleaseUsageParams{
			UserID: r.UserID, Metric: k.metric, Period: k.period, PeriodStart: repository.Date(k.start),
		}); err != nil {
			log.Printf("entitlements: release %s for %s: %v", r.Metric, r.UserID, err)
		}
	}
}

// ReserveKillSwitch takes one unit of the per-user daily AI kill switch only (ai_total, no
// plan metric) for a server-side LLM call the learner did not ask for directly (practice
// sentence refills). Over the cap: *QuotaError with Cap. Off (no cap) or a disabled account:
// nothing is counted / ErrAccountDisabled. release gives the unit back after a failed call.
func (s *EntitlementService) ReserveKillSwitch(ctx context.Context, userID uuid.UUID) (func(), error) {
	now := s.now()
	start := periodStart(PeriodDay, now, PlanState{})
	err := s.db.InTx(ctx, func(tx *repository.Billing) error {
		dis, err := tx.UserDisabledAt(ctx, userID)
		if repository.IsNoRows(err) || (err == nil && dis.Valid) {
			return ErrAccountDisabled
		}
		if err != nil {
			return fmt.Errorf("read account: %w", err)
		}
		if s.dayCap <= 0 {
			return nil
		}
		_, err = tx.ReserveUsage(ctx, sqlcgen.ReserveUsageParams{
			UserID: userID, Metric: MetricAITotal, Period: PeriodDay, PeriodStart: repository.Date(start), MaxUnits: int32(s.dayCap),
		})
		if repository.IsNoRows(err) {
			return &QuotaError{Metric: MetricAITotal, Period: PeriodDay, Limit: s.dayCap, ResetsAt: resetsAt(PeriodDay, now), Cap: true}
		}
		return err
	})
	if err != nil {
		return nil, err
	}
	if s.dayCap <= 0 {
		return func() {}, nil
	}
	return func() {
		if err := s.db.ReleaseUsage(context.WithoutCancel(ctx), sqlcgen.ReleaseUsageParams{
			UserID: userID, Metric: MetricAITotal, Period: PeriodDay, PeriodStart: repository.Date(start),
		}); err != nil {
			log.Printf("entitlements: release ai_total: %v", err)
		}
	}, nil
}

// StartMock starts a mock test: the caller reserved one mock_tests unit; the session lets
// the test's answers and follow-ups through without other units.
func (s *EntitlementService) StartMock(ctx context.Context, userID uuid.UUID) (uuid.UUID, time.Time, error) {
	exp := s.now().Add(MockSessionTTL)
	m, err := s.db.CreateMockSession(ctx, sqlcgen.CreateMockSessionParams{
		UserID: userID, MaxUses: MockSessionMaxUses, ExpiresAt: repository.TS(exp),
	})
	if err != nil {
		return uuid.UUID{}, time.Time{}, fmt.Errorf("create mock session: %w", err)
	}
	return m.ID, exp, nil
}

// UseMock takes one use of the user's running mock test; false when it is not theirs, has
// expired or is used up (the call is then metered normally).
func (s *EntitlementService) UseMock(ctx context.Context, userID, sessionID uuid.UUID) (bool, error) {
	now := s.now()
	used := false
	err := s.db.InTx(ctx, func(tx *repository.Billing) error {
		_, err := tx.UseMockSession(ctx, sqlcgen.UseMockSessionParams{ID: sessionID, UserID: userID, Now: repository.TS(now)})
		if repository.IsNoRows(err) {
			return nil
		}
		if err != nil {
			return err
		}
		// The kill switch counts covered calls too (without using a plan metric): over it the
		// session use is rolled back with the transaction.
		if s.dayCap > 0 {
			_, err := tx.ReserveUsage(ctx, sqlcgen.ReserveUsageParams{
				UserID: userID, Metric: MetricAITotal, Period: PeriodDay, PeriodStart: repository.Date(periodStart(PeriodDay, now, PlanState{})), MaxUnits: int32(s.dayCap),
			})
			if repository.IsNoRows(err) {
				return &QuotaError{Metric: MetricMock, Period: PeriodDay, Limit: s.dayCap, ResetsAt: resetsAt(PeriodDay, now), Cap: true}
			}
			if err != nil {
				return err
			}
		}
		used = true
		return nil
	})
	return used && err == nil, err
}

// ReleaseMock gives back a mock-test use whose call failed (and its kill-switch unit).
func (s *EntitlementService) ReleaseMock(ctx context.Context, userID, sessionID uuid.UUID) {
	ctx = context.WithoutCancel(ctx)
	if err := s.db.ReleaseMockSession(ctx, sqlcgen.ReleaseMockSessionParams{ID: sessionID, UserID: userID}); err != nil {
		log.Printf("entitlements: release mock use: %v", err)
	}
	if s.dayCap > 0 {
		if err := s.db.ReleaseUsage(ctx, sqlcgen.ReleaseUsageParams{
			UserID: userID, Metric: MetricAITotal, Period: PeriodDay, PeriodStart: repository.Date(periodStart(PeriodDay, s.now(), PlanState{})),
		}); err != nil {
			log.Printf("entitlements: release ai_total: %v", err)
		}
	}
}

// RecordUsage stores the provider units of a call that went through (cost estimate).
// coveredBy = "mock_test" for answers inside a mock test. Errors are logged only.
func (s *EntitlementService) RecordUsage(ctx context.Context, userID uuid.UUID, metric string, u UsageUnits, coveredBy string) {
	if u.Unit == "" {
		u = DefaultUnits(metric)
	}
	uid := userID
	if err := s.db.InsertUsageEvent(context.WithoutCancel(ctx), sqlcgen.InsertUsageEventParams{
		UserID: repository.UUIDParam(&uid), Metric: metric, Provider: u.Provider, Unit: u.Unit,
		Units: repository.Numeric(u.Units), CoveredBy: repository.Text(coveredBy),
	}); err != nil {
		log.Printf("entitlements: usage event: %v", err)
	}
}

// ClientEvent records an event sent by the app (POST /api/events): only for an enabled
// account, at most EventRatePerMinute a minute, props already checked by the handler.
func (s *EntitlementService) ClientEvent(ctx context.Context, userID uuid.UUID, name string, props map[string]any) error {
	if !ClientEvents[name] {
		return ErrBillingBadInput
	}
	dis, err := s.db.UserDisabledAt(ctx, userID)
	if repository.IsNoRows(err) || (err == nil && dis.Valid) {
		return ErrAccountDisabled
	}
	if err != nil {
		return err
	}
	if props == nil {
		props = map[string]any{}
	}
	raw, err := json.Marshal(props)
	if err != nil {
		return err
	}
	// Lock + count + insert in one transaction: atomic under parallel requests; only the
	// learner's own client events count (server events such as quota_exceeded do not).
	return s.db.InTx(ctx, func(tx *repository.Billing) error {
		if err := tx.LockUserEvents(ctx, userID); err != nil {
			return err
		}
		n, err := tx.InsertClientEvent(ctx, sqlcgen.InsertClientEventParams{
			UserID: userID, Name: name, Props: raw, Since: repository.TS(s.now().Add(-time.Minute)), MaxEvents: EventRatePerMinute,
		})
		if err != nil {
			return err
		}
		if n == 0 {
			return ErrEventRateLimited
		}
		return nil
	})
}

// Event records a product event (fixed names; props are small, no personal data).
func (s *EntitlementService) Event(ctx context.Context, userID *uuid.UUID, name string, props map[string]any) error {
	if props == nil {
		props = map[string]any{}
	}
	raw, err := json.Marshal(props)
	if err != nil {
		return err
	}
	return s.db.InsertAppEvent(context.WithoutCancel(ctx), sqlcgen.InsertAppEventParams{
		Name: name, Props: raw, UserID: repository.UUIDParam(userID),
	})
}

// StartTrial gives a new account the 7-day reverse trial (once per account; a second call
// does nothing). Called right after sign-up.
func (s *EntitlementService) StartTrial(ctx context.Context, userID uuid.UUID) error {
	now := s.now()
	_, err := s.db.InsertTrialSubscription(ctx, sqlcgen.InsertTrialSubscriptionParams{
		UserID: userID, StartsAt: repository.TS(now), EndsAt: repository.TS(now.Add(TrialDays * 24 * time.Hour)),
	})
	if repository.IsNoRows(err) {
		return nil
	}
	if err != nil {
		return fmt.Errorf("start trial: %w", err)
	}
	uid := userID
	_ = s.Event(ctx, &uid, EventTrialStarted, map[string]any{"days": TrialDays})
	return nil
}

// MetricUsage is one limit with what the user used of it.
type MetricUsage struct {
	Metric   string
	Period   string
	Limit    int
	Used     int
	ResetsAt *time.Time
}

// Entitlements is the learner view: plan, dates, limits and usage.
type Entitlements struct {
	Plan   PlanState
	Usage  []MetricUsage
	Now    time.Time
	Banner *RenewalBanner
}

// Entitlements returns the user's plan, limits and current usage.
func (s *EntitlementService) Entitlements(ctx context.Context, userID uuid.UUID) (*Entitlements, error) {
	st, limits, err := s.State(ctx, userID)
	if err != nil {
		return nil, err
	}
	now := s.now()
	since := periodStart(PeriodMonth, now, st)
	if st.StartedAt != nil && st.StartedAt.Before(since) {
		since = periodStart(PeriodTotal, now, st)
	}
	rows, err := s.db.ListUsageSince(ctx, sqlcgen.ListUsageSinceParams{UserID: userID, PeriodStart: repository.Date(since)})
	if err != nil {
		return nil, fmt.Errorf("list usage: %w", err)
	}
	used := map[string]int{}
	for _, r := range rows {
		used[r.Metric+"|"+r.Period+"|"+r.PeriodStart.Time.Format(time.DateOnly)] = int(r.Used)
	}
	out := &Entitlements{Plan: st, Now: now}
	for _, m := range Metrics {
		for _, l := range limits {
			if l.Metric != m {
				continue
			}
			start := periodStart(l.Period, now, st)
			mu := MetricUsage{Metric: m, Period: l.Period, Limit: l.Max, Used: used[m+"|"+l.Period+"|"+start.Format(time.DateOnly)], ResetsAt: resetsAt(l.Period, now)}
			if l.Period == PeriodTotal {
				mu.ResetsAt = st.EndsAt
			}
			out.Usage = append(out.Usage, mu)
		}
	}
	sort.SliceStable(out.Usage, func(i, j int) bool {
		if out.Usage[i].Metric != out.Usage[j].Metric {
			return metricIndex(out.Usage[i].Metric) < metricIndex(out.Usage[j].Metric)
		}
		return periodOrder(out.Usage[i].Period) < periodOrder(out.Usage[j].Period)
	})
	out.Banner = RenewalBannerFor(st, now)
	return out, nil
}

func metricIndex(m string) int {
	for i, x := range Metrics {
		if x == m {
			return i
		}
	}
	return len(Metrics)
}

// RenewalBanner is the in-app reminder before and after a Premium or trial run ends
// (business review: T-7, T-3, T-1, T0 and grace). E-mail reminders come with P3.
type RenewalBanner struct {
	Kind     string // ends_soon, last_day, grace, trial_ends_soon, trial_last_day
	DaysLeft int    // whole days until the end (ends_soon) or the end of grace (grace)
	EndsAt   time.Time
}

// RenewalBannerFor decides the banner: Premium ending in 7, 3 or 1 days (and every day in
// between: the banner text counts down), the last day, then each day of grace; the trial's
// last 2 days. Nil = no banner.
func RenewalBannerFor(st PlanState, now time.Time) *RenewalBanner {
	if st.EndsAt == nil {
		return nil
	}
	if st.InGrace && st.GraceEndsAt != nil {
		return &RenewalBanner{Kind: "grace", DaysLeft: ceilDays(st.GraceEndsAt.Sub(now)), EndsAt: *st.GraceEndsAt}
	}
	left := st.EndsAt.Sub(now)
	if left <= 0 {
		return nil
	}
	days := ceilDays(left)
	switch st.Code {
	case PlanPremium:
		if left <= 24*time.Hour {
			return &RenewalBanner{Kind: "last_day", DaysLeft: 1, EndsAt: *st.EndsAt}
		}
		if days <= 7 {
			return &RenewalBanner{Kind: "ends_soon", DaysLeft: days, EndsAt: *st.EndsAt}
		}
	case PlanTrial:
		if left <= 24*time.Hour {
			return &RenewalBanner{Kind: "trial_last_day", DaysLeft: 1, EndsAt: *st.EndsAt}
		}
		if days <= 2 {
			return &RenewalBanner{Kind: "trial_ends_soon", DaysLeft: days, EndsAt: *st.EndsAt}
		}
	}
	return nil
}

func ceilDays(d time.Duration) int {
	if d <= 0 {
		return 0
	}
	return int((d + 24*time.Hour - 1) / (24 * time.Hour))
}

// ErrNoMetering: the service is not configured (handlers without entitlements).
var ErrNoMetering = errors.New("metering is not configured")

// Retention of the P2 tables (Cleanup, hourly).
const (
	CounterRetentionDays  = 90
	UsageEventRetention   = 180
	AppEventRetentionDays = 90
)

// Cleanup deletes counters older than 90 days, usage events older than 180 days, product
// events older than 90 days and mock-test sessions expired for a day.
func (s *EntitlementService) Cleanup(ctx context.Context) {
	now := s.now()
	run := func(what string, f func() (int64, error)) {
		if n, err := f(); err != nil {
			log.Printf("entitlements: clean-up %s: %v", what, err)
		} else if n > 0 {
			log.Printf("entitlements: deleted %d old %s", n, what)
		}
	}
	run("usage counters", func() (int64, error) {
		return s.db.DeleteOldUsageCounters(ctx, repository.Date(now.AddDate(0, 0, -CounterRetentionDays)))
	})
	run("usage events", func() (int64, error) {
		return s.db.DeleteOldUsageEvents(ctx, repository.TS(now.AddDate(0, 0, -UsageEventRetention)))
	})
	run("product events", func() (int64, error) {
		return s.db.DeleteOldAppEvents(ctx, repository.TS(now.AddDate(0, 0, -AppEventRetentionDays)))
	})
	run("mock-test sessions", func() (int64, error) {
		return s.db.DeleteOldMockSessions(ctx, repository.TS(now.Add(-24*time.Hour)))
	})
}

// RunCleanup runs Cleanup now and then every interval until ctx ends.
func (s *EntitlementService) RunCleanup(ctx context.Context, every time.Duration) {
	t := time.NewTicker(every)
	defer t.Stop()
	for {
		s.Cleanup(ctx)
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		}
	}
}
