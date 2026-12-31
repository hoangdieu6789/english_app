package handler

import (
	"context"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/labstack/echo/v4"

	"englishapp/backend/internal/domain"
	"englishapp/backend/internal/i18n"
	"englishapp/backend/internal/middleware"
	"englishapp/backend/internal/service"
)

const maxAudioUploadBytes = service.MaxAudioUploadBytes

type PronunciationHandler struct {
	svc       *service.PronunciationService
	questions *service.IeltsQuestionService
	meter     middleware.Metering // ielts_grading (nil: not metered)
	homework  *service.HomeworkService
}

// UseHomework turns on homework answers (CLS-002): results, the class pool for grading.
func (h *PronunciationHandler) UseHomework(hw *service.HomeworkService) { h.homework = hw }

func NewPronunciationHandler(svc *service.PronunciationService, questions *service.IeltsQuestionService) *PronunciationHandler {
	return &PronunciationHandler{svc: svc, questions: questions}
}

func (h *PronunciationHandler) Routes(api *echo.Group, mw RouteMiddleware) {
	pron := api.Group("/pronunciation")
	pron.POST("/attempts", h.SubmitAttempt, mw.RequireAuth, mw.MeterHomework(service.MetricSpeech, true, false))
	pron.GET("/attempts", h.History, mw.RequireAuth)
	pron.POST("/word", h.ScoreWord, mw.RequireAuth, mw.MeterHomework(service.MetricSpeech, false, true))
	pron.GET("/attempts/:id", h.GetAttempt, mw.RequireAuth)
}

// SubmitAttempt accepts multipart form fields:
//
//	audio          WAV file (16 kHz mono PCM)
//	referenceText  sentence to read; required for taskType=shadowing, empty for IELTS parts
//	taskType       "shadowing" (default) or an IELTS part: part1, part2, part3, full_test
//	taskPrompt     question(s) or cue card the learner answered (IELTS parts)
//	questionSetId  IELTS question set answered (optional; GET /api/ielts/next), so the
//	               learner's progress per set can be tracked
//	assignmentId   homework (CLS-002, optional) + position: the item answered. The meter
//	position       checked them; the item's prompt and set replace taskPrompt/questionSetId.
func (h *PronunciationHandler) SubmitAttempt(c echo.Context) error {
	uid, err := requireUserID(c)
	if err != nil {
		return err
	}

	taskType := strings.TrimSpace(c.FormValue("taskType"))
	if taskType == "" {
		taskType = service.TaskShadowing
	}
	if !h.svc.HasTask(taskType) {
		return echo.NewHTTPError(http.StatusBadRequest, "unknown taskType")
	}

	referenceText := c.FormValue("referenceText")
	if referenceText == "" && taskType == service.TaskShadowing {
		return echo.NewHTTPError(http.StatusBadRequest, "missing referenceText")
	}

	ticket, homework := middleware.HomeworkTicket(c)
	var questionSetID *uuid.UUID
	if !homework { // homework: the item's set (below); the form's questionSetId is ignored
		if questionSetID, err = h.questionSetID(c, taskType); err != nil {
			return err
		}
	}

	fileHeader, err := c.FormFile("audio")
	if err != nil {
		return echo.NewHTTPError(http.StatusBadRequest, "missing audio file")
	}
	if fileHeader.Size > maxAudioUploadBytes {
		return echo.NewHTTPError(http.StatusRequestEntityTooLarge, "audio file too large")
	}

	file, err := fileHeader.Open()
	if err != nil {
		return echo.NewHTTPError(http.StatusBadRequest, "cannot read audio file")
	}
	defer file.Close()

	audioBytes, err := io.ReadAll(file)
	if err != nil {
		return echo.NewHTTPError(http.StatusInternalServerError, "failed to read audio file").SetInternal(err)
	}

	task := service.SpeakingTask{
		Type:          taskType,
		Prompt:        c.FormValue("taskPrompt"),
		QuestionSetID: questionSetID,
		FeedbackLang:  attemptLang(c),
	}
	if homework {
		// The server's frozen item, not what the page sent.
		task.Prompt, task.QuestionSetID = ticket.TaskPrompt(), ticket.QuestionSetID
		if h.homework == nil {
			return middleware.HomeworkErrorResponse(c, service.ErrAssignmentNotFound)
		}
	}
	if secs, _, ok := service.AudioLevel(audioBytes); ok {
		c.Set(middleware.ContextKeyUsageUnits, service.UsageUnits{Provider: "azure_speech", Unit: "seconds", Units: secs})
	}
	var grading gradingUnit
	gradedBy := ""
	if homework {
		grading, gradedBy, err = h.reserveHomeworkGrading(c, uid, &task, ticket)
	} else {
		grading, err = h.reserveGrading(c, uid, &task)
	}
	if err != nil {
		return err
	}
	middleware.MarkProviderCall(c) // a homework unit is billed from here unless Azure fails
	attempt, err := h.svc.SubmitAttempt(c.Request().Context(), uid, audioBytes, referenceText, task)
	if err != nil {
		grading.giveBack()
		if r := audioTooLong(c, middleware.RequestLang(c), err); r != nil {
			return r
		}
		log.Printf("submit attempt: user=%s task=%s: %v", uid, taskType, err)
		var noSpeech *service.NoSpeechError
		if errors.As(err, &noSpeech) {
			return echo.NewHTTPError(http.StatusUnprocessableEntity,
				fmt.Sprintf(i18n.T(middleware.RequestLang(c), i18n.MsgNoSpeechStatus), noSpeech.Status))
		}
		return echo.NewHTTPError(http.StatusInternalServerError, i18n.T(middleware.RequestLang(c), i18n.MsgScoringFailed)).SetInternal(err)
	}
	if attempt.GradingStatus != domain.GradingPending {
		grading.giveBack() // the LLM step did not start (no LLM, rubric error): nothing to count
	}
	if homework {
		if task.GradingLocked && gradedBy != service.GradedByLockedPool && gradedBy != service.GradedByLockedDaily {
			gradedBy = service.GradedByLocked
		}
		if err := h.homework.RecordAttempt(c.Request().Context(), ticket, attempt, gradedBy); err != nil {
			if r := middleware.HomeworkErrorResponse(c, err); r != nil {
				return r
			}
			return echo.NewHTTPError(http.StatusInternalServerError, "failed to save the homework result").SetInternal(err)
		}
	}

	return c.JSON(http.StatusCreated, toAttemptJSON(attempt))
}

// reserveHomeworkGrading bills the LLM step of a homework answer: the class pool first
// (class_grading; the learner holds a seat, the pool has units, under the daily cap), else
// the learner's own ielts_grading (reserveGrading: over it the answer is locked, plan_limit).
// gradedBy says who paid (class_pool / own_plan); locked is set by the caller. A seat holder
// whose pool is empty (or daily cap reached) and whose plan is over too is locked with reason
// class_pool_empty / class_pool_daily (gradedBy locked_pool / locked_daily): the class is the
// cause, the page shows no Premium upsell.
func (h *PronunciationHandler) reserveHomeworkGrading(c echo.Context, uid uuid.UUID, task *service.SpeakingTask, t *service.HomeworkTicket) (gradingUnit, string, error) {
	own := service.GradedByOwn
	if middleware.HomeworkPooled(c) {
		own = service.GradedByPool // no LLM step: the speech unit decides
	}
	if h.meter == nil || !h.svc.NeedsLLM(task.Type) {
		g, err := h.reserveGrading(c, uid, task)
		return g, own, err
	}
	ctx := c.Request().Context()
	pr, miss, err := h.homework.ReservePool(ctx, t, service.MetricClassGrading)
	if err != nil {
		var qe *service.QuotaError
		if errors.As(err, &qe) {
			// The daily AI kill switch: score the answer, lock the criteria (as over a plan).
			task.GradingLocked = true
			return gradingUnit{}, service.GradedByLocked, nil
		}
		if errors.Is(err, service.ErrAccountDisabled) {
			return gradingUnit{}, "", middleware.ReserveErrorResponse(c, h.meter, uid, err)
		}
		log.Printf("homework pool: %v", err)
		task.GradingLocked = true
		task.GradingLockReason = service.ReasonUsageUnavailable
		return gradingUnit{}, service.GradedByLocked, nil
	}
	if pr == nil {
		g, err := h.reserveGrading(c, uid, task)
		if err == nil && task.GradingLocked && task.GradingLockReason == "" {
			switch miss {
			case service.PoolEmpty:
				task.GradingLockReason = middleware.ReasonClassPoolEmpty
				return g, service.GradedByLockedPool, nil
			case service.PoolDailyCap:
				task.GradingLockReason = middleware.ReasonClassPoolDaily
				return g, service.GradedByLockedDaily, nil
			}
		}
		return g, service.GradedByOwn, err
	}
	once := &sync.Once{}
	release := func() { once.Do(func() { h.homework.ReleasePool(context.Background(), pr) }) }
	task.OnGraded = func(ok bool) {
		if ok {
			h.homework.RecordUsage(context.Background(), t, service.MetricGrading, service.UsageUnits{}, service.GradedByPool)
		} else {
			release() // failed grading does not count
		}
	}
	return gradingUnit{release: release}, service.GradedByPool, nil
}

// UseEntitlements meters the LLM step of IELTS answers (ielts_grading, SUB-001 P2). nil =
// not metered.
func (h *PronunciationHandler) UseEntitlements(m middleware.Metering) { h.meter = m }

// gradingUnit is the ielts_grading unit an answer took (zero value: none).
type gradingUnit struct {
	m    middleware.Metering
	r    *service.Reservation
	once *sync.Once
	// release (pool units of homework) replaces m/r when set.
	release func()
}

func (g gradingUnit) giveBack() {
	if g.release != nil {
		g.release()
		return
	}
	if g.r == nil {
		return
	}
	g.once.Do(func() { g.m.Release(context.Background(), g.r) })
}

// reserveGrading takes one ielts_grading unit for an IELTS answer the LLM will grade. Over
// the plan limit the answer is still scored: the task is marked GradingLocked, so it keeps
// its Pronunciation band and fluency stats and the LLM criteria come back not_assessed with
// reason plan_limit (the UI shows them locked with an upgrade CTA) — no 429. An answer
// inside a running mock test is covered by the test. A failed LLM step gives the unit back.
func (h *PronunciationHandler) reserveGrading(c echo.Context, uid uuid.UUID, task *service.SpeakingTask) (gradingUnit, error) {
	if h.meter == nil || task.Type == service.TaskShadowing || !h.svc.NeedsLLM(task.Type) {
		return gradingUnit{}, nil
	}
	ctx := c.Request().Context()
	if _, covered := middleware.MockSession(c); covered {
		task.OnGraded = func(ok bool) {
			if ok {
				h.meter.RecordUsage(context.Background(), uid, service.MetricGrading, service.UsageUnits{}, "mock_test")
			}
		}
		return gradingUnit{}, nil
	}
	r, err := h.meter.Reserve(ctx, uid, service.MetricGrading)
	var qe *service.QuotaError
	if errors.As(err, &qe) {
		task.GradingLocked = true
		_ = h.meter.Event(ctx, &uid, service.EventQuotaExceeded, map[string]any{"metric": qe.Metric, "period": qe.Period, "plan": qe.Plan})
		return gradingUnit{}, nil
	}
	if errors.Is(err, service.ErrAccountDisabled) {
		return gradingUnit{}, middleware.ReserveErrorResponse(c, h.meter, uid, err)
	}
	if err != nil {
		// The usage store failed: score the answer but do not spend LLM calls unmetered; the
		// criteria say "try again later" (no upgrade hint: it is not the plan).
		log.Printf("ielts grading meter: %v", err)
		task.GradingLocked = true
		task.GradingLockReason = service.ReasonUsageUnavailable
		return gradingUnit{}, nil
	}
	g := gradingUnit{m: h.meter, r: r, once: &sync.Once{}}
	task.OnGraded = func(ok bool) {
		if ok {
			h.meter.RecordUsage(context.Background(), uid, service.MetricGrading, service.UsageUnits{}, "")
		} else {
			g.giveBack() // failed grading does not count
		}
	}
	return g, nil
}

// GetAttempt returns one of the learner's attempts. While gradingStatus is "pending" the
// LLM criteria are still being graded; poll until it is "done" or "failed".
func (h *PronunciationHandler) GetAttempt(c echo.Context) error {
	uid, err := requireUserID(c)
	if err != nil {
		return err
	}
	id, err := uuid.Parse(c.Param("id"))
	if err != nil {
		return echo.NewHTTPError(http.StatusBadRequest, "invalid attempt id")
	}
	attempt, err := h.svc.Get(c.Request().Context(), id, uid)
	if err != nil {
		return echo.NewHTTPError(http.StatusInternalServerError, "failed to load attempt").SetInternal(err)
	}
	if attempt == nil {
		return echo.NewHTTPError(http.StatusNotFound, "attempt not found")
	}
	return c.JSON(http.StatusOK, toAttemptJSON(attempt))
}

// questionSetID reads the optional questionSetId field and checks that the set exists and
// belongs to the task's IELTS part.
func (h *PronunciationHandler) questionSetID(c echo.Context, taskType string) (*uuid.UUID, error) {
	raw := strings.TrimSpace(c.FormValue("questionSetId"))
	if raw == "" {
		return nil, nil
	}
	id, err := uuid.Parse(raw)
	if err != nil {
		return nil, echo.NewHTTPError(http.StatusBadRequest, "invalid questionSetId")
	}
	switch err := h.questions.CheckSetForTask(c.Request().Context(), id, taskType); {
	case errors.Is(err, service.ErrQuestionSetNeedsPart), errors.Is(err, service.ErrQuestionSetForTask):
		return nil, echo.NewHTTPError(http.StatusBadRequest, err.Error())
	case err != nil:
		return nil, echo.NewHTTPError(http.StatusInternalServerError, "failed to load question set").SetInternal(err)
	}
	return &id, nil
}

func deref(s *string) string {
	if s == nil {
		return ""
	}
	return *s
}

// History lists the learner's attempts newest first (20 per page). Query: type (task type,
// empty = all), before (RFC 3339, from "next" of the previous page).
func (h *PronunciationHandler) History(c echo.Context) error {
	uid, err := requireUserID(c)
	if err != nil {
		return err
	}
	var before *time.Time
	if b := c.QueryParam("before"); b != "" {
		t, err := time.Parse(time.RFC3339Nano, b)
		if err != nil {
			return echo.NewHTTPError(http.StatusBadRequest, "invalid before")
		}
		before = &t
	}
	taskType := c.QueryParam("type")
	if taskType != "" && !h.svc.HasTask(taskType) {
		return echo.NewHTTPError(http.StatusBadRequest, "unknown task type")
	}
	hist, err := h.svc.History(c.Request().Context(), uid, taskType, before)
	if err != nil {
		log.Printf("history: %v", err)
		return echo.NewHTTPError(http.StatusInternalServerError, "failed to load history").SetInternal(err)
	}
	return c.JSON(http.StatusOK, toHistoryJSON(hist))
}

// ScoreWord scores one recording of a single word (multipart "audio" + "word"); not saved.
// A homework word (CLS-002: assignmentId + position, checked by the meter) scores the item's
// word, stores the score as the item's result and adds the word to My words.
func (h *PronunciationHandler) ScoreWord(c echo.Context) error {
	if _, err := requireUserID(c); err != nil {
		return err
	}
	word := strings.TrimSpace(c.FormValue("word"))
	ticket, homework := middleware.HomeworkTicket(c)
	if homework {
		if h.homework == nil {
			return middleware.HomeworkErrorResponse(c, service.ErrAssignmentNotFound)
		}
		word = ticket.Prompt
	}
	if validate.Var(word, "one_word") != nil {
		return echo.NewHTTPError(http.StatusBadRequest, "one word is required")
	}
	fileHeader, err := c.FormFile("audio")
	if err != nil {
		return echo.NewHTTPError(http.StatusBadRequest, "missing audio file")
	}
	if fileHeader.Size > maxAudioUploadBytes {
		return echo.NewHTTPError(http.StatusRequestEntityTooLarge, "audio file too large")
	}
	file, err := fileHeader.Open()
	if err != nil {
		return echo.NewHTTPError(http.StatusBadRequest, "cannot read audio file")
	}
	defer file.Close()
	audio, err := io.ReadAll(file)
	if err != nil {
		return echo.NewHTTPError(http.StatusInternalServerError, "failed to read audio file").SetInternal(err)
	}
	if secs, _, ok := service.AudioLevel(audio); ok {
		c.Set(middleware.ContextKeyUsageUnits, service.UsageUnits{Provider: "azure_speech", Unit: "seconds", Units: secs})
	}
	middleware.MarkProviderCall(c) // a homework unit is billed from here unless Azure fails
	res, err := h.svc.ScoreWord(c.Request().Context(), audio, word)
	if err != nil {
		if r := audioTooLong(c, middleware.RequestLang(c), err); r != nil {
			return r
		}
		var noSpeech *service.NoSpeechError
		if errors.As(err, &noSpeech) {
			return echo.NewHTTPError(http.StatusUnprocessableEntity, i18n.T(middleware.RequestLang(c), i18n.MsgNoSpeech))
		}
		log.Printf("score word: %v", err)
		return echo.NewHTTPError(http.StatusInternalServerError, i18n.T(middleware.RequestLang(c), i18n.MsgScoringFailed)).SetInternal(err)
	}
	if homework {
		gradedBy := service.GradedByOwn
		if middleware.HomeworkPooled(c) {
			gradedBy = service.GradedByPool
		}
		if err := h.homework.RecordWord(c.Request().Context(), ticket, res.Score, gradedBy); err != nil {
			if r := middleware.HomeworkErrorResponse(c, err); r != nil {
				return r
			}
			return echo.NewHTTPError(http.StatusInternalServerError, "failed to save the homework result").SetInternal(err)
		}
	}
	return c.JSON(http.StatusOK, toScoreWordJSON(word, res))
}

// attemptLang: the "lang" form field, else the request language header.
func attemptLang(c echo.Context) string {
	if l := c.FormValue("lang"); i18n.Supported(l) {
		return i18n.Normalize(l)
	}
	return middleware.RequestLang(c)
}

// audioTooLong is the 400 for a recording over its task's length cap (service.AudioTooLongError),
// nil for any other error. The cause stays the internal error: it wraps ErrNotDelivered, so
// the meter gives the unit back (nothing was sent to Azure).
func audioTooLong(c echo.Context, lang string, err error) *echo.HTTPError {
	var e *service.AudioTooLongError
	if !errors.As(err, &e) {
		return nil
	}
	return echo.NewHTTPError(http.StatusBadRequest, fmt.Sprintf(i18n.T(lang, i18n.MsgAudioTooLong), int(e.Max))).SetInternal(err)
}
