package handler

import (
	"encoding/json"
	"time"

	"github.com/google/uuid"

	"englishapp/backend/internal/domain"
	"englishapp/backend/internal/i18n"
	"englishapp/backend/internal/rbac"
	"englishapp/backend/internal/service"
)

// Typed response bodies (CODE-20). Each struct is the JSON contract of one response (or a
// part of one); the frontend types in lib/*-api.ts mirror them. Rules that keep the JSON as it
// was with the old map[string]any builders (dto_test.go checks every builder against a copy of
// the old code):
//   - field types are the domain types, so nil pointers and nil slices stay null;
//   - lists built here start as make(..., 0) and stay [] when empty;
//   - omitempty only where a key used to be left out (lessonJSON's detail fields, gameSaveJSON's
//     levelBand).

// ---------- auth ----------

// userJSON: POST /auth/register, POST /auth/login.
type userJSON struct {
	ID    uuid.UUID `json:"id"`
	Email string    `json:"email"`
}

func toUserJSON(u *domain.User) userJSON { return userJSON{ID: u.ID, Email: u.Email} }

// meJSON: GET /auth/me. role (SUB-001) is the account's rbac.Role; the frontend shows the
// admin console only for owner/admin (the API checks the role itself on every admin route).
type meJSON struct {
	ID          uuid.UUID `json:"id"`
	Email       string    `json:"email"`
	SelfBand    *float32  `json:"selfBand"`
	TargetBand  *float32  `json:"targetBand"`
	Lang        string    `json:"lang"`
	DailyGoal   int       `json:"dailyGoal"`
	SampleVoice string    `json:"sampleVoice"`
	Role        string    `json:"role"`
}

func toMeJSON(u *domain.User) meJSON {
	return meJSON{
		ID: u.ID, Email: u.Email, SelfBand: u.SelfBand, TargetBand: u.TargetBand,
		Lang:        i18n.Normalize(u.Lang),
		DailyGoal:   service.DailyGoalOrDefault(u.DailyGoal),
		SampleVoice: service.SampleVoiceOrDefault(u.SampleVoice),
		Role:        roleOrLearner(u.Role),
	}
}

// roleOrLearner: a user loaded without a role (test fakes) is a learner.
func roleOrLearner(role string) string {
	if role == "" {
		return string(rbac.Learner)
	}
	return role
}

// ---------- admin (SUB-001 P1) ----------

func userStatus(disabledAt *time.Time) string {
	if disabledAt != nil {
		return "disabled"
	}
	return "active"
}

// adminUserJSON: one row of GET /admin/users.
type adminUserJSON struct {
	ID         uuid.UUID  `json:"id"`
	Email      string     `json:"email"`
	Role       string     `json:"role"`
	Status     string     `json:"status"` // active | disabled
	DisabledAt *time.Time `json:"disabledAt"`
	LastSeenAt *time.Time `json:"lastSeenAt"`
	CreatedAt  time.Time  `json:"createdAt"`
	Attempts   int64      `json:"attempts"`
	// P1-c: activated = at least one scored attempt (activatedAt = the first one, null = not
	// yet); attempts7d = attempts in the last 7 days.
	Activated   bool       `json:"activated"`
	ActivatedAt *time.Time `json:"activatedAt"`
	Attempts7d  int64      `json:"attempts7d"`
	// P1-a: the invite label at sign-up; null = signed up without an invite.
	SignupSource *string `json:"signupSource"`
}

func optStr(s string) *string {
	if s == "" {
		return nil
	}
	return &s
}

// adminUserListJSON: GET /admin/users.
type adminUserListJSON struct {
	Users    []adminUserJSON `json:"users"`
	Total    int64           `json:"total"`
	Page     int             `json:"page"`
	PageSize int             `json:"pageSize"`
}

func toAdminUserListJSON(us []domain.AdminUser, total int64, page, size int) adminUserListJSON {
	out := adminUserListJSON{Users: make([]adminUserJSON, 0, len(us)), Total: total, Page: page, PageSize: size}
	for _, u := range us {
		out.Users = append(out.Users, adminUserJSON{
			ID: u.ID, Email: u.Email, Role: u.Role, Status: userStatus(u.DisabledAt), DisabledAt: u.DisabledAt,
			LastSeenAt: u.LastSeenAt, CreatedAt: u.CreatedAt, Attempts: u.Attempts,
			Activated: u.ActivatedAt != nil, ActivatedAt: u.ActivatedAt, Attempts7d: u.Attempts7d,
			SignupSource: optStr(u.SignupSource),
		})
	}
	return out
}

type adminUsageJSON struct {
	AttemptsTotal int64      `json:"attemptsTotal"`
	Attempts7d    int64      `json:"attempts7d"`
	LastAttemptAt *time.Time `json:"lastAttemptAt"`
	ActivatedAt   *time.Time `json:"activatedAt"` // first scored attempt; null = not activated
	Lessons       int64      `json:"lessons"`
	ReviewWords   int64      `json:"reviewWords"`
	GamePlays     int64      `json:"gamePlays"`
	LiveSessions  int64      `json:"liveSessions"`
}

type adminUserProfileJSON struct {
	ID         uuid.UUID  `json:"id"`
	Email      string     `json:"email"`
	Role       string     `json:"role"`
	Status     string     `json:"status"`
	DisabledAt *time.Time `json:"disabledAt"`
	LastSeenAt *time.Time `json:"lastSeenAt"`
	CreatedAt  time.Time  `json:"createdAt"`
	Lang       string     `json:"lang"`
	SelfBand   *float32   `json:"selfBand"`
	TargetBand *float32   `json:"targetBand"`
	DailyGoal  int        `json:"dailyGoal"`
	// P1-a / P1-b: invite label at sign-up and the consent record (null for older accounts).
	SignupSource    *string    `json:"signupSource"`
	TermsAcceptedAt *time.Time `json:"termsAcceptedAt"`
	TermsVersion    *string    `json:"termsVersion"`
}

// adminUserDetailJSON: GET /admin/users/:id. No password hash, no tokens.
type adminUserDetailJSON struct {
	User  adminUserProfileJSON `json:"user"`
	Usage adminUsageJSON       `json:"usage"`
}

func toAdminUserDetailJSON(d *service.UserDetail) adminUserDetailJSON {
	u, g := d.User, d.Usage
	return adminUserDetailJSON{
		User: adminUserProfileJSON{
			ID: u.ID, Email: u.Email, Role: roleOrLearner(u.Role), Status: userStatus(u.DisabledAt),
			DisabledAt: u.DisabledAt, LastSeenAt: u.LastSeenAt, CreatedAt: u.CreatedAt,
			Lang: i18n.Normalize(u.Lang), SelfBand: u.SelfBand, TargetBand: u.TargetBand,
			DailyGoal:    service.DailyGoalOrDefault(u.DailyGoal),
			SignupSource: optStr(u.SignupSource), TermsAcceptedAt: u.TermsAcceptedAt, TermsVersion: optStr(u.TermsVersion),
		},
		Usage: adminUsageJSON{
			AttemptsTotal: g.AttemptsTotal, Attempts7d: g.Attempts7d, LastAttemptAt: g.LastAttemptAt, ActivatedAt: g.ActivatedAt,
			Lessons: g.Lessons, ReviewWords: g.ReviewWords, GamePlays: g.GamePlays, LiveSessions: g.LiveSessions,
		},
	}
}

// adminStatsJSON: GET /admin/stats.
type adminStatsJSON struct {
	UsersTotal    int64 `json:"usersTotal"`
	Admins        int64 `json:"admins"`
	Disabled      int64 `json:"disabled"`
	New7d         int64 `json:"new7d"`
	Active7d      int64 `json:"active7d"`
	AttemptsToday int64 `json:"attemptsToday"`
	Attempts7d    int64 `json:"attempts7d"`
	Lessons7d     int64 `json:"lessons7d"`
}

func toAdminStatsJSON(o *domain.AdminOverview) adminStatsJSON {
	return adminStatsJSON{
		UsersTotal: o.UsersTotal, Admins: o.Admins, Disabled: o.Disabled, New7d: o.New7d, Active7d: o.Active7d,
		AttemptsToday: o.AttemptsToday, Attempts7d: o.Attempts7d, Lessons7d: o.Lessons7d,
	}
}

type auditEntryJSON struct {
	ID          int64           `json:"id"`
	ActorID     *uuid.UUID      `json:"actorId"`
	ActorEmail  string          `json:"actorEmail"`
	Action      string          `json:"action"`
	TargetType  string          `json:"targetType"`
	TargetID    string          `json:"targetId"`
	TargetEmail string          `json:"targetEmail"`
	Detail      json.RawMessage `json:"detail"`
	CreatedAt   time.Time       `json:"createdAt"`
}

// auditListJSON: GET /admin/audit.
type auditListJSON struct {
	Entries  []auditEntryJSON `json:"entries"`
	Total    int64            `json:"total"`
	Page     int              `json:"page"`
	PageSize int              `json:"pageSize"`
}

func toAuditListJSON(es []domain.AuditEntry, total int64, page, size int) auditListJSON {
	out := auditListJSON{Entries: make([]auditEntryJSON, 0, len(es)), Total: total, Page: page, PageSize: size}
	for _, e := range es {
		detail := e.Detail
		if len(detail) == 0 {
			detail = json.RawMessage("{}")
		}
		out.Entries = append(out.Entries, auditEntryJSON{
			ID: e.ID, ActorID: e.ActorID, ActorEmail: e.ActorEmail, Action: e.Action, TargetType: e.TargetType,
			TargetID: e.TargetID, TargetEmail: e.TargetEmail, Detail: detail, CreatedAt: e.CreatedAt,
		})
	}
	return out
}

// inviteJSON: one invite (never its token).
type inviteJSON struct {
	ID             uuid.UUID  `json:"id"`
	Email          string     `json:"email"`
	Role           string     `json:"role"`
	MaxUses        int        `json:"maxUses"`
	Uses           int        `json:"uses"`
	Note           string     `json:"note"`
	Label          *string    `json:"label"` // cohort / channel; null = none (P1-a)
	CreatedByEmail string     `json:"createdByEmail"`
	ExpiresAt      time.Time  `json:"expiresAt"`
	RevokedAt      *time.Time `json:"revokedAt"`
	CreatedAt      time.Time  `json:"createdAt"`
	Status         string     `json:"status"` // active | used | expired | revoked
}

func toInviteJSON(i *domain.Invite, now time.Time) inviteJSON {
	return inviteJSON{
		ID: i.ID, Email: i.Email, Role: i.Role, MaxUses: i.MaxUses, Uses: i.Uses, Note: i.Note, Label: optStr(i.Label),
		CreatedByEmail: i.CreatedByEmail, ExpiresAt: i.ExpiresAt, RevokedAt: i.RevokedAt,
		CreatedAt: i.CreatedAt, Status: i.Status(now),
	}
}

// inviteListJSON: GET /admin/invites.
type inviteListJSON struct {
	Invites []inviteJSON `json:"invites"`
}

func toInviteListJSON(is []domain.Invite, now time.Time) inviteListJSON {
	out := inviteListJSON{Invites: make([]inviteJSON, 0, len(is))}
	for i := range is {
		out.Invites = append(out.Invites, toInviteJSON(&is[i], now))
	}
	return out
}

// createdInviteJSON: POST /admin/invites. token and link are shown this once only.
type createdInviteJSON struct {
	Invite inviteJSON `json:"invite"`
	Token  string     `json:"token"`
	Link   string     `json:"link"`
}

// inviteCheckJSON: POST /auth/invite/check (public). The bound e-mail is masked.
type inviteCheckJSON struct {
	EmailBound bool      `json:"emailBound"`
	EmailHint  string    `json:"emailHint"`
	Role       string    `json:"role"`
	ExpiresAt  time.Time `json:"expiresAt"`
}

// ---------- games ----------

type gameCardJSON struct {
	ID                 uuid.UUID `json:"id"`
	Word               string    `json:"word"`
	Band               float32   `json:"band"`
	POS                string    `json:"pos"`
	IPA                string    `json:"ipa"`
	Meaning            string    `json:"meaning"`
	ExampleEN          string    `json:"exampleEn"`
	ExampleTranslation string    `json:"exampleTranslation"`
	Missed             bool      `json:"missed"`
}

func toGameCardJSON(c *domain.GameCard) gameCardJSON {
	return gameCardJSON{
		ID: c.ID, Word: c.Word, Band: c.Band, POS: c.POS, IPA: c.IPA, Meaning: c.Meaning,
		ExampleEN: c.ExampleEN, ExampleTranslation: c.ExampleTranslation, Missed: c.Missed,
	}
}

func toGameCardsJSON(cs []*domain.GameCard) []gameCardJSON {
	out := make([]gameCardJSON, 0, len(cs))
	for _, c := range cs {
		out = append(out, toGameCardJSON(c))
	}
	return out
}

// gameDeckJSON: GET /games/deck.
type gameDeckJSON struct {
	Deck        string         `json:"deck"`
	Cards       []gameCardJSON `json:"cards"`
	Distractors []gameCardJSON `json:"distractors"`
	Level       int            `json:"level"`
	LevelBand   float32        `json:"levelBand"`
}

func toGameDeckJSON(d *service.GameDeck) gameDeckJSON {
	return gameDeckJSON{
		Deck: d.Deck, Cards: toGameCardsJSON(d.Cards), Distractors: toGameCardsJSON(d.Distractors),
		Level: d.Level, LevelBand: d.LevelBand,
	}
}

// gameLevelJSON: GET /games/level (the deck + whether the level was saved + the level count).
type gameLevelJSON struct {
	gameDeckJSON
	Placed bool `json:"placed"`
	Levels int  `json:"levels"`
}

func toGameLevelJSON(d *service.GameDeck, placed bool) gameLevelJSON {
	return gameLevelJSON{gameDeckJSON: toGameDeckJSON(d), Placed: placed, Levels: service.GameLevels}
}

type gameBestJSON struct {
	Game       string    `json:"game"`
	Best       int       `json:"best"`
	Plays      int       `json:"plays"`
	LastPlayed time.Time `json:"lastPlayed"`
}

// gameSummaryJSON: GET /games.
type gameSummaryJSON struct {
	Bests     []gameBestJSON `json:"bests"`
	Level     int            `json:"level"`
	LevelBand float32        `json:"levelBand"`
	Levels    int            `json:"levels"`
	MyWords   int            `json:"myWords"`
}

func toGameSummaryJSON(sum *service.GameSummary) gameSummaryJSON {
	bests := make([]gameBestJSON, 0, len(sum.Bests))
	for _, b := range sum.Bests {
		bests = append(bests, gameBestJSON{Game: b.Game, Best: b.Best, Plays: b.Plays, LastPlayed: b.LastPlayed})
	}
	return gameSummaryJSON{Bests: bests, Level: sum.Level, LevelBand: sum.LevelBand, Levels: service.GameLevels, MyWords: sum.MyWords}
}

// gameSaveJSON: POST /games/results. LevelBand only for Level Climb plays (left out when
// the band could not be read).
type gameSaveJSON struct {
	Best      int      `json:"best"`
	NewBest   bool     `json:"newBest"`
	LevelBand *float32 `json:"levelBand,omitempty"`
}

// ---------- IELTS ----------

// ieltsNextJSON: GET /ielts/next.
type ieltsNextJSON struct {
	Set         questionSetJSON `json:"set"`
	Seen        bool            `json:"seen"`
	UnseenCount int             `json:"unseenCount"`
}

func toIeltsNextJSON(next *service.NextQuestionSet) ieltsNextJSON {
	return ieltsNextJSON{Set: toQuestionSetJSON(*next.Set), Seen: next.Seen, UnseenCount: next.Unseen}
}

type ieltsSetItemJSON struct {
	questionSetJSON
	AttemptCount  int        `json:"attemptCount"`
	LastAttemptAt *time.Time `json:"lastAttemptAt"`
	BestBand      *float32   `json:"bestBand"`
}

// ieltsListJSON: GET /ielts/sets.
type ieltsListJSON struct {
	Sets []ieltsSetItemJSON `json:"sets"`
}

func toIeltsListJSON(sets []domain.QuestionSetProgress) ieltsListJSON {
	out := make([]ieltsSetItemJSON, 0, len(sets))
	for _, s := range sets {
		out = append(out, ieltsSetItemJSON{toQuestionSetJSON(s.QuestionSet), s.AttemptCount, s.LastAttemptAt, s.BestBand})
	}
	return ieltsListJSON{Sets: out}
}

// ---------- listening lessons ----------

type lessonProgressJSON struct {
	PositionSec   float32    `json:"positionSec"`
	ListenedAt    *time.Time `json:"listenedAt"`
	DictationBest *float32   `json:"dictationBest"`
	LinesDone     int        `json:"linesDone"`
}

// toLessonProgressJSON: nil (null) when the learner has not opened the lesson.
func toLessonProgressJSON(p *domain.LessonProgress) *lessonProgressJSON {
	if p == nil {
		return nil
	}
	return &lessonProgressJSON{PositionSec: p.PositionSec, ListenedAt: p.ListenedAt, DictationBest: p.DictationBest, LinesDone: p.LinesDone}
}

// lessonJSON: a lesson in GET /lessons; GET /lessons/:id (and the create/import answers) add
// the detail fields (lessonDetailJSON).
type lessonJSON struct {
	ID          uuid.UUID           `json:"id"`
	Source      string              `json:"source"`
	Kind        string              `json:"kind"`
	Title       string              `json:"title"`
	Topic       string              `json:"topic"`
	Band        float32             `json:"band"`
	DurationSec float32             `json:"durationSec"`
	Status      string              `json:"status"`
	Error       string              `json:"error"`
	Credit      string              `json:"credit"`
	Lines       int                 `json:"lines"`
	CreatedAt   time.Time           `json:"createdAt"`
	Progress    *lessonProgressJSON `json:"progress"`
	Mine        bool                `json:"mine"`
	CanDelete   bool                `json:"canDelete"`
	// The detail fields; nil = left out (list rows).
	*lessonDetailJSON
}

type lessonDetailJSON struct {
	Segments  []domain.Segment `json:"segments"` // never null
	Speakers  []domain.Speaker `json:"speakers"`
	Phrases   []string         `json:"phrases"` // never null
	AudioURL  string           `json:"audioUrl"`
	VideoID   string           `json:"videoId"`
	SourceURL string           `json:"sourceUrl"`
	Timed     bool             `json:"timed"`
}

// lessonListJSON: GET /lessons.
type lessonListJSON struct {
	Lessons     []lessonJSON `json:"lessons"`
	CanGenerate bool         `json:"canGenerate"`
}

// ---------- notebook ----------

type notebookCardJSON struct {
	ID           uuid.UUID  `json:"id"`
	Word         string     `json:"word"`
	Kind         string     `json:"kind"`
	POS          string     `json:"pos"`
	IPA          string     `json:"ipa"`
	Meaning      string     `json:"meaning"`
	ExampleEN    string     `json:"exampleEn"`
	ExampleMine  bool       `json:"exampleMine"`
	ExampleScore *float32   `json:"exampleScore"`
	Context      string     `json:"context"`
	LessonID     *uuid.UUID `json:"lessonId"`
	LessonTitle  string     `json:"lessonTitle"`
	Band         float32    `json:"band"`
	Misses       int        `json:"misses"`
	LastScore    float32    `json:"lastScore"`
	IntervalDays int        `json:"intervalDays"`
	Reps         int        `json:"reps"`
	DueAt        time.Time  `json:"dueAt"`
	CreatedAt    time.Time  `json:"createdAt"`
}

func toNotebookCardJSON(n *domain.NotebookCard) notebookCardJSON {
	return notebookCardJSON{
		ID: n.ID, Word: n.Word, Kind: n.Kind, POS: n.POS, IPA: n.IPA, Meaning: n.Meaning,
		ExampleEN: n.ExampleEN, ExampleMine: n.ExampleMine, ExampleScore: n.ExampleScore,
		Context: n.Context, LessonID: n.LessonID, LessonTitle: n.LessonTitle, Band: n.Band,
		Misses: n.Misses, LastScore: n.LastScore, IntervalDays: n.IntervalDays, Reps: n.Reps,
		DueAt: n.DueAt, CreatedAt: n.CreatedAt,
	}
}

// sentenceJSON: a learner's example sentence (POST /notebook/:id/sentences answers one).
type sentenceJSON struct {
	ID        uuid.UUID              `json:"id"`
	CardID    uuid.UUID              `json:"cardId"`
	Text      string                 `json:"text"`
	Score     float32                `json:"score"`
	Verdict   domain.SentenceVerdict `json:"verdict"`
	Accepted  bool                   `json:"accepted"`
	PronScore *float32               `json:"pronScore"`
	CreatedAt time.Time              `json:"createdAt"`
}

func toSentenceJSON(s *domain.NotebookSentence) sentenceJSON {
	return sentenceJSON{
		ID: s.ID, CardID: s.ReviewWordID, Text: s.Text, Score: s.Score, Verdict: s.Verdict,
		Accepted: s.Accepted, PronScore: s.PronScore, CreatedAt: s.CreatedAt,
	}
}

// notebookJSON: GET /notebook.
type notebookJSON struct {
	Cards     []notebookCardJSON `json:"cards"`
	PassScore int                `json:"passScore"`
}

func toNotebookJSON(cards []*domain.NotebookCard) notebookJSON {
	out := make([]notebookCardJSON, 0, len(cards))
	for _, n := range cards {
		out = append(out, toNotebookCardJSON(n))
	}
	return notebookJSON{Cards: out, PassScore: service.SentencePassScore}
}

// notebookSaveJSON: POST /notebook.
type notebookSaveJSON struct {
	Card     notebookCardJSON `json:"card"`
	LookedUp bool             `json:"lookedUp"`
}

// sentencesJSON: GET /notebook/:id/sentences.
type sentencesJSON struct {
	Sentences []sentenceJSON `json:"sentences"`
}

func toSentencesJSON(ss []*domain.NotebookSentence) sentencesJSON {
	out := make([]sentenceJSON, 0, len(ss))
	for _, s := range ss {
		out = append(out, toSentenceJSON(s))
	}
	return sentencesJSON{Sentences: out}
}

// speakJSON: POST /notebook/sentences/:id/speak.
type speakJSON struct {
	Sentence sentenceJSON       `json:"sentence"`
	Score    float32            `json:"score"`
	Accuracy float32            `json:"accuracy"`
	Fluency  float32            `json:"fluency"`
	Words    []domain.WordScore `json:"words"`
	Heard    string             `json:"heard"`
}

func toSpeakJSON(res *service.SpeakResult) speakJSON {
	return speakJSON{
		Sentence: toSentenceJSON(res.Sentence), Score: res.Score, Accuracy: res.Accuracy,
		Fluency: res.Fluency, Words: res.Words, Heard: res.Heard,
	}
}

// ---------- practice ----------

// practiceSentenceJSON: GET /practice/sentence.
type practiceSentenceJSON struct {
	ID       uuid.UUID `json:"id"`
	Text     string    `json:"text"`
	Phonetic string    `json:"phonetic"`
	Gloss    string    `json:"gloss"`
}

func toPracticeSentenceJSON(s *domain.PracticeSentence) practiceSentenceJSON {
	return practiceSentenceJSON{ID: s.ID, Text: s.Text, Phonetic: s.Phonetic, Gloss: s.Gloss}
}

// ---------- progress ----------

type weekTotalsJSON struct {
	Attempts        int     `json:"attempts"`
	SpeakingSeconds int     `json:"speakingSeconds"`
	Accuracy        float32 `json:"accuracy"`
	Band            float32 `json:"band"`
	Banded          int     `json:"banded"`
}

func toWeekTotalsJSON(t domain.WeekTotals) weekTotalsJSON {
	return weekTotalsJSON{Attempts: t.Attempts, SpeakingSeconds: t.SpeakingSeconds, Accuracy: t.Accuracy, Band: t.Band, Banded: t.Banded}
}

// weekJSON: GET /progress/week.
type weekJSON struct {
	TZ        string         `json:"tz"`
	ThisStart string         `json:"thisStart"`
	LastStart string         `json:"lastStart"`
	This      weekTotalsJSON `json:"this"`
	Last      weekTotalsJSON `json:"last"`
}

func toWeekJSON(tz string, w *domain.WeekCompare) weekJSON {
	return weekJSON{
		TZ: tz, ThisStart: w.ThisStart.Format("2006-01-02"), LastStart: w.LastStart.Format("2006-01-02"),
		This: toWeekTotalsJSON(w.This), Last: toWeekTotalsJSON(w.Last),
	}
}

type weekStatsJSON struct {
	Start    string  `json:"start"`
	Attempts int     `json:"attempts"`
	Accuracy float32 `json:"accuracy"`
	Fluency  float32 `json:"fluency"`
	Band     float32 `json:"band"`
}

type periodStatsJSON struct {
	Attempts int     `json:"attempts"`
	Accuracy float32 `json:"accuracy"`
	Fluency  float32 `json:"fluency"`
	Band     float32 `json:"band"`
	Banded   int     `json:"banded"`
}

type phonemeStatsJSON struct {
	Phoneme string  `json:"phoneme"`
	Score   float32 `json:"score"`
	Samples int     `json:"samples"`
}

type criterionStatsJSON struct {
	Criterion string  `json:"criterion"`
	Band      float32 `json:"band"`
	Samples   int     `json:"samples"`
}

type taskStatsJSON struct {
	TaskType string  `json:"taskType"`
	Attempts int     `json:"attempts"`
	AvgBand  float32 `json:"avgBand"`
	BestBand float32 `json:"bestBand"`
}

type graderStatsJSON struct {
	Provider string `json:"provider"`
	Model    string `json:"model"`
	Attempts int    `json:"attempts"`
}

type wordStatsJSON struct {
	Word  string  `json:"word"`
	Score float32 `json:"score"`
	Times int     `json:"times"`
}

// progressJSON: GET /progress/summary.
type progressJSON struct {
	SpeakingSecondsToday int                  `json:"speakingSecondsToday"`
	WeakWords            []wordStatsJSON      `json:"weakWords"`
	TZ                   string               `json:"tz"`
	Streak               int                  `json:"streak"`
	ActiveDays           int                  `json:"activeDays"`
	Attempts             int                  `json:"attempts"`
	AttemptsToday        int                  `json:"attemptsToday"`
	Last30Days           periodStatsJSON      `json:"last30Days"`
	Weeks                []weekStatsJSON      `json:"weeks"`
	Days                 []weekStatsJSON      `json:"days"`
	FirstDay             string               `json:"firstDay"` // "" when no practice yet
	HardPhonemes         []phonemeStatsJSON   `json:"hardPhonemes"`
	Criteria             []criterionStatsJSON `json:"criteria"`
	ByTask               []taskStatsJSON      `json:"byTask"`
	Graders              []graderStatsJSON    `json:"graders"`
}

func toWeekStatsJSON(xs []domain.WeekStats) []weekStatsJSON {
	out := make([]weekStatsJSON, 0, len(xs))
	for _, w := range xs {
		out = append(out, weekStatsJSON{Start: w.Start.Format("2006-01-02"), Attempts: w.Attempts, Accuracy: w.Accuracy, Fluency: w.Fluency, Band: w.Band})
	}
	return out
}

func toProgressJSON(s *domain.ProgressSummary, tz string) progressJSON {
	firstDay := ""
	if !s.FirstDay.IsZero() {
		firstDay = s.FirstDay.Format("2006-01-02")
	}
	phonemes := make([]phonemeStatsJSON, 0, len(s.HardPhonemes))
	for _, p := range s.HardPhonemes {
		phonemes = append(phonemes, phonemeStatsJSON{Phoneme: p.Phoneme, Score: p.Score, Samples: p.Samples})
	}
	criteria := make([]criterionStatsJSON, 0, len(s.Criteria))
	for _, c := range s.Criteria {
		criteria = append(criteria, criterionStatsJSON{Criterion: c.Criterion, Band: c.Band, Samples: c.Samples})
	}
	tasks := make([]taskStatsJSON, 0, len(s.ByTask))
	for _, t := range s.ByTask {
		tasks = append(tasks, taskStatsJSON{TaskType: t.TaskType, Attempts: t.Attempts, AvgBand: t.AvgBand, BestBand: t.BestBand})
	}
	graders := make([]graderStatsJSON, 0, len(s.Graders))
	for _, g := range s.Graders {
		graders = append(graders, graderStatsJSON{Provider: g.Provider, Model: g.Model, Attempts: g.Attempts})
	}
	words := make([]wordStatsJSON, 0, len(s.WeakWords))
	for _, w := range s.WeakWords {
		words = append(words, wordStatsJSON{Word: w.Word, Score: w.Score, Times: w.Times})
	}
	l30 := s.Last30Days
	return progressJSON{
		SpeakingSecondsToday: s.SpeakingSecondsToday,
		WeakWords:            words,
		TZ:                   tz,
		Streak:               s.Streak,
		ActiveDays:           s.ActiveDays,
		Attempts:             s.Attempts,
		AttemptsToday:        s.AttemptsToday,
		Last30Days:           periodStatsJSON{Attempts: l30.Attempts, Accuracy: l30.Accuracy, Fluency: l30.Fluency, Band: l30.Band, Banded: l30.Banded},
		Weeks:                toWeekStatsJSON(s.Weeks),
		Days:                 toWeekStatsJSON(s.Days),
		FirstDay:             firstDay,
		HardPhonemes:         phonemes,
		Criteria:             criteria,
		ByTask:               tasks,
		Graders:              graders,
	}
}

// ---------- pronunciation ----------

type graderJSON struct {
	Provider string `json:"provider"`
	Model    string `json:"model"`
}

// attemptJSON: one attempt (POST /pronunciation/attempts, GET /pronunciation/attempts/:id, ...).
type attemptJSON struct {
	ID                uuid.UUID             `json:"id"`
	AudioURL          string                `json:"audioUrl"`
	ReferenceText     string                `json:"referenceText"`
	RecognizedText    *string               `json:"recognizedText"`
	TaskType          string                `json:"taskType"`
	TaskPrompt        *string               `json:"taskPrompt"`
	FeedbackLang      *string               `json:"feedbackLang"`
	OverallScore      float32               `json:"overallScore"`
	FluencyScore      float32               `json:"fluencyScore"`
	CompletenessScore *float32              `json:"completenessScore"`
	ProsodyScore      *float32              `json:"prosodyScore"`
	PronScore         *float32              `json:"pronScore"`
	WordScores        []domain.WordScore    `json:"wordScores"`
	PhonemeScores     []domain.PhonemeScore `json:"phonemeScores"`
	Rubric            json.RawMessage       `json:"rubric"`        // null when grading failed
	Grader            *graderJSON           `json:"grader"`        // null when no LLM scored the attempt (shadowing, LLM failure, still pending)
	GradingStatus     string                `json:"gradingStatus"` //
	TranscriptSource  *string               `json:"transcriptSource"`
	ImprovedAnswer    json.RawMessage       `json:"improvedAnswer"` // null until asked for
	Fluency           *domain.FluencyStats  `json:"fluency"`
	CreatedAt         time.Time             `json:"createdAt"`
}

// rawOrNull: nil (encoded as null) for an empty JSON value.
func rawOrNull(raw json.RawMessage) json.RawMessage {
	if len(raw) == 0 {
		return nil
	}
	return raw
}

func toAttemptJSON(a *domain.PronunciationAttempt) attemptJSON {
	var grader *graderJSON
	if a.GraderProvider != nil {
		grader = &graderJSON{Provider: *a.GraderProvider, Model: deref(a.GraderModel)}
	}
	return attemptJSON{
		ID: a.ID, AudioURL: a.AudioURL, ReferenceText: a.ReferenceText, RecognizedText: a.RecognizedText,
		TaskType: a.TaskType, TaskPrompt: a.TaskPrompt, FeedbackLang: a.FeedbackLang,
		OverallScore: a.OverallScore, FluencyScore: a.FluencyScore, CompletenessScore: a.CompletenessScore,
		ProsodyScore: a.ProsodyScore, PronScore: a.PronScore, WordScores: a.WordScores, PhonemeScores: a.PhonemeScores,
		Rubric: rawOrNull(a.Rubric), Grader: grader, GradingStatus: a.GradingStatus,
		TranscriptSource: a.TranscriptSource, ImprovedAnswer: rawOrNull(a.ImprovedAnswer),
		Fluency: a.Fluency, CreatedAt: a.CreatedAt,
	}
}

type historyItemJSON struct {
	ID             uuid.UUID `json:"id"`
	CreatedAt      time.Time `json:"createdAt"`
	TaskType       string    `json:"taskType"`
	TaskPrompt     *string   `json:"taskPrompt"`
	ReferenceText  string    `json:"referenceText"`
	RecognizedText *string   `json:"recognizedText"`
	Topic          *string   `json:"topic"`
	OverallScore   float32   `json:"overallScore"`
	FluencyScore   float32   `json:"fluencyScore"`
	ProsodyScore   *float32  `json:"prosodyScore"`
	Band           *float32  `json:"band"`
	CEFR           *string   `json:"cefr"`
	GradingStatus  string    `json:"gradingStatus"`
}

// historyJSON: GET /pronunciation/attempts. Next: the "before" of the next page; null on the
// last page.
type historyJSON struct {
	Attempts []historyItemJSON `json:"attempts"`
	Counts   map[string]int    `json:"counts"`
	Next     *string           `json:"next"`
}

func toHistoryJSON(hist *service.History) historyJSON {
	items := make([]historyItemJSON, 0, len(hist.Attempts))
	for _, a := range hist.Attempts {
		items = append(items, historyItemJSON{
			ID: a.ID, CreatedAt: a.CreatedAt, TaskType: a.TaskType, TaskPrompt: a.TaskPrompt,
			ReferenceText: a.ReferenceText, RecognizedText: a.RecognizedText, Topic: a.Topic,
			OverallScore: a.OverallScore, FluencyScore: a.FluencyScore, ProsodyScore: a.ProsodyScore,
			Band: a.RubricScore, CEFR: a.CEFRLevel, GradingStatus: a.GradingStatus,
		})
	}
	var next *string
	if hist.Next != nil {
		s := hist.Next.Format(time.RFC3339Nano)
		next = &s
	}
	return historyJSON{Attempts: items, Counts: hist.Counts, Next: next}
}

// scoreWordJSON: POST /pronunciation/word.
type scoreWordJSON struct {
	Word     string                `json:"word"`
	Score    float32               `json:"score"`
	Heard    string                `json:"heard"`
	Phonemes []domain.PhonemeScore `json:"phonemes"`
}

func toScoreWordJSON(word string, res *service.WordResult) scoreWordJSON {
	return scoreWordJSON{Word: word, Score: res.Score, Heard: res.Heard, Phonemes: res.Phonemes}
}

// ---------- review ----------

type vocabInfoJSON struct {
	POS                string  `json:"pos"`
	IPA                string  `json:"ipa"`
	Meaning            string  `json:"meaning"`
	ExampleEN          string  `json:"exampleEn"`
	ExampleTranslation string  `json:"exampleTranslation"`
	Band               float32 `json:"band"`
}

func toVocabInfoJSON(v domain.VocabInfo) vocabInfoJSON {
	return vocabInfoJSON{POS: v.POS, IPA: v.IPA, Meaning: v.Meaning, ExampleEN: v.ExampleEN, ExampleTranslation: v.ExampleTranslation, Band: v.Band}
}

// reviewWordJSON: a review card. Vocab is null for pronunciation cards.
type reviewWordJSON struct {
	ID           uuid.UUID      `json:"id"`
	Kind         string         `json:"kind"`
	Word         string         `json:"word"`
	LastScore    float32        `json:"lastScore"`
	Misses       int            `json:"misses"`
	IntervalDays int            `json:"intervalDays"`
	Reps         int            `json:"reps"`
	Lapses       int            `json:"lapses"`
	DueAt        time.Time      `json:"dueAt"`
	Vocab        *vocabInfoJSON `json:"vocab"`
}

func toReviewWordJSON(w *domain.ReviewWord) reviewWordJSON {
	out := reviewWordJSON{
		ID: w.ID, Kind: w.Kind, Word: w.Word, LastScore: w.LastScore, Misses: w.Misses,
		IntervalDays: w.IntervalDays, Reps: w.Reps, Lapses: w.Lapses, DueAt: w.DueAt,
	}
	if w.Vocab != nil {
		v := toVocabInfoJSON(*w.Vocab)
		out.Vocab = &v
	}
	return out
}

func toReviewWordsJSON(ws []*domain.ReviewWord) []reviewWordJSON {
	out := make([]reviewWordJSON, 0, len(ws))
	for _, w := range ws {
		out = append(out, toReviewWordJSON(w))
	}
	return out
}

type addedWordJSON struct {
	Word  string        `json:"word"`
	Band  float32       `json:"band"`
	Vocab vocabInfoJSON `json:"vocab"`
}

// addVocabJSON: POST /review/vocab.
type addVocabJSON struct {
	Added []addedWordJSON `json:"added"`
}

func toAddVocabJSON(words []*domain.VocabWord) addVocabJSON {
	out := make([]addedWordJSON, 0, len(words))
	for _, w := range words {
		out = append(out, addedWordJSON{Word: w.Word, Band: w.Band, Vocab: toVocabInfoJSON(w.Info)})
	}
	return addVocabJSON{Added: out}
}

// reviewQueueJSON: GET /review.
type reviewQueueJSON struct {
	Due      []reviewWordJSON `json:"due"`
	Upcoming []reviewWordJSON `json:"upcoming"`
	DueCount int              `json:"dueCount"`
	Total    int              `json:"total"`
}

func toReviewQueueJSON(q *service.ReviewQueue) reviewQueueJSON {
	return reviewQueueJSON{Due: toReviewWordsJSON(q.Due), Upcoming: toReviewWordsJSON(q.Upcoming), DueCount: q.DueCount, Total: q.Total}
}

// reviewCountJSON: GET /review/count (the same dueCount as GET /review).
type reviewCountJSON struct {
	DueCount int `json:"dueCount"`
}

// progressHeaderJSON: GET /progress/header (the same streak and last30Days band as GET
// /progress/summary).
type progressHeaderJSON struct {
	TZ       string  `json:"tz"`
	Streak   int     `json:"streak"`
	Band30   float32 `json:"band30"`
	Banded30 int     `json:"banded30"`
}

func toProgressHeaderJSON(h *service.ProgressHeader, tz string) progressHeaderJSON {
	return progressHeaderJSON{TZ: tz, Streak: h.Streak, Band30: h.Band, Banded30: h.Banded}
}

type phonemeScoreJSON struct {
	Phoneme string  `json:"phoneme"`
	Score   float32 `json:"score"`
}

// reviewAttemptJSON: POST /review/words/:id/attempt.
type reviewAttemptJSON struct {
	Word     reviewWordJSON     `json:"word"`
	Score    float32            `json:"score"`
	Quality  int                `json:"quality"`
	Passed   bool               `json:"passed"`
	Heard    string             `json:"heard"`
	Phonemes []phonemeScoreJSON `json:"phonemes"`
}

func toReviewAttemptJSON(res *service.ReviewResult) reviewAttemptJSON {
	phonemes := make([]phonemeScoreJSON, 0, len(res.Phonemes))
	for _, p := range res.Phonemes {
		phonemes = append(phonemes, phonemeScoreJSON{Phoneme: p.Phoneme, Score: p.Score})
	}
	return reviewAttemptJSON{
		Word: toReviewWordJSON(res.Word), Score: res.Score, Quality: res.Quality,
		Passed: res.Passed(), Heard: res.Heard, Phonemes: phonemes,
	}
}

// ---------- settings ----------

// dailyGoalJSON: PUT /settings/daily-goal.
type dailyGoalJSON struct {
	DailyGoal int `json:"dailyGoal"`
}

// sampleVoiceJSON: PUT /settings/sample-voice.
type sampleVoiceJSON struct {
	SampleVoice string `json:"sampleVoice"`
}

// goalsJSON: GET /goals, PUT /goals.
type goalsJSON struct {
	MeasuredBand float32  `json:"measuredBand"`
	SelfBand     *float32 `json:"selfBand"`
	TargetBand   *float32 `json:"targetBand"`
	Lang         string   `json:"lang"`
	CurrentBand  float32  `json:"currentBand"`
	BandFrom     float32  `json:"bandFrom"`
	BandTo       float32  `json:"bandTo"`
	Remaining    int      `json:"remaining"`
}

func toGoalsJSON(g *service.Goals) goalsJSON {
	return goalsJSON{
		MeasuredBand: g.MeasuredBand, SelfBand: g.SelfBand, TargetBand: g.TargetBand, Lang: g.Lang,
		CurrentBand: g.CurrentBand, BandFrom: g.BandFrom, BandTo: g.BandTo, Remaining: g.Remaining,
	}
}
