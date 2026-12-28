package service

import (
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"log"
	"math"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgtype"

	"englishapp/backend/internal/domain"
	"englishapp/backend/internal/rbac"
	"englishapp/backend/internal/repository"
	"englishapp/backend/internal/repository/sqlcgen"
	"englishapp/backend/internal/vocab"
	"englishapp/backend/pkg/config"
)

// CLS-002 A1: class assignments ("Bài tập"). A teacher gives an own class homework from the
// shared content (one IELTS Part 1 topic, one Part 2 cue card with its Part 3 questions, or
// 5-30 words of the app word list); the items are frozen at creation. Learners answer in the
// normal practice screens with the assignment id and item position; the answer must match the
// item, the learner must be a current member, the assignment open and a graded try left (2 per
// item, claimed atomically before any provider call).
//
// Privacy (consent v3, ClassConsentVersion): the teacher sees, per current member who agreed
// to v3, the status, times, tries and the AI band + 4 criteria bands per answer (word score
// for words). Never transcripts, audio or feedback text: the result rows hold bands only.
// Members still on an older consent show as "waiting for consent" with nothing else. Leaving
// or being removed deletes the learner's homework results of that class at once (with the
// attempt links and the usage linkage); only the try counts stay (the 2-tries cap).
var (
	ErrAssignmentNotFound     = errors.New("assignment not found")
	ErrAssignmentClosed       = errors.New("assignment closed")
	ErrAssignmentItemMismatch = errors.New("answer does not match the assignment item")
	ErrAssignmentNoTries      = errors.New("no graded tries left")
	ErrAssignmentTooMany      = errors.New("too many assignments")
	ErrAssignmentHasResults   = errors.New("assignment has results")
	ErrAssignmentInvalid      = errors.New("invalid assignment")
	ErrAssignmentNote         = errors.New("invalid assignment note")
	ErrAssignmentDue          = errors.New("invalid due date")
	ErrWordCount              = errors.New("a word list needs 5 to 30 words")
	// Assignment titles have their own errors (same character rules as class names).
	ErrAssignmentTitle       = errors.New("an assignment title needs 1 to 80 characters")
	ErrAssignmentTitleHidden = errors.New("hidden characters in the assignment title")
	ErrAssignmentTitleBlank  = errors.New("the assignment title has nothing visible")
	// Reopening: the class is archived / the due date is AssignmentAutoClose in the past.
	ErrAssignmentClassArchived = errors.New("the class of the assignment is archived")
	ErrAssignmentReopenDue     = errors.New("set a new due date to reopen the assignment")
)

// cleanAssignmentTitle is cleanClassName with the assignment title errors.
func cleanAssignmentTitle(title string) (string, error) {
	t, err := cleanClassName(title)
	switch {
	case errors.Is(err, ErrClassNameHidden):
		return "", ErrAssignmentTitleHidden
	case errors.Is(err, ErrClassNameBlank):
		return "", ErrAssignmentTitleBlank
	case err != nil:
		return "", ErrAssignmentTitle
	}
	return t, nil
}

// WordUnknownError: words of a list that are not in the app word list.
type WordUnknownError struct{ Words []string }

func (e *WordUnknownError) Error() string { return "unknown words: " + strings.Join(e.Words, ", ") }

// Assignment kinds and limits.
const (
	AssignmentPart1  = "ielts_part1"
	AssignmentPart23 = "ielts_part23"
	AssignmentWords  = "word_list"

	AssignmentMaxTries    = 2   // graded tries per item; the latest counts
	AssignmentMaxOpen     = 20  // open assignments per class
	AssignmentMaxPerDay   = 10  // new assignments per class per 24 h
	AssignmentMinWords    = 5   // word list size
	AssignmentMaxWords    = 30  //
	AssignmentMaxItems    = 40  // items (DB CHECK position 0..39)
	AssignmentMaxNote     = 500 // characters
	AssignmentDefaultDays = 7   // default due: in 7 days, 23:59 Vietnam time
	AssignmentMaxDueDays  = 180
	// AssignmentResultRetention: results of closed assignments are deleted this long after the
	// due date.
	AssignmentResultRetention = 180 * 24 * time.Hour
	// AssignmentAutoClose: an assignment still open this long after its due date is closed
	// (answers stop; the daily clean-up writes closed_at, so the retention applies).
	AssignmentAutoClose = 30 * 24 * time.Hour

	TaskWord  = "word" // a word item (POST /pronunciation/word)
	TaskPart1 = "part1"
	TaskPart2 = "part2"
	TaskPart3 = "part3"

	GradedByPool   = "class_pool"
	GradedByOwn    = "own_plan"
	GradedByLocked = "locked"
	// The learner holds a seat, the class pool is empty (or their daily pool cap is reached)
	// and their own plan is over too: the class pool is the cause (no Premium upsell).
	GradedByLockedPool  = "locked_pool"
	GradedByLockedDaily = "locked_daily"
	// The AI grading failed and its unit was given back (pronunciation score only).
	GradedByGradingFailed = "grading_failed"

	// Homework status of a member for the teacher (and the learner).
	HomeworkNotStarted = "not_started"
	HomeworkInProgress = "in_progress"
	HomeworkDone       = "done"
	HomeworkLate       = "late"
	HomeworkConsent    = "consent" // agreed to an older consent text: nothing else is shown
)

// Audit actions of assignments.
const (
	AuditAssignmentCreate = "assignment.create"
	AuditAssignmentUpdate = "assignment.update"
	AuditAssignmentClose  = "assignment.close"
	AuditAssignmentReopen = "assignment.reopen"
	AuditAssignmentDelete = "assignment.delete"
)

// autoClosed reports an assignment past AssignmentAutoClose after its due date (closed even
// before the daily clean-up writes closed_at).
func autoClosed(due, now time.Time) bool { return now.After(due.Add(AssignmentAutoClose)) }

// DefaultDueAt is 23:59 Vietnam time, AssignmentDefaultDays days after now.
func DefaultDueAt(now time.Time) time.Time {
	d := now.In(vietnam).AddDate(0, 0, AssignmentDefaultDays)
	return time.Date(d.Year(), d.Month(), d.Day(), 23, 59, 0, 0, vietnam)
}

// HomeworkService is the class assignments and class seats API (CLS-002 A1 + A2).
type HomeworkService struct {
	db      *repository.Billing
	ent     *EntitlementService // kill switch and clock (nil in tests without metering)
	cfg     *config.Config
	now     func() time.Time
	triesMK []byte // HMAC key of class_assignment_tries.user_key
}

// NewHomeworkService returns the service on db. ent may be nil (no kill switch).
func NewHomeworkService(db *repository.Billing, ent *EntitlementService, cfg *config.Config) *HomeworkService {
	s := &HomeworkService{db: db, ent: ent, cfg: cfg, now: time.Now}
	if ent != nil {
		s.now = ent.Now
	}
	// The try-cap rows are keyed by an HMAC of the learner (no user id, no time in the table):
	// the key is derived from the API secret like the unsubscribe key. Without a secret (some
	// tests) a random per-process key is used.
	secret := []byte(nil)
	if cfg != nil {
		secret = []byte(cfg.JWTAccessSecret)
	}
	if len(secret) == 0 {
		secret = make([]byte, 32)
		_, _ = rand.Read(secret)
	}
	m := hmac.New(sha256.New, secret)
	m.Write([]byte("speakup/homework-tries/v1"))
	s.triesMK = m.Sum(nil)
	return s
}

// TryKey is the class_assignment_tries.user_key of a learner on an assignment:
// HMAC-SHA256(server key, user id + assignment id). Kept try counts of a learner who left
// cannot be tied to them (or to each other across assignments) without the server key.
func (s *HomeworkService) TryKey(userID, assignmentID uuid.UUID) []byte {
	m := hmac.New(sha256.New, s.triesMK)
	m.Write(userID[:])
	m.Write(assignmentID[:])
	return m.Sum(nil)
}

// SetClock replaces the clock (tests).
func (s *HomeworkService) SetClock(now func() time.Time) { s.now = now }

// AssignmentLink is the page a learner opens for an assignment (the "Copy message for
// Zalo" link).
func (s *HomeworkService) AssignmentLink(id uuid.UUID) string {
	origin := ""
	if s.cfg != nil {
		origin = strings.TrimRight(s.cfg.FrontendOrigin, "/")
	}
	return origin + "/assignments/" + id.String()
}

// --- types ---

// AssignmentItem is one frozen question / cue card / word.
type AssignmentItem struct {
	Position int
	TaskType string // part1, part2, part3, word
	Prompt   string
	Points   []string // Part 2 cue card points
}

// Assignment is one assignment of a class.
type Assignment struct {
	ID            uuid.UUID
	ClassID       uuid.UUID
	Kind          string
	Title         string
	Note          string
	QuestionSetID *uuid.UUID
	DueAt         time.Time
	ClosedAt      *time.Time
	CreatedAt     time.Time
	ItemCount     int
}

// HomeworkResult is a learner's latest graded try of one item (bands and scores only).
type HomeworkResult struct {
	Position int
	Tries    int
	Band     *float64           // overall AI band estimate (IELTS)
	Criteria map[string]float64 // fc, lr, gra, p
	Score    *float64           // word accuracy 0-100
	GradedBy string
	LastAt   *time.Time
}

// Done reports a stored graded try.
func (r HomeworkResult) Done() bool { return r.LastAt != nil }

// MemberHomework is one member's homework of an assignment, as the teacher sees it.
type MemberHomework struct {
	UserID  uuid.UUID
	Email   string
	Status  string // HomeworkNotStarted ... HomeworkConsent
	Done    int
	Tries   int
	LastAt  *time.Time
	Results []HomeworkResult // empty for HomeworkConsent
}

// AssignmentSummary is an assignment with class-level counts (consented current members).
type AssignmentSummary struct {
	Assignment
	Members    int // current members
	Consented  int // of them on consent v3
	Done       int
	Late       int
	InProgress int
	AvgBand    *float64
}

// ItemAverage is the average of one item over the consented members who did it.
type ItemAverage struct {
	Position int
	Band     *float64
	Score    *float64
	Count    int
}

// AssignmentDetail is the teacher view of one assignment.
type AssignmentDetail struct {
	Assignment
	Items    []AssignmentItem
	Members  []MemberHomework
	Averages []ItemAverage
	// HasAnswers: some learner (any current member, consented or not) stored a graded try,
	// so Delete is refused (ErrAssignmentHasResults). A yes/no only: no name, no count.
	HasAnswers bool
}

// --- helpers ---

func assignmentFromRow(id, classID uuid.UUID, kind, title, note string, set pgtype.UUID, due, closed, created pgtype.Timestamptz, items int32) Assignment {
	return Assignment{
		ID: id, ClassID: classID, Kind: kind, Title: title, Note: note, QuestionSetID: repository.UUIDPtr(set),
		DueAt: due.Time, ClosedAt: repository.TimePtr(closed), CreatedAt: created.Time, ItemCount: int(items),
	}
}

func itemsFromRows(rows []sqlcgen.ClassAssignmentItem) []AssignmentItem {
	out := make([]AssignmentItem, 0, len(rows))
	for _, r := range rows {
		pts := r.Points
		if pts == nil {
			pts = []string{}
		}
		out = append(out, AssignmentItem{Position: int(r.Position), TaskType: r.TaskType, Prompt: r.Prompt, Points: pts})
	}
	return out
}

func resultFrom(position, tries int32, band float64, criteria []byte, score pgtype.Float4, gradedBy pgtype.Text, last pgtype.Timestamptz) HomeworkResult {
	r := HomeworkResult{Position: int(position), Tries: int(tries), GradedBy: gradedBy.String, LastAt: repository.TimePtr(last), Criteria: map[string]float64{}}
	if band > 0 {
		b := band
		r.Band = &b
	}
	if score.Valid {
		v := math.Round(float64(score.Float32))
		r.Score = &v
	}
	if len(criteria) > 0 {
		var m map[string]any
		if json.Unmarshal(criteria, &m) == nil {
			for _, k := range []string{"fc", "lr", "gra", "p"} { // only the four bands, whatever the JSON holds
				if v, ok := m[k].(float64); ok && v > 0 {
					r.Criteria[k] = v
				}
			}
		}
	}
	return r
}

// homeworkStatus is a member's status from their done items, the item count and the due time.
func homeworkStatus(done, items int, last *time.Time, due time.Time) string {
	switch {
	case done == 0:
		return HomeworkNotStarted
	case done < items:
		return HomeworkInProgress
	case last != nil && last.After(due):
		return HomeworkLate
	}
	return HomeworkDone
}

// cleanNote checks a teacher's note: valid UTF-8, at most AssignmentMaxNote characters, the
// class-name allow-list per character (no control / format / private-use characters) plus
// line breaks.
func cleanNote(note string) (string, error) {
	if !utf8.ValidString(note) {
		return "", ErrAssignmentNote
	}
	note = strings.TrimSpace(strings.ReplaceAll(note, "\r\n", "\n"))
	if utf8.RuneCountInString(note) > AssignmentMaxNote {
		return "", ErrAssignmentNote
	}
	lines := strings.Split(note, "\n")
	for i, line := range lines {
		line = strings.Join(strings.Fields(line), " ")
		lines[i] = line
		runes := []rune(line)
		for j := range runes {
			if !nameRuneOK(runes, j) || blankRune(runes[j]) {
				return "", ErrAssignmentNote
			}
		}
	}
	return strings.Join(lines, "\n"), nil
}

// WordCheck is the check of one typed word against the app word list.
type WordCheck struct {
	Input    string
	Word     string // the headword (lower case) when known
	Status   string // known, unknown, duplicate
	Position int
}

// CheckWords normalises a typed list (lower case, trimmed, forms mapped to their headword:
// "studies" → "study") and marks each word known / unknown / duplicate (a headword seen
// before). At most AssignmentMaxWords*2 entries are looked at.
func CheckWords(words []string) []WordCheck {
	out := []WordCheck{}
	seen := map[string]bool{}
	for _, raw := range words {
		w := strings.ToLower(strings.TrimSpace(raw))
		if w == "" {
			continue
		}
		if len(out) >= AssignmentMaxWords*2 {
			break
		}
		c := WordCheck{Input: strings.TrimSpace(raw), Status: "unknown"}
		if utf8.RuneCountInString(w) <= 40 {
			if head, ok := vocab.Lemma(w); ok && vocabHeadword(head) {
				c.Word = head
				c.Status = "known"
				if seen[head] {
					c.Status = "duplicate"
				}
				seen[head] = true
			}
		}
		out = append(out, c)
	}
	return out
}

var headwords map[string]vocab.Word

func vocabHeadword(w string) bool {
	if headwords == nil {
		m := map[string]vocab.Word{}
		for _, x := range vocab.Words() {
			m[x.Word] = x
		}
		headwords = m
	}
	_, ok := headwords[w]
	return ok
}

func init() { vocabHeadword("") } // build the map once at start (no lazy race)

// SplitWords splits a pasted list on new lines and commas.
func SplitWords(text string) []string {
	return strings.FieldsFunc(text, func(r rune) bool { return r == '\n' || r == ',' || r == ';' || r == '\r' })
}

// --- teacher ---

// teacherClass checks the class is the actor's (404 otherwise).
func (s *HomeworkService) teacherClass(ctx context.Context, db *repository.Billing, actor Actor, classID uuid.UUID) (sqlcgen.ClassGetForTeacherRow, error) {
	c, err := db.ClassGetForTeacher(ctx, sqlcgen.ClassGetForTeacherParams{ID: classID, TeacherID: actor.ID})
	if repository.IsNoRows(err) {
		return c, ErrClassNotFound
	}
	return c, err
}

// lockActor re-reads the actor in the transaction and checks p.
func lockHomeworkActor(ctx context.Context, tx *repository.Billing, actor Actor, p rbac.Permission) (Actor, error) {
	row, err := tx.LockActor(ctx, actor.ID)
	if errors.Is(err, repository.ErrNotFound) {
		return Actor{}, ErrClassForbidden
	}
	if err != nil {
		return Actor{}, err
	}
	if row.Disabled() || !rbac.Can(rbac.Role(row.Role), p) {
		return Actor{}, ErrClassForbidden
	}
	actor.Role = rbac.Role(row.Role)
	actor.Email = row.Email
	return actor, nil
}

func (s *HomeworkService) audit(ctx context.Context, tx *repository.Billing, actor Actor, action, targetType, targetID string, detail map[string]any) error {
	return tx.InsertAudit(ctx, domain.AuditRecord{ActorID: &actor.ID, Action: action, TargetType: targetType, TargetID: targetID, Detail: detail, IP: actor.IP})
}

// TeacherQuestionSet is one set of the shared bank for the create page.
type TeacherQuestionSet struct {
	ID        uuid.UUID
	Kind      string // part1 or cue_card
	Topic     string
	Prompt    string
	Points    []string
	Questions []string
	Source    string
	Used      bool // already given to the class
}

// QuestionSets lists the shared bank for part ("part1" or "part23"), filtered by q; Used
// marks sets already given to classID (an own class; nil = none).
func (s *HomeworkService) QuestionSets(ctx context.Context, actor Actor, part, q string, classID *uuid.UUID) ([]TeacherQuestionSet, error) {
	kind := ""
	switch part {
	case "part1":
		kind = domain.QuestionKindPart1
	case "part23":
		kind = domain.QuestionKindCueCard
	default:
		return nil, ErrAssignmentInvalid
	}
	used := map[uuid.UUID]bool{}
	if classID != nil {
		if _, err := s.teacherClass(ctx, s.db, actor, *classID); err != nil {
			return nil, err
		}
		ids, err := s.db.HwUsedSets(ctx, *classID)
		if err != nil {
			return nil, err
		}
		for _, id := range ids {
			used[id] = true
		}
	}
	rows, err := s.db.HwQuestionSets(ctx, sqlcgen.HwQuestionSetsParams{Kind: kind, Q: repository.LikePattern(q)})
	if err != nil {
		return nil, err
	}
	out := make([]TeacherQuestionSet, 0, len(rows))
	for _, r := range rows {
		set := TeacherQuestionSet{ID: r.ID, Kind: r.Kind, Topic: r.Topic, Prompt: r.Prompt, Source: r.Source, Used: used[r.ID], Points: []string{}, Questions: []string{}}
		_ = json.Unmarshal(r.Points, &set.Points)
		_ = json.Unmarshal(r.Questions, &set.Questions)
		out = append(out, set)
	}
	return out, nil
}

// AssignmentInput is a new assignment.
type AssignmentInput struct {
	Kind          string
	QuestionSetID *uuid.UUID
	Words         []string
	Title         string
	Note          string
	DueAt         *time.Time // nil = DefaultDueAt
}

// CueCardTask is the task prompt of a Part 2 answer (the same text the practice screen
// sends: frontend lib/ielts-api.ts cueCardText).
func CueCardTask(prompt string, points []string) string {
	if len(points) == 0 {
		return prompt
	}
	return prompt + " You should say: " + strings.Join(points, "; ") + "."
}

func (s *HomeworkService) checkDue(due *time.Time) (time.Time, error) {
	now := s.now()
	if due == nil {
		return DefaultDueAt(now), nil
	}
	if !due.After(now) || due.After(now.Add(AssignmentMaxDueDays*24*time.Hour)) {
		return time.Time{}, ErrAssignmentDue
	}
	return due.UTC(), nil
}

// Create freezes the items of a new assignment for an own, open class. Audited
// assignment.create.
func (s *HomeworkService) Create(ctx context.Context, actor Actor, classID uuid.UUID, in AssignmentInput) (*AssignmentDetail, error) {
	note, err := cleanNote(in.Note)
	if err != nil {
		return nil, err
	}
	due, err := s.checkDue(in.DueAt)
	if err != nil {
		return nil, err
	}
	var words []WordCheck
	switch in.Kind {
	case AssignmentPart1, AssignmentPart23:
		if in.QuestionSetID == nil || len(in.Words) > 0 {
			return nil, ErrAssignmentInvalid
		}
	case AssignmentWords:
		if in.QuestionSetID != nil {
			return nil, ErrAssignmentInvalid
		}
		var unknown []string
		for _, c := range CheckWords(in.Words) {
			switch c.Status {
			case "known":
				words = append(words, c)
			case "unknown":
				unknown = append(unknown, c.Input)
			}
		}
		if len(unknown) > 0 {
			return nil, &WordUnknownError{Words: unknown}
		}
		if len(words) < AssignmentMinWords || len(words) > AssignmentMaxWords {
			return nil, ErrWordCount
		}
	default:
		return nil, ErrAssignmentInvalid
	}
	var id uuid.UUID
	err = s.db.InTx(ctx, func(tx *repository.Billing) error {
		actor, err := lockHomeworkActor(ctx, tx, actor, rbac.ClassesManage)
		if err != nil {
			return err
		}
		cl, err := tx.ClassLockForTeacher(ctx, sqlcgen.ClassLockForTeacherParams{ID: classID, TeacherID: actor.ID})
		if repository.IsNoRows(err) {
			return ErrClassNotFound
		}
		if err != nil {
			return err
		}
		if cl.ArchivedAt.Valid {
			return ErrClassArchived
		}
		open, err := tx.HwCountOpen(ctx, classID)
		if err != nil {
			return err
		}
		today, err := tx.HwCountCreatedSince(ctx, sqlcgen.HwCountCreatedSinceParams{ClassID: classID, Since: repository.TS(s.now().Add(-24 * time.Hour))})
		if err != nil {
			return err
		}
		if open >= AssignmentMaxOpen || today >= AssignmentMaxPerDay {
			return ErrAssignmentTooMany
		}
		var items []sqlcgen.HwInsertItemParams
		title := in.Title
		var setParam pgtype.UUID
		if in.QuestionSetID != nil {
			set, err := tx.GetQuestionSet(ctx, *in.QuestionSetID)
			if repository.IsNoRows(err) {
				return ErrAssignmentInvalid
			}
			if err != nil {
				return err
			}
			var points, questions []string
			_ = json.Unmarshal(set.Points, &points)
			_ = json.Unmarshal(set.Questions, &questions)
			switch {
			case in.Kind == AssignmentPart1 && set.Kind == domain.QuestionKindPart1:
				for _, q := range questions {
					items = append(items, sqlcgen.HwInsertItemParams{TaskType: TaskPart1, Prompt: q, Points: []string{}})
				}
			case in.Kind == AssignmentPart23 && set.Kind == domain.QuestionKindCueCard:
				if points == nil {
					points = []string{}
				}
				items = append(items, sqlcgen.HwInsertItemParams{TaskType: TaskPart2, Prompt: set.Prompt, Points: points})
				for _, q := range questions {
					items = append(items, sqlcgen.HwInsertItemParams{TaskType: TaskPart3, Prompt: q, Points: []string{}})
				}
			default:
				return ErrAssignmentInvalid
			}
			if strings.TrimSpace(title) == "" {
				title = set.Topic
			}
			setParam = pgtype.UUID{Bytes: *in.QuestionSetID, Valid: true}
		} else {
			heads := make([]string, 0, len(words))
			for _, w := range words {
				heads = append(heads, w.Word)
			}
			ids, err := s.vocabIDs(ctx, tx, heads)
			if err != nil {
				return err
			}
			for _, w := range heads {
				items = append(items, sqlcgen.HwInsertItemParams{TaskType: TaskWord, Prompt: w, Points: []string{}, VocabWordID: pgtype.UUID{Bytes: ids[w], Valid: true}})
			}
			if strings.TrimSpace(title) == "" {
				title = strings.Join(heads[:min(3, len(heads))], ", ")
				if len(heads) > 3 {
					title += ", …"
				}
			}
		}
		if len(items) == 0 || len(items) > AssignmentMaxItems {
			return ErrAssignmentInvalid
		}
		title, err = cleanAssignmentTitle(title)
		if err != nil {
			return err
		}
		a, err := tx.HwInsert(ctx, sqlcgen.HwInsertParams{
			ClassID: classID, CreatedBy: actor.ID, Kind: in.Kind, Title: title, Note: note, QuestionSetID: setParam, DueAt: repository.TS(due),
		})
		if err != nil {
			return err
		}
		id = a.ID
		for i := range items {
			items[i].AssignmentID, items[i].Position = a.ID, int32(i)
			if err := tx.HwInsertItem(ctx, items[i]); err != nil {
				return err
			}
		}
		detail := map[string]any{"classId": classID.String(), "kind": in.Kind, "title": title, "items": len(items), "dueAt": due.UTC().Format(time.RFC3339)}
		if in.QuestionSetID != nil {
			detail["questionSetId"] = in.QuestionSetID.String()
		}
		return s.audit(ctx, tx, actor, AuditAssignmentCreate, "assignment", a.ID.String(), detail)
	})
	if err != nil {
		return nil, err
	}
	return s.Get(ctx, actor, classID, id)
}

// vocabIDs returns the vocab_words ids of headwords, writing rows the start-up seed has not
// written yet (from the embedded word list).
func (s *HomeworkService) vocabIDs(ctx context.Context, tx *repository.Billing, heads []string) (map[string]uuid.UUID, error) {
	rows, err := tx.HwVocabWordIDs(ctx, heads)
	if err != nil {
		return nil, err
	}
	out := map[string]uuid.UUID{}
	for _, r := range rows {
		out[r.Word] = r.ID
	}
	for _, w := range heads {
		if _, ok := out[w]; ok {
			continue
		}
		vw := headwords[w]
		id, err := tx.HwEnsureVocabWord(ctx, sqlcgen.HwEnsureVocabWordParams{Word: w, Source: vw.Source, Rank: int32(vw.Rank), Band: vw.Band})
		if err != nil {
			return nil, err
		}
		out[w] = id
	}
	return out, nil
}

// List is the assignments of an own class with counts over the members who agreed to v3.
func (s *HomeworkService) List(ctx context.Context, actor Actor, classID uuid.UUID) ([]AssignmentSummary, int, error) {
	if _, err := s.teacherClass(ctx, s.db, actor, classID); err != nil {
		return nil, 0, err
	}
	rows, err := s.db.HwListForTeacher(ctx, sqlcgen.HwListForTeacherParams{ClassID: classID, TeacherID: actor.ID})
	if err != nil {
		return nil, 0, err
	}
	members, err := s.db.HwClassMembers(ctx, sqlcgen.HwClassMembersParams{ID: classID, TeacherID: actor.ID})
	if err != nil {
		return nil, 0, err
	}
	consented := map[uuid.UUID]bool{}
	for _, m := range members {
		if m.ConsentVersion == ClassConsentVersion {
			consented[m.UserID] = true
		}
	}
	results, err := s.db.HwClassResults(ctx, sqlcgen.HwClassResultsParams{ClassID: classID, TeacherID: actor.ID})
	if err != nil {
		return nil, 0, err
	}
	type agg struct {
		done int
		last *time.Time
		band float64
		nb   int
	}
	per := map[uuid.UUID]map[uuid.UUID]*agg{} // assignment -> user -> agg
	for _, r := range results {
		if !consented[r.UserID] || !r.LastAt.Valid {
			continue
		}
		m := per[r.AssignmentID]
		if m == nil {
			m = map[uuid.UUID]*agg{}
			per[r.AssignmentID] = m
		}
		a := m[r.UserID]
		if a == nil {
			a = &agg{}
			m[r.UserID] = a
		}
		a.done++
		if t := r.LastAt.Time; a.last == nil || t.After(*a.last) {
			a.last = &t
		}
		if r.Band > 0 {
			a.band += r.Band
			a.nb++
		}
	}
	out := make([]AssignmentSummary, 0, len(rows))
	for _, r := range rows {
		sum := AssignmentSummary{
			Assignment: assignmentFromRow(r.ID, r.ClassID, r.Kind, r.Title, r.Note, r.QuestionSetID, r.DueAt, r.ClosedAt, r.CreatedAt, r.ItemCount),
			Members:    len(members), Consented: len(consented),
		}
		var bands float64
		var nb int
		for _, a := range per[r.ID] {
			switch homeworkStatus(a.done, int(r.ItemCount), a.last, r.DueAt.Time) {
			case HomeworkDone:
				sum.Done++
			case HomeworkLate:
				sum.Late++
			case HomeworkInProgress:
				sum.InProgress++
			}
			bands += a.band
			nb += a.nb
		}
		if nb > 0 {
			v := math.Round(bands/float64(nb)*2) / 2
			sum.AvgBand = &v
		}
		out = append(out, sum)
	}
	return out, len(members), nil
}

// Get is the teacher view of an own assignment: items, and per current member the status and
// results (members without consent v3: status "consent" only).
func (s *HomeworkService) Get(ctx context.Context, actor Actor, classID, id uuid.UUID) (*AssignmentDetail, error) {
	if _, err := s.teacherClass(ctx, s.db, actor, classID); err != nil {
		return nil, err
	}
	a, err := s.db.HwGetForTeacher(ctx, sqlcgen.HwGetForTeacherParams{ID: id, ClassID: classID, TeacherID: actor.ID})
	if repository.IsNoRows(err) {
		return nil, ErrAssignmentNotFound
	}
	if err != nil {
		return nil, err
	}
	itemRows, err := s.db.HwItems(ctx, id)
	if err != nil {
		return nil, err
	}
	members, err := s.db.HwClassMembers(ctx, sqlcgen.HwClassMembersParams{ID: classID, TeacherID: actor.ID})
	if err != nil {
		return nil, err
	}
	results, err := s.db.HwClassResults(ctx, sqlcgen.HwClassResultsParams{ClassID: classID, TeacherID: actor.ID})
	if err != nil {
		return nil, err
	}
	answered, err := s.db.HwCountResults(ctx, id)
	if err != nil {
		return nil, err
	}
	d := &AssignmentDetail{
		Assignment: assignmentFromRow(a.ID, a.ClassID, a.Kind, a.Title, a.Note, a.QuestionSetID, a.DueAt, a.ClosedAt, a.CreatedAt, int32(len(itemRows))),
		Items:      itemsFromRows(itemRows),
		HasAnswers: answered > 0,
	}
	byUser := map[uuid.UUID][]HomeworkResult{}
	for _, r := range results {
		if r.AssignmentID != id {
			continue
		}
		byUser[r.UserID] = append(byUser[r.UserID], resultFrom(r.Position, r.Tries, r.Band, r.Criteria, r.Score, r.GradedBy, r.LastAt))
	}
	type avg struct {
		band, score float64
		nb, ns, n   int
	}
	avgs := make([]avg, len(d.Items))
	for _, m := range members {
		mh := MemberHomework{UserID: m.UserID, Email: m.Email, Results: []HomeworkResult{}}
		if m.ConsentVersion != ClassConsentVersion {
			mh.Status = HomeworkConsent
			d.Members = append(d.Members, mh)
			continue
		}
		for _, r := range byUser[m.UserID] {
			mh.Tries += r.Tries
			if !r.Done() {
				continue
			}
			mh.Results = append(mh.Results, r)
			mh.Done++
			if mh.LastAt == nil || r.LastAt.After(*mh.LastAt) {
				mh.LastAt = r.LastAt
			}
			if r.Position < len(avgs) {
				ag := &avgs[r.Position]
				ag.n++
				if r.Band != nil {
					ag.band += *r.Band
					ag.nb++
				}
				if r.Score != nil {
					ag.score += *r.Score
					ag.ns++
				}
			}
		}
		mh.Status = homeworkStatus(mh.Done, len(d.Items), mh.LastAt, d.DueAt)
		d.Members = append(d.Members, mh)
	}
	for i, ag := range avgs {
		ia := ItemAverage{Position: i, Count: ag.n}
		if ag.nb > 0 {
			v := math.Round(ag.band/float64(ag.nb)*2) / 2
			ia.Band = &v
		}
		if ag.ns > 0 {
			v := math.Round(ag.score / float64(ag.ns))
			ia.Score = &v
		}
		d.Averages = append(d.Averages, ia)
	}
	if d.Members == nil {
		d.Members = []MemberHomework{}
	}
	return d, nil
}

// AssignmentUpdate changes an assignment (nil = unchanged).
type AssignmentUpdate struct {
	Title  *string
	Note   *string
	DueAt  *time.Time
	Closed *bool
}

// Update changes the title, note or due date, or closes / reopens an own assignment.
// Audited assignment.update / .close / .reopen.
func (s *HomeworkService) Update(ctx context.Context, actor Actor, classID, id uuid.UUID, in AssignmentUpdate) (*AssignmentDetail, error) {
	err := s.db.InTx(ctx, func(tx *repository.Billing) error {
		actor, err := lockHomeworkActor(ctx, tx, actor, rbac.ClassesManage)
		if err != nil {
			return err
		}
		cur, err := tx.HwLockForTeacher(ctx, sqlcgen.HwLockForTeacherParams{ID: id, ClassID: classID, TeacherID: actor.ID})
		if repository.IsNoRows(err) {
			return ErrAssignmentNotFound
		}
		if err != nil {
			return err
		}
		title, note, due, closed := cur.Title, cur.Note, cur.DueAt.Time, repository.TimePtr(cur.ClosedAt)
		// An assignment past AssignmentAutoClose that the daily clean-up has not closed yet is
		// closed already (the teacher and the learners see it closed): store closed_at now, so
		// a due-date change alone never reopens it and any reopen takes the reopen branch.
		sweepClose := false
		if closed == nil && autoClosed(due, s.now()) {
			now := s.now()
			closed, sweepClose = &now, true
		}
		changed := map[string]any{}
		if in.Title != nil {
			t, err := cleanAssignmentTitle(*in.Title)
			if err != nil {
				return err
			}
			if t != title {
				changed["title"], title = t, t
			}
		}
		if in.Note != nil {
			n, err := cleanNote(*in.Note)
			if err != nil {
				return err
			}
			if n != note {
				changed["note"], note = true, n
			}
		}
		if in.DueAt != nil && !in.DueAt.Equal(due) {
			d, err := s.checkDue(in.DueAt)
			if err != nil {
				return err
			}
			changed["dueAt"], due = d.Format(time.RFC3339), d
		}
		action := ""
		if in.Closed != nil && *in.Closed != (closed != nil) {
			if *in.Closed {
				now := s.now()
				closed, action = &now, AuditAssignmentClose
			} else {
				// Reopening needs an open class and a due date that does not close it again
				// at once (AssignmentAutoClose; change the due date in the same request).
				cl, err := tx.ClassLockForTeacher(ctx, sqlcgen.ClassLockForTeacherParams{ID: classID, TeacherID: actor.ID})
				if repository.IsNoRows(err) {
					return ErrClassNotFound
				}
				if err != nil {
					return err
				}
				if cl.ArchivedAt.Valid {
					return ErrAssignmentClassArchived
				}
				if autoClosed(due, s.now()) {
					return ErrAssignmentReopenDue
				}
				open, err := tx.HwCountOpen(ctx, classID)
				if err != nil {
					return err
				}
				if sweepClose {
					open-- // this one still has closed_at NULL in the table
				}
				if open >= AssignmentMaxOpen {
					return ErrAssignmentTooMany
				}
				closed, action = nil, AuditAssignmentReopen
			}
		}
		if len(changed) == 0 && action == "" && !sweepClose {
			return nil
		}
		var cl pgtype.Timestamptz
		if closed != nil {
			cl = repository.TS(*closed)
		}
		if err := tx.HwUpdate(ctx, sqlcgen.HwUpdateParams{ID: id, ClassID: classID, Title: title, Note: note, DueAt: repository.TS(due), ClosedAt: cl}); err != nil {
			return err
		}
		if len(changed) > 0 {
			if err := s.audit(ctx, tx, actor, AuditAssignmentUpdate, "assignment", id.String(), changed); err != nil {
				return err
			}
		}
		if action != "" {
			return s.audit(ctx, tx, actor, action, "assignment", id.String(), map[string]any{"classId": classID.String()})
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	return s.Get(ctx, actor, classID, id)
}

// Delete removes an own assignment without any stored answer (else 409: close it instead).
// Audited assignment.delete.
func (s *HomeworkService) Delete(ctx context.Context, actor Actor, classID, id uuid.UUID) error {
	return s.db.InTx(ctx, func(tx *repository.Billing) error {
		actor, err := lockHomeworkActor(ctx, tx, actor, rbac.ClassesManage)
		if err != nil {
			return err
		}
		cur, err := tx.HwLockForTeacher(ctx, sqlcgen.HwLockForTeacherParams{ID: id, ClassID: classID, TeacherID: actor.ID})
		if repository.IsNoRows(err) {
			return ErrAssignmentNotFound
		}
		if err != nil {
			return err
		}
		n, err := tx.HwCountResults(ctx, id)
		if err != nil {
			return err
		}
		if n > 0 {
			return ErrAssignmentHasResults
		}
		if _, err := tx.HwDelete(ctx, sqlcgen.HwDeleteParams{ID: id, ClassID: classID}); err != nil {
			return err
		}
		if _, err := tx.HwUnlinkAssignmentUsage(ctx, pgtype.UUID{Bytes: id, Valid: true}); err != nil {
			return err
		}
		return s.audit(ctx, tx, actor, AuditAssignmentDelete, "assignment", id.String(), map[string]any{"classId": classID.String(), "title": cur.Title, "kind": cur.Kind})
	})
}

// --- learner ---

// LearnerAssignment is one assignment in the learner's list.
type LearnerAssignment struct {
	ID             uuid.UUID
	ClassID        uuid.UUID
	ClassName      string
	Kind           string
	Title          string
	DueAt          time.Time
	Closed         bool // closed by the teacher or the class archived
	ItemCount      int
	DoneCount      int
	LastAt         *time.Time
	Status         string
	ConsentCurrent bool
}

// Open reports an assignment the learner can still answer and has not finished.
func (a LearnerAssignment) Open() bool { return !a.Closed && a.DoneCount < a.ItemCount }

// MyAssignments lists the assignments of every class the learner is a current member of.
func (s *HomeworkService) MyAssignments(ctx context.Context, userID uuid.UUID) ([]LearnerAssignment, error) {
	rows, err := s.db.HwListForLearner(ctx, userID)
	if err != nil {
		return nil, err
	}
	now := s.now()
	out := make([]LearnerAssignment, 0, len(rows))
	for _, r := range rows {
		la := LearnerAssignment{
			ID: r.ID, ClassID: r.ClassID, ClassName: r.ClassName, Kind: r.Kind, Title: r.Title, DueAt: r.DueAt.Time,
			Closed: r.ClosedAt.Valid || r.ClassArchivedAt.Valid || autoClosed(r.DueAt.Time, now), ItemCount: int(r.ItemCount), DoneCount: int(r.DoneCount),
			LastAt: repository.TimePtr(r.LastAt), ConsentCurrent: r.ConsentVersion == ClassConsentVersion,
		}
		la.Status = homeworkStatus(la.DoneCount, la.ItemCount, la.LastAt, la.DueAt)
		out = append(out, la)
	}
	return out, nil
}

// LearnerItem is one item with the learner's own result.
type LearnerItem struct {
	AssignmentItem
	Result *HomeworkResult // nil: no try yet
	Tries  int             // graded tries claimed for the cap (class_assignment_tries; survives a re-join)
}

// LearnerAssignmentDetail is the learner view of one assignment.
type LearnerAssignmentDetail struct {
	LearnerAssignment
	Note          string
	TeacherEmail  string
	QuestionSetID *uuid.UUID
	SetTopic      string // the question set's topic (IELTS; the practice screen header)
	Items         []LearnerItem
}

// MyAssignment is one assignment of a class the learner is a current member of (else
// ErrAssignmentNotFound: left, removed, deleted or another class).
func (s *HomeworkService) MyAssignment(ctx context.Context, userID, id uuid.UUID) (*LearnerAssignmentDetail, error) {
	a, err := s.db.HwGetForLearner(ctx, sqlcgen.HwGetForLearnerParams{UserID: userID, ID: id})
	if repository.IsNoRows(err) {
		return nil, ErrAssignmentNotFound
	}
	if err != nil {
		return nil, err
	}
	itemRows, err := s.db.HwItems(ctx, id)
	if err != nil {
		return nil, err
	}
	res, err := s.db.HwMyResults(ctx, sqlcgen.HwMyResultsParams{AssignmentID: id, UserID: userID})
	if err != nil {
		return nil, err
	}
	mine := map[int]HomeworkResult{}
	for _, r := range res {
		mine[int(r.Position)] = resultFrom(r.Position, r.Tries, r.Band, r.Criteria, r.Score, r.GradedBy, r.LastAt)
	}
	tryRows, err := s.db.HwMyTries(ctx, sqlcgen.HwMyTriesParams{AssignmentID: id, UserKey: s.TryKey(userID, id)})
	if err != nil {
		return nil, err
	}
	tries := map[int]int{}
	for _, t := range tryRows {
		tries[int(t.Position)] = int(t.Tries)
	}
	d := &LearnerAssignmentDetail{
		LearnerAssignment: LearnerAssignment{
			ID: a.ID, ClassID: a.ClassID, ClassName: a.ClassName, Kind: a.Kind, Title: a.Title, DueAt: a.DueAt.Time,
			Closed: a.ClosedAt.Valid || a.ClassArchivedAt.Valid || autoClosed(a.DueAt.Time, s.now()), ItemCount: len(itemRows), ConsentCurrent: a.ConsentVersion == ClassConsentVersion,
		},
		Note: a.Note, TeacherEmail: a.TeacherEmail, QuestionSetID: repository.UUIDPtr(a.QuestionSetID), SetTopic: a.SetTopic,
	}
	for _, it := range itemsFromRows(itemRows) {
		li := LearnerItem{AssignmentItem: it, Tries: tries[it.Position]}
		if r, ok := mine[it.Position]; ok {
			rr := r
			li.Result = &rr
			if r.Done() {
				d.DoneCount++
				if d.LastAt == nil || r.LastAt.After(*d.LastAt) {
					d.LastAt = r.LastAt
				}
			}
		}
		d.Items = append(d.Items, li)
	}
	d.Status = homeworkStatus(d.DoneCount, d.ItemCount, d.LastAt, d.DueAt)
	return d, nil
}

// Reconsent stores the current consent version (v3) for a current member who agreed to the
// new text from the assignment page (version must be ClassConsentVersion, else
// ErrClassConsentStale). Audited class.member.reconsent; nothing changes when it is already
// stored.
func (s *HomeworkService) Reconsent(ctx context.Context, userID, classID uuid.UUID, version, ip string) error {
	if version != ClassConsentVersion {
		return ErrClassConsentStale
	}
	return s.db.InTx(ctx, func(tx *repository.Billing) error {
		if _, err := tx.HwMembership(ctx, sqlcgen.HwMembershipParams{ClassID: classID, UserID: userID}); err != nil {
			if repository.IsNoRows(err) {
				return ErrClassNotFound
			}
			return err
		}
		n, err := tx.HwReconsent(ctx, sqlcgen.HwReconsentParams{ClassID: classID, UserID: userID, ConsentVersion: version})
		if err != nil || n == 0 {
			return err
		}
		uid := userID
		return tx.InsertAudit(ctx, domain.AuditRecord{
			ActorID: &uid, Action: AuditClassMemberReconsent, TargetType: "class", TargetID: classID.String(),
			Detail: map[string]any{"userId": userID.String(), "consentVersion": version}, IP: ip,
		})
	})
}

// --- homework answers (meter + pronunciation handler) ---

// HomeworkTicket is a checked homework answer: the item it answers and a claimed graded try.
type HomeworkTicket struct {
	UserID        uuid.UUID
	AssignmentID  uuid.UUID
	ClassID       uuid.UUID
	Position      int
	Kind          string
	TaskType      string
	Prompt        string
	Points        []string
	QuestionSetID *uuid.UUID
	VocabWordID   *uuid.UUID
	Try           int // this try's number (1 or 2)
}

// TaskPrompt is the prompt sent to the grader for this item (cue card + points for Part 2).
func (t *HomeworkTicket) TaskPrompt() string {
	if t.TaskType == TaskPart2 {
		return CueCardTask(t.Prompt, t.Points)
	}
	return t.Prompt
}

// Claim checks a homework answer (current member, assignment open, the item exists and is of
// taskType) and claims one graded try (at most AssignmentMaxTries per item, atomic). Errors:
// ErrAssignmentNotFound (not a current member, unknown id), ErrAssignmentClosed,
// ErrAssignmentItemMismatch, ErrAssignmentNoTries.
func (s *HomeworkService) Claim(ctx context.Context, userID, assignmentID uuid.UUID, position int, taskType string) (*HomeworkTicket, error) {
	if position < 0 || position >= AssignmentMaxItems {
		return nil, ErrAssignmentItemMismatch
	}
	row, err := s.db.HwTicket(ctx, sqlcgen.HwTicketParams{UserID: userID, Position: int32(position), ID: assignmentID})
	if repository.IsNoRows(err) {
		return nil, ErrAssignmentNotFound
	}
	if err != nil {
		return nil, err
	}
	if row.ClosedAt.Valid || row.ClassArchivedAt.Valid || autoClosed(row.DueAt.Time, s.now()) {
		return nil, ErrAssignmentClosed
	}
	if !row.TaskType.Valid || row.TaskType.String != taskType {
		return nil, ErrAssignmentItemMismatch
	}
	var tries int32
	err = s.db.InTx(ctx, func(tx *repository.Billing) error {
		// The cap counts every try on the item (also before a leave); the result row (the
		// teacher's view) counts only the tries since the learner (re)joined.
		n, err := tx.HwClaimTry(ctx, sqlcgen.HwClaimTryParams{AssignmentID: assignmentID, Position: int32(position), UserKey: s.TryKey(userID, assignmentID), MaxTries: AssignmentMaxTries})
		if repository.IsNoRows(err) {
			return ErrAssignmentNoTries
		}
		if err != nil {
			return err
		}
		tries = n
		return tx.HwBumpResultTries(ctx, sqlcgen.HwBumpResultTriesParams{AssignmentID: assignmentID, Position: int32(position), UserID: userID})
	})
	if err != nil {
		return nil, err
	}
	pts := row.Points
	if pts == nil {
		pts = []string{}
	}
	return &HomeworkTicket{
		UserID: userID, AssignmentID: assignmentID, ClassID: row.ClassID, Position: position, Kind: row.Kind,
		TaskType: row.TaskType.String, Prompt: row.Prompt.String, Points: pts, QuestionSetID: repository.UUIDPtr(row.QuestionSetID),
		VocabWordID: repository.UUIDPtr(row.VocabWordID), Try: int(tries),
	}, nil
}

// ReleaseTry gives back the try of an answer that was refused before any provider call or
// refunded (nothing was billed): both counters go down; a cap row back at 0 and an empty
// result row are deleted (one transaction).
func (s *HomeworkService) ReleaseTry(ctx context.Context, t *HomeworkTicket) {
	if t == nil {
		return
	}
	ctx = context.WithoutCancel(ctx)
	k := sqlcgen.HwReleaseTryParams{AssignmentID: t.AssignmentID, Position: int32(t.Position), UserKey: s.TryKey(t.UserID, t.AssignmentID)}
	p := sqlcgen.HwReleaseResultTryParams{AssignmentID: t.AssignmentID, Position: int32(t.Position), UserID: t.UserID}
	err := s.db.InTx(ctx, func(tx *repository.Billing) error {
		if err := tx.HwReleaseTry(ctx, k); err != nil {
			return err
		}
		if err := tx.HwDropEmptyTry(ctx, sqlcgen.HwDropEmptyTryParams(k)); err != nil {
			return err
		}
		if err := tx.HwReleaseResultTry(ctx, p); err != nil {
			return err
		}
		return tx.HwDropEmptyResult(ctx, sqlcgen.HwDropEmptyResultParams(p))
	})
	if err != nil {
		log.Printf("homework: release try: %v", err)
	}
}

// RecordAttempt stores a graded IELTS homework answer: links the attempt to its item and makes
// it the item's latest result; the bands are copied from the attempt now and again when the
// background grading finishes (AttemptGraded).
func (s *HomeworkService) RecordAttempt(ctx context.Context, t *HomeworkTicket, attempt *domain.PronunciationAttempt, gradedBy string) error {
	ctx = context.WithoutCancel(ctx)
	return s.db.InTx(ctx, func(tx *repository.Billing) error {
		// Lock the attempt first: the background grading's update waits for this commit (or
		// this waits for it), so the bands are always copied by one of the two.
		if err := tx.LockAttempt(ctx, attempt.ID); err != nil {
			return err
		}
		if err := tx.HwLinkAttempt(ctx, sqlcgen.HwLinkAttemptParams{
			AttemptID: attempt.ID, AssignmentID: t.AssignmentID, Position: int32(t.Position), UserID: t.UserID, GradedBy: gradedBy,
		}); err != nil {
			return err
		}
		n, err := tx.HwRecordResult(ctx, sqlcgen.HwRecordResultParams{
			AssignmentID: t.AssignmentID, Position: int32(t.Position), UserID: t.UserID, GradedBy: repository.Text(gradedBy),
			AttemptID: pgtype.UUID{Bytes: attempt.ID, Valid: true},
		})
		if err != nil {
			return err
		}
		if n == 0 {
			return ErrAssignmentNotFound // the learner left in the meantime: the row is gone
		}
		if _, err := tx.HwRefreshFromAttempt(ctx, attempt.ID); err != nil {
			return err
		}
		return tx.HwRefreshLinkFromAttempt(ctx, attempt.ID)
	})
}

// RecordWord stores a homework word score and adds the word to the learner's My words
// (Review and the games' "My words" deck).
func (s *HomeworkService) RecordWord(ctx context.Context, t *HomeworkTicket, score float32, gradedBy string) error {
	ctx = context.WithoutCancel(ctx)
	sc := float32(math.Max(0, math.Min(100, float64(score))))
	return s.db.InTx(ctx, func(tx *repository.Billing) error {
		n, err := tx.HwRecordResult(ctx, sqlcgen.HwRecordResultParams{
			AssignmentID: t.AssignmentID, Position: int32(t.Position), UserID: t.UserID, GradedBy: repository.Text(gradedBy),
			Score: pgtype.Float4{Float32: sc, Valid: true},
		})
		if err != nil {
			return err
		}
		if n == 0 {
			return ErrAssignmentNotFound
		}
		if t.VocabWordID == nil {
			return nil
		}
		return tx.AddVocabReviewWord(ctx, sqlcgen.AddVocabReviewWordParams{UserID: t.UserID, Word: t.Prompt, VocabWordID: pgtype.UUID{Bytes: *t.VocabWordID, Valid: true}})
	})
}

// AttemptGraded copies the bands of an attempt whose background grading finished into the
// homework result that points at it (no-op for other attempts).
func (s *HomeworkService) AttemptGraded(ctx context.Context, attemptID uuid.UUID) {
	ctx = context.WithoutCancel(ctx)
	if _, err := s.db.HwRefreshFromAttempt(ctx, attemptID); err != nil {
		log.Printf("homework: refresh result of %s: %v", attemptID, err)
	}
	if err := s.db.HwRefreshLinkFromAttempt(ctx, attemptID); err != nil {
		log.Printf("homework: refresh link of %s: %v", attemptID, err)
	}
}

// Cleanup (daily): closes assignments AssignmentAutoClose past their due date; deletes the
// results, attempt links, try counts and usage linkage of closed assignments past the
// retention (one transaction); sweeps results and links of users who are no longer current
// members (a leave served by an old pod during a rolling deploy) and usage events naming an
// assignment that no longer exists; drops old pool counters.
func (s *HomeworkService) Cleanup(ctx context.Context) {
	now := s.now()
	if n, err := s.db.HwAutoClose(ctx, sqlcgen.HwAutoCloseParams{Now: repository.TS(now), Before: repository.TS(now.Add(-AssignmentAutoClose))}); err != nil {
		log.Printf("homework: auto-close: %v", err)
	} else if n > 0 {
		log.Printf("homework: closed %d assignments past their due date", n)
	}
	before := repository.TS(now.Add(-AssignmentResultRetention))
	var deleted int64
	err := s.db.InTx(ctx, func(tx *repository.Billing) error {
		n, err := tx.HwDeleteOldClosedResults(ctx, before)
		if err != nil {
			return err
		}
		deleted = n
		if _, err := tx.HwDeleteOldClosedLinks(ctx, before); err != nil {
			return err
		}
		if _, err := tx.HwDeleteOldClosedTries(ctx, before); err != nil {
			return err
		}
		_, err = tx.HwUnlinkOldClosedUsage(ctx, before)
		return err
	})
	if err != nil {
		log.Printf("homework: clean-up results: %v", err)
	} else if deleted > 0 {
		log.Printf("homework: deleted %d old results", deleted)
	}
	var orphans int64
	err = s.db.InTx(ctx, func(tx *repository.Billing) error {
		n, err := tx.HwDeleteOrphanResults(ctx)
		if err != nil {
			return err
		}
		orphans = n
		if _, err := tx.HwDeleteOrphanLinks(ctx); err != nil {
			return err
		}
		if _, err := tx.HwUnlinkOrphanUsage(ctx); err != nil {
			return err
		}
		_, err = tx.HwUnlinkGoneUsage(ctx)
		return err
	})
	if err != nil {
		log.Printf("homework: orphan sweep: %v", err)
	} else if orphans > 0 {
		log.Printf("homework: deleted %d results of former members", orphans)
	}
	if _, err := s.db.PoolDeleteOld(ctx, repository.Date(now.AddDate(0, -13, 0))); err != nil {
		log.Printf("homework: clean-up pool counters: %v", err)
	}
	if _, err := s.db.PoolDailyDeleteOld(ctx, repository.Date(now.AddDate(0, 0, -CounterRetentionDays))); err != nil {
		log.Printf("homework: clean-up pool days: %v", err)
	}
}

// AdminAssignmentCounts: assignments per class id (admin class list).
func (s *HomeworkService) AdminAssignmentCounts(ctx context.Context, ids []uuid.UUID) (map[uuid.UUID]int, error) {
	out := map[uuid.UUID]int{}
	if len(ids) == 0 {
		return out, nil
	}
	rows, err := s.db.HwAdminCounts(ctx, ids)
	if err != nil {
		return nil, err
	}
	for _, r := range rows {
		out[r.ClassID] = int(r.Assignments)
	}
	return out, nil
}
