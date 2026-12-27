package middleware

import (
	"fmt"
	"net/http"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/labstack/echo/v4"

	"englishapp/backend/internal/i18n"
)

// DailyQuota limits how many AI requests (speech scoring, LLM, AI lessons) one learner may
// make per day, so a public server cannot spend the API keys without bound. Counts live in
// memory: one API replica is enough for this app, and a restart only gives learners a fresh
// count. The day is the UTC day (it starts at 07:00 Vietnam time).
type DailyQuota struct {
	limit int
	now   func() time.Time

	mu     sync.Mutex
	day    string
	counts map[uuid.UUID]int
}

// NewDailyQuota returns a quota of limit requests per learner per day; limit <= 0 = no limit.
func NewDailyQuota(limit int) *DailyQuota {
	return &DailyQuota{limit: limit, now: time.Now, counts: map[uuid.UUID]int{}}
}

// reserve takes one request from the learner's quota; false when it is used up.
func (q *DailyQuota) reserve(user uuid.UUID) bool {
	q.mu.Lock()
	defer q.mu.Unlock()
	if day := q.now().UTC().Format(time.DateOnly); day != q.day {
		q.day, q.counts = day, map[uuid.UUID]int{}
	}
	if q.counts[user] >= q.limit {
		return false
	}
	q.counts[user]++
	return true
}

// release gives back a request that failed, so errors do not use up the quota.
func (q *DailyQuota) release(user uuid.UUID) {
	q.mu.Lock()
	defer q.mu.Unlock()
	if q.counts[user] > 0 {
		q.counts[user]--
	}
}

// Reserve takes one unit from the learner's quota for handlers that count only some requests
// (GET /api/tts counts Azure cache misses). False when it is used up. A nil quota or a limit
// <= 0 always allows.
func (q *DailyQuota) Reserve(user uuid.UUID) bool {
	if q == nil || q.limit <= 0 {
		return true
	}
	return q.reserve(user)
}

// Release gives back a unit taken with Reserve (the request failed).
func (q *DailyQuota) Release(user uuid.UUID) {
	if q == nil || q.limit <= 0 {
		return
	}
	q.release(user)
}

// Max is the daily limit (<= 0: none).
func (q *DailyQuota) Max() int {
	if q == nil {
		return 0
	}
	return q.limit
}

// Limit is route middleware for AI routes. Put it after RequireAuth: it needs the user id.
// Over the limit it answers 429 with a message in the learner's language.
func (q *DailyQuota) Limit(next echo.HandlerFunc) echo.HandlerFunc {
	return func(c echo.Context) error {
		if q == nil || q.limit <= 0 {
			return next(c)
		}
		user, ok := c.Get(ContextKeyUserID).(uuid.UUID)
		if !ok {
			return echo.NewHTTPError(http.StatusUnauthorized, "not authenticated")
		}
		if !q.reserve(user) {
			msg := fmt.Sprintf(i18n.T(i18n.FromRequest(c), i18n.MsgAIDailyLimit), q.limit)
			return echo.NewHTTPError(http.StatusTooManyRequests, msg)
		}
		err := next(c)
		if err != nil || c.Response().Status >= http.StatusBadRequest {
			q.release(user)
		}
		return err
	}
}
