package service

import (
	"context"
	"crypto/rand"
	"errors"
	"fmt"
	"regexp"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/google/uuid"

	"englishapp/backend/internal/domain"
	"englishapp/backend/internal/rbac"
	"englishapp/backend/internal/repository"
	"englishapp/backend/pkg/config"
)

// Teachers and classes (SUB-001 P4).
//
// Row-level rule: every teacher read and write passes the signed-in teacher's id to SQL,
// which filters by teacher_id; a class of another teacher is "not found" (404, the same as a
// class that does not exist, so ids cannot be probed). The route middleware checked the
// permission (classes.manage / class.progress.read, role read from the DB); writes re-read
// the actor's row inside the transaction (an actor demoted or disabled mid-request is refused).
//
// Privacy: a learner joins only with the class code AND an explicit consent (the consent text
// says the teacher sees a summary of their practice). The teacher then sees, per current
// member and only from the moment they joined: streak, scored answers in the last 7/30 days,
// average pronunciation and fluency scores, the AI IELTS band estimate and the last active
// time. Never audio, transcripts, single attempts or anything from before joining. Leaving or
// being removed ends the access at once (only memberships with left_at IS NULL count).
var (
	ErrClassNotFound = errors.New("class not found")
	ErrClassInvalid  = errors.New("invalid class")
	// ErrClassNameBlank: the name has nothing a person can see (only blank fillers or
	// punctuation); ErrClassNameHidden: it holds control or format characters.
	ErrClassNameBlank    = errors.New("class name has no visible character")
	ErrClassNameHidden   = errors.New("class name has hidden characters")
	ErrClassTooMany      = errors.New("too many open classes")
	ErrClassArchived     = errors.New("the class is archived")
	ErrClassHasPaidSeats = errors.New("the class has active paid seats")
	ErrClassMemberAbsent = errors.New("not a current member of the class")
	ErrClassCodeInvalid  = errors.New("wrong or expired class code")
	ErrClassJoinLimited  = errors.New("too many class code attempts")
	ErrClassConsent      = errors.New("consent required")
	// ErrClassConsentStale: the join request names another consent text version than the
	// current one (the page showed an older text): the learner must read the new one.
	ErrClassConsentStale = errors.New("consent text changed")
	ErrClassFull         = errors.New("the class is full")
	ErrClassOwn          = errors.New("cannot join your own class")
	ErrClassForbidden    = errors.New("not allowed")
	// ErrClassRemoved: the teacher removed this learner after the current code was made; that
	// code cannot bring them back (a new code can).
	ErrClassRemoved = errors.New("removed from the class")
	// ErrClassCodeDays: a join code must work for 1 to ClassCodeMaxDays days.
	ErrClassCodeDays = errors.New("invalid join code days")
)

// Class limits.
const (
	ClassMaxName             = 80
	ClassMaxActivePerTeacher = 50
	ClassMaxMembers          = 200
	ClassCodeDefaultDays     = 14
	ClassCodeMaxDays         = 90
	// ClassJoinAttempts wrong class codes per learner per ClassJoinWindow (preview + join);
	// the window is in the SQL (class_join_attempts, 15 minutes).
	ClassJoinAttempts = 10
	ClassJoinWindow   = 15 * time.Minute
	// ClassConsentVersion names the consent text shown before joining (frontend
	// lib/classes.ts CLASS_CONSENT_VERSION); bump both when the text changes.
	// v2: the text also lists the e-mail address and the join date (the teacher sees both).
	// v3 (CLS-002): class homework results too: done or not, when, tries, the AI band and
	// the 4 criteria bands of each answer, the score of each homework word. Members on v2
	// keep the class; the teacher sees no homework result of theirs until they agree.
	ClassConsentVersion = "2026-12-class-v3"
)

// Audit actions of classes.
const (
	AuditClassCreate         = "class.create"
	AuditClassUpdate         = "class.update"
	AuditClassArchive        = "class.archive"
	AuditClassUnarchive      = "class.unarchive"
	AuditClassDelete         = "class.delete"
	AuditClassCodeRegenerate = "class.code.regenerate"
	AuditClassCodeDisable    = "class.code.disable"
	AuditClassMemberJoin     = "class.member.join"
	// AuditClassMemberReconsent: a current member agreed to a newer consent text.
	AuditClassMemberReconsent = "class.member.reconsent"
	AuditClassMemberLeave     = "class.member.leave"
	AuditClassMemberRemove    = "class.member.remove"
)

// classCodeAlphabet: 32 letters and digits without the look-alikes I, O, 0, 1 (the DB CHECK
// is ^[A-HJ-NP-Z2-9]{8}$). 32^8 ≈ 1.1e12 codes; with 10 tries per 15 minutes per learner a
// guess is hopeless.
const classCodeAlphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"

var classCodeRE = regexp.MustCompile(`^[A-HJ-NP-Z2-9]{8}$`)

// NormalizeClassCode upper-cases a typed code and drops spaces and dashes ("abcd-2345" →
// "ABCD2345"); ok=false when it cannot be a class code.
func NormalizeClassCode(s string) (string, bool) {
	s = strings.ToUpper(strings.NewReplacer(" ", "", "-", "", "\t", "").Replace(strings.TrimSpace(s)))
	return s, classCodeRE.MatchString(s)
}

func newClassCode() (string, error) {
	buf := make([]byte, 8)
	if _, err := rand.Read(buf); err != nil {
		return "", err
	}
	for i, b := range buf {
		buf[i] = classCodeAlphabet[int(b)%len(classCodeAlphabet)] // 256 % 32 == 0: uniform
	}
	return string(buf), nil
}

type ClassService struct {
	repo repository.ClassRepository
	tx   repository.ClassTxRunner
	cfg  *config.Config
	now  func() time.Time
}

// actorLocker re-reads the acting teacher inside a transaction (the real ClassRepository has
// it; see repository.classRepository.LockActor).
type actorLocker interface {
	LockActor(ctx context.Context, id uuid.UUID) (*domain.User, error)
}

func NewClassService(repo repository.ClassRepository, tx repository.ClassTxRunner, cfg *config.Config) *ClassService {
	return &ClassService{repo: repo, tx: tx, cfg: cfg, now: time.Now}
}

// JoinLink is the page a learner opens to join with code.
func (s *ClassService) JoinLink(code string) string {
	if code == "" {
		return ""
	}
	origin := ""
	if s.cfg != nil {
		origin = strings.TrimRight(s.cfg.FrontendOrigin, "/")
	}
	// The code rides in the fragment: it never reaches a server log or a Referer header (the
	// page reads it and removes it from the address bar). /join/<code> still works.
	return origin + "/join#" + code
}

// lockClassActor re-reads the actor's row in the transaction and checks p with that role.
func lockClassActor(ctx context.Context, r repository.ClassRepository, actor Actor, p rbac.Permission) (Actor, error) {
	l, ok := r.(actorLocker)
	if !ok {
		return actor, nil // test fakes without users
	}
	row, err := l.LockActor(ctx, actor.ID)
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
	return actor, nil
}

// cleanClassName collapses white space and refuses control and format characters (NUL,
// bidi overrides, zero-width marks: Unicode Cc and Cf, except the joiner inside an emoji
// sequence such as 🧑‍🏫; ErrClassNameHidden), which could break
// the DB call or fake what a learner reads before joining. A name needs at least one visible
// character (ErrClassNameBlank): a letter or digit, or a symbol (Unicode So/Sk: emoji such as
// 🎓 🔥 💯, regional-indicator flags, ★, ˆ), so "🎓" and "★★★" are names. Characters that print
// as nothing never count: Hangul fillers (U+3164, U+115F, U+1160, U+FFA0), Khmer inherent
// vowels (U+17B4, U+17B5) and the braille blank (U+2800, a symbol). Punctuation alone ("...",
// "- -") does not count either. Zero-width joiners only inside emoji sequences, and ZWNJ/ZWJ
// between letters of a joining script (Persian, Indic); tag characters only inside a
// subdivision flag; a variation selector never at the start (or after a space).
func cleanClassName(name string) (string, error) {
	if !utf8.ValidString(name) {
		return "", ErrClassInvalid
	}
	name = strings.Join(strings.Fields(name), " ")
	visible, blank := false, false
	runes := []rune(name)
	marks := 0 // combining marks in a row on the current base character
	for i, r := range runes {
		if !nameRuneOK(runes, i) {
			return "", ErrClassNameHidden
		}
		if unicode.IsMark(r) && !variationSelector(r) && r != 0x20E3 {
			if marks++; marks > maxMarksPerBase {
				return "", ErrClassNameHidden
			}
		} else {
			marks = 0
		}
		if blankRune(r) {
			blank = true
		} else if visibleNameRune(r) || r == 0x20E3 { // a keycap (#️⃣) is visible
			visible = true
		}
	}
	// Fillers that print as blank only make sense on their own (refused below as blank);
	// next to visible text they would only hide something.
	if visible && blank {
		return "", ErrClassNameHidden
	}
	if name == "" {
		return "", ErrClassInvalid
	}
	if !visible {
		return "", ErrClassNameBlank
	}
	if n := utf8.RuneCountInString(name); n < 1 || n > ClassMaxName {
		return "", ErrClassInvalid
	}
	return name, nil
}

// maxMarksPerBase: Vietnamese needs 2 marks on a letter, Indic / Tibetan stacks a few more;
// long stacks ("Zalgo") only clutter what learners read.
const maxMarksPerBase = 6

// nameRuneOK is an allow-list (round-5/6 reviews: every deny-list left a way to hide data in
// a name): letters, marks, numbers, punctuation, symbols and the plain space are allowed;
// everything else (controls, format characters, private use, unassigned code points,
// noncharacters, other spaces) is refused, except these sequences:
//   - ZWJ inside an emoji sequence (🧑‍🏫) and ZWNJ/ZWJ between letters of a joining script;
//   - TAG characters inside an RGI subdivision flag (England, Scotland, Wales);
//   - U+FE0F / U+FE0E (emoji / text style) right after an emoji symbol or a keycap base.
//
// Characters that draw nothing although they are marks are refused too: U+034F (combining
// grapheme joiner), the Mongolian variation selectors, and every other variation selector
// (U+FE00..FE0D, the ideographic U+E0100..E01EF), which can each hide a few bits.
func nameRuneOK(runes []rune, i int) bool {
	r := runes[i]
	switch {
	case r == ' ':
		return true
	case r == 0x200C || r == 0x200D:
		return emojiJoiner(runes, i) || scriptJoiner(runes, i)
	case r >= 0xE0000 && r <= 0xE0FFF:
		return flagTag(runes, i)
	case r == 0xFE0E || r == 0xFE0F:
		if i == 0 {
			return false
		}
		if keycapBase(runes[i-1]) { // only as part of a keycap: 1 + FE0F + U+20E3
			return i+1 < len(runes) && runes[i+1] == 0x20E3
		}
		return styleBase(runes[i-1])
	case variationSelector(r), r == 0x034F, r >= 0x180B && r <= 0x180F:
		return false
	}
	return unicode.In(r, unicode.L, unicode.M, unicode.N, unicode.P, unicode.S)
}

// keycapBase: # * 0-9, which take FE0F only inside a keycap (1️⃣ = 1 + FE0F + U+20E3).
func keycapBase(r rune) bool { return r == '#' || r == '*' || (r >= '0' && r <= '9') }

// styleBase: a character U+FE0F / U+FE0E may follow: a symbol (So/Sk), or one of the emoji
// whose base is punctuation, a math symbol or a letter (‼️ ⁉️ ℹ️ ↔️ ↩️ ⤴️ ▪️ ◻️ 〰️ 〽️).
func styleBase(r rune) bool {
	if unicode.In(r, unicode.So, unicode.Sk) {
		return true
	}
	switch {
	case r == 0x203C, r == 0x2049, r == 0x2139, r >= 0x2194 && r <= 0x2199, r == 0x21A9, r == 0x21AA,
		r == 0x2934, r == 0x2935, r == 0x25AA, r == 0x25AB, r >= 0x25FB && r <= 0x25FE, r == 0x3030, r == 0x303D:
		return true
	}
	return false
}

// emojiJoiner: runes[i] is a zero-width joiner inside an emoji sequence (🧑‍🏫, 👩‍👧): after an
// emoji (or its variation selector / skin tone) and before another emoji. Any other ZWJ, and
// every other format character, is refused.
func emojiJoiner(runes []rune, i int) bool {
	if runes[i] != 0x200D || i == 0 || i == len(runes)-1 {
		return false
	}
	prev, next := runes[i-1], runes[i+1]
	return (unicode.In(prev, unicode.So, unicode.Sk) || prev == 0xFE0F) && (unicode.Is(unicode.So, next) || styleBase(next)) && !blankRune(prev) && !blankRune(next)
}

// joinerScripts: scripts where a zero-width non-joiner / joiner between two letters changes
// how they are drawn (Persian "می‌خواهم", Indic conjuncts such as क्‍ष, Sinhala, Khmer,
// Myanmar, ...). Elsewhere (Latin, CJK, ...) a joiner between letters only hides itself.
var joinerScripts = []*unicode.RangeTable{unicode.Arabic, unicode.Syriac, unicode.Nko, unicode.Mongolian, unicode.Devanagari,
	unicode.Bengali, unicode.Gurmukhi, unicode.Gujarati, unicode.Oriya, unicode.Tamil, unicode.Telugu, unicode.Kannada,
	unicode.Malayalam, unicode.Sinhala, unicode.Myanmar, unicode.Khmer, unicode.Tibetan}

// scriptJoiner: runes[i] is a ZWNJ (U+200C) or ZWJ (U+200D) between a letter (or a mark, e.g.
// a virama) and a letter of the SAME joining script. Never at the start or the end.
func scriptJoiner(runes []rune, i int) bool {
	if (runes[i] != 0x200C && runes[i] != 0x200D) || i == 0 || i == len(runes)-1 {
		return false
	}
	prev, next := runes[i-1], runes[i+1]
	if !(unicode.IsLetter(prev) || unicode.IsMark(prev)) || !unicode.IsLetter(next) {
		return false
	}
	for _, sc := range joinerScripts {
		if unicode.Is(sc, prev) && unicode.Is(sc, next) {
			return true
		}
	}
	return false
}

// flagTag: runes[i] is a TAG character (U+E0020..U+E007F) inside a subdivision flag such as
// 🏴󠁧󠁢󠁳󠁣󠁴󠁿 (Scotland): a run of tag letters right after U+1F3F4 (black flag) that ends with
// exactly one CANCEL TAG (U+E007F). Any other tag character is hidden text.
func flagTag(runes []rune, i int) bool {
	isTag := func(r rune) bool { return r >= 0xE0020 && r <= 0xE007F }
	if !isTag(runes[i]) {
		return false
	}
	start, end := i, i
	for start > 0 && isTag(runes[start-1]) {
		start--
	}
	for end < len(runes)-1 && isTag(runes[end+1]) {
		end++
	}
	if start == 0 || runes[start-1] != 0x1F3F4 || end == start || runes[end] != 0xE007F {
		return false
	}
	// Only the RGI subdivision flags (England, Scotland, Wales). Any other code, even a
	// well-formed one, shows as a plain black flag and would carry 3-6 hidden letters.
	var code strings.Builder
	for _, t := range runes[start:end] {
		code.WriteRune(t - 0xE0000)
	}
	switch code.String() {
	case "gbeng", "gbsct", "gbwls":
		return true
	}
	return false
}

// variationSelector: U+FE00..U+FE0F and U+E0100..U+E01EF (they only change the character
// before them).
func variationSelector(r rune) bool {
	return (r >= 0xFE00 && r <= 0xFE0F) || (r >= 0xE0100 && r <= 0xE01EF)
}

// visibleNameRune: a character that shows in a class name (see cleanClassName).
func visibleNameRune(r rune) bool {
	if blankRune(r) {
		return false
	}
	return unicode.IsLetter(r) || unicode.IsNumber(r) || unicode.In(r, unicode.So, unicode.Sk) || styleBase(r)
}

// blankRune: letters and symbols that render as blank space (Hangul fillers, Khmer inherent
// vowels, the braille blank).
func blankRune(r rune) bool {
	switch r {
	case 0x115F, 0x1160, 0x3164, 0xFFA0, 0x17B4, 0x17B5, 0x2800, 0x16FE4, 0x1D159:
		return true
	}
	return false
}

func notFoundAs(err, as error) error {
	if errors.Is(err, repository.ErrNotFound) {
		return as
	}
	return err
}

func (s *ClassService) audit(ctx context.Context, r repository.ClassRepository, actor Actor, action string, classID uuid.UUID, detail map[string]any) error {
	return r.InsertAudit(ctx, domain.AuditRecord{
		ActorID: &actor.ID, Action: action, TargetType: "class", TargetID: classID.String(), Detail: detail, IP: actor.IP,
	})
}

// --- teacher ---

func (s *ClassService) List(ctx context.Context, actor Actor) ([]domain.Class, error) {
	return s.repo.ListByTeacher(ctx, actor.ID)
}

func (s *ClassService) Get(ctx context.Context, actor Actor, id uuid.UUID) (*domain.Class, error) {
	c, err := s.repo.GetForTeacher(ctx, id, actor.ID)
	return c, notFoundAs(err, ErrClassNotFound)
}

// Create makes a class with a fresh join code valid for ClassCodeDefaultDays.
func (s *ClassService) Create(ctx context.Context, actor Actor, name string) (*domain.Class, error) {
	name, err := cleanClassName(name)
	if err != nil {
		return nil, err
	}
	var out *domain.Class
	err = s.withCode(func(code string) error {
		return s.tx.InTx(ctx, func(r repository.ClassRepository) error {
			actor, err := lockClassActor(ctx, r, actor, rbac.ClassesManage)
			if err != nil {
				return err
			}
			n, err := r.CountActiveByTeacher(ctx, actor.ID)
			if err != nil {
				return err
			}
			if n >= ClassMaxActivePerTeacher {
				return ErrClassTooMany
			}
			exp := s.now().Add(ClassCodeDefaultDays * 24 * time.Hour)
			c, err := r.Create(ctx, actor.ID, name, code, &exp)
			if err != nil {
				return err
			}
			out = c
			return s.audit(ctx, r, actor, AuditClassCreate, c.ID, map[string]any{"name": name})
		})
	})
	return out, err
}

// withCode runs fn with a new random code, again with another code when the code is already
// taken (unique index; practically never).
func (s *ClassService) withCode(fn func(code string) error) error {
	for i := 0; ; i++ {
		code, err := newClassCode()
		if err != nil {
			return fmt.Errorf("class code: %w", err)
		}
		err = fn(code)
		if err == nil || !repository.IsUniqueViolation(err) || i >= 4 {
			return err
		}
	}
}

// ClassUpdate is a change of a class: a new name and/or archive (true) / reopen (false).
type ClassUpdate struct {
	Name     *string
	Archived *bool
}

// Update renames, archives or reopens a class. Archiving turns the join code off (members
// stay; the teacher still sees their summary); reopening keeps the code off until the
// teacher makes a new one.
func (s *ClassService) Update(ctx context.Context, actor Actor, id uuid.UUID, in ClassUpdate) (*domain.Class, error) {
	var name string
	if in.Name != nil {
		n, err := cleanClassName(*in.Name)
		if err != nil {
			return nil, err
		}
		name = n
	}
	err := s.tx.InTx(ctx, func(r repository.ClassRepository) error {
		actor, err := lockClassActor(ctx, r, actor, rbac.ClassesManage)
		if err != nil {
			return err
		}
		cur, err := r.LockForTeacher(ctx, id, actor.ID)
		if err != nil {
			return notFoundAs(err, ErrClassNotFound)
		}
		newName, archivedAt := cur.Name, cur.ArchivedAt
		if in.Name != nil {
			newName = name
		}
		action := ""
		if in.Archived != nil && *in.Archived != (cur.ArchivedAt != nil) {
			if *in.Archived {
				now := s.now()
				archivedAt, action = &now, AuditClassArchive
			} else {
				n, err := r.CountActiveByTeacher(ctx, actor.ID)
				if err != nil {
					return err
				}
				if n >= ClassMaxActivePerTeacher {
					return ErrClassTooMany
				}
				archivedAt, action = nil, AuditClassUnarchive
			}
		}
		if newName == cur.Name && action == "" {
			return nil
		}
		if err := r.Update(ctx, id, actor.ID, newName, archivedAt); err != nil {
			return notFoundAs(err, ErrClassNotFound)
		}
		if action == AuditClassArchive && cur.JoinCode != "" {
			if err := r.SetCode(ctx, id, actor.ID, "", nil); err != nil {
				return err
			}
		}
		if newName != cur.Name {
			if err := s.audit(ctx, r, actor, AuditClassUpdate, id, map[string]any{"from": cur.Name, "to": newName}); err != nil {
				return err
			}
		}
		if action != "" {
			return s.audit(ctx, r, actor, action, id, nil)
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	return s.Get(ctx, actor, id)
}

// Delete removes a class and all its memberships (the audit log keeps the class.delete row
// with the member count; join/leave rows stay too).
func (s *ClassService) Delete(ctx context.Context, actor Actor, id uuid.UUID) error {
	return s.tx.InTx(ctx, func(r repository.ClassRepository) error {
		actor, err := lockClassActor(ctx, r, actor, rbac.ClassesManage)
		if err != nil {
			return err
		}
		cur, err := r.LockForTeacher(ctx, id, actor.ID)
		if err != nil {
			return notFoundAs(err, ErrClassNotFound)
		}
		members, err := r.CountCurrentMembers(ctx, id)
		if err != nil {
			return err
		}
		// CLS-002: paid seats are not deleted with the class by mistake (the money would be
		// lost): the owner cancels or moves them first.
		paid, err := r.ActivePaidSeats(ctx, id, s.now())
		if err != nil {
			return err
		}
		if paid > 0 {
			return ErrClassHasPaidSeats
		}
		if err := r.UnlinkClassUsage(ctx, id); err != nil {
			return err
		}
		if err := r.Delete(ctx, id, actor.ID); err != nil {
			return notFoundAs(err, ErrClassNotFound)
		}
		return s.audit(ctx, r, actor, AuditClassDelete, id, map[string]any{"name": cur.Name, "members": members})
	})
}

// RegenerateCode makes a new join code valid for days (0 = ClassCodeDefaultDays, at most
// ClassCodeMaxDays); the old code stops working at once. The code is not written to the
// audit log.
func (s *ClassService) RegenerateCode(ctx context.Context, actor Actor, id uuid.UUID, days int) (*domain.Class, error) {
	if days == 0 {
		days = ClassCodeDefaultDays
	}
	if days < 1 || days > ClassCodeMaxDays {
		return nil, ErrClassCodeDays
	}
	err := s.withCode(func(code string) error {
		return s.tx.InTx(ctx, func(r repository.ClassRepository) error {
			actor, err := lockClassActor(ctx, r, actor, rbac.ClassesManage)
			if err != nil {
				return err
			}
			cur, err := r.LockForTeacher(ctx, id, actor.ID)
			if err != nil {
				return notFoundAs(err, ErrClassNotFound)
			}
			if cur.ArchivedAt != nil {
				return ErrClassArchived
			}
			exp := s.now().Add(time.Duration(days) * 24 * time.Hour)
			if err := r.SetCode(ctx, id, actor.ID, code, &exp); err != nil {
				return err
			}
			return s.audit(ctx, r, actor, AuditClassCodeRegenerate, id, map[string]any{
				"days": days, "expiresAt": exp.UTC().Format(time.RFC3339),
			})
		})
	})
	if err != nil {
		return nil, err
	}
	return s.Get(ctx, actor, id)
}

// DisableCode turns joining off (nobody can join until a new code is made).
func (s *ClassService) DisableCode(ctx context.Context, actor Actor, id uuid.UUID) (*domain.Class, error) {
	err := s.tx.InTx(ctx, func(r repository.ClassRepository) error {
		actor, err := lockClassActor(ctx, r, actor, rbac.ClassesManage)
		if err != nil {
			return err
		}
		cur, err := r.LockForTeacher(ctx, id, actor.ID)
		if err != nil {
			return notFoundAs(err, ErrClassNotFound)
		}
		if cur.JoinCode == "" {
			return nil
		}
		if err := r.SetCode(ctx, id, actor.ID, "", nil); err != nil {
			return err
		}
		return s.audit(ctx, r, actor, AuditClassCodeDisable, id, nil)
	})
	if err != nil {
		return nil, err
	}
	return s.Get(ctx, actor, id)
}

// Members lists the current members of an own class.
func (s *ClassService) Members(ctx context.Context, actor Actor, id uuid.UUID) ([]domain.ClassMember, error) {
	if _, err := s.Get(ctx, actor, id); err != nil {
		return nil, err
	}
	return s.repo.Members(ctx, id, actor.ID)
}

// RemoveMember ends a learner's membership (left_reason 'removed'); the teacher loses access
// to their summary at once. The learner can join again only with a code made after this.
func (s *ClassService) RemoveMember(ctx context.Context, actor Actor, id, userID uuid.UUID) error {
	return s.tx.InTx(ctx, func(r repository.ClassRepository) error {
		actor, err := lockClassActor(ctx, r, actor, rbac.ClassesManage)
		if err != nil {
			return err
		}
		if _, err := r.LockForTeacher(ctx, id, actor.ID); err != nil {
			return notFoundAs(err, ErrClassNotFound)
		}
		if err := r.RemoveMember(ctx, id, actor.ID, userID); err != nil {
			return notFoundAs(err, ErrClassMemberAbsent)
		}
		// CLS-002: their homework results in this class are deleted at once.
		n, err := r.DeleteHomeworkResults(ctx, id, userID)
		if err != nil {
			return err
		}
		return s.audit(ctx, r, actor, AuditClassMemberRemove, id, map[string]any{"userId": userID.String(), "homeworkResultsDeleted": n})
	})
}

// Progress is the summary progress of the current members of an own class (see the package
// comment for what it holds and what it never holds). loc is the time zone of the streak days.
func (s *ClassService) Progress(ctx context.Context, actor Actor, id uuid.UUID, loc *time.Location) (*domain.Class, []domain.ClassMemberSummary, error) {
	c, err := s.Get(ctx, actor, id)
	if err != nil {
		return nil, nil, err
	}
	rows, err := s.repo.ProgressSummary(ctx, id, actor.ID)
	if err != nil {
		return nil, nil, fmt.Errorf("class progress: %w", err)
	}
	days, err := s.repo.MemberActiveDays(ctx, id, actor.ID, loc.String())
	if err != nil {
		return nil, nil, fmt.Errorf("class active days: %w", err)
	}
	today := dateIn(s.now(), loc)
	for i := range rows {
		rows[i].Streak = Streak(days[rows[i].UserID], today)
	}
	return c, rows, nil
}

// --- learner ---

// claimAttempt counts one code attempt of the learner; ErrClassJoinLimited over the limit.
func (s *ClassService) claimAttempt(ctx context.Context, userID uuid.UUID) error {
	n, err := s.repo.ClaimJoinAttempt(ctx, userID)
	if err != nil {
		return fmt.Errorf("claim join attempt: %w", err)
	}
	if n > ClassJoinAttempts {
		return ErrClassJoinLimited
	}
	return nil
}

// joinable reports whether a class found by code can be joined by userID: its teacher must
// still be an active teacher (a demoted or disabled teacher's codes stop working).
func joinable(c *domain.JoinableClass, userID uuid.UUID) error {
	if c.TeacherDisabled || !rbac.Can(rbac.Role(c.TeacherRole), rbac.ClassesManage) {
		return ErrClassCodeInvalid
	}
	if c.TeacherID == userID {
		return ErrClassOwn
	}
	return nil
}

// notRemoved refuses a learner the teacher removed after the current code was made.
func notRemoved(ctx context.Context, r repository.ClassRepository, c *domain.JoinableClass, userID uuid.UUID) error {
	removed, err := r.RemovedSince(ctx, c.ID, userID, c.CodeSetAt)
	if err != nil {
		return err
	}
	if removed {
		return ErrClassRemoved
	}
	return nil
}

// Preview shows the class of a code before joining (name, teacher e-mail: who will see the
// learner's summary). Counts as one code attempt; a right code gives it back.
func (s *ClassService) Preview(ctx context.Context, userID uuid.UUID, raw string) (*domain.JoinableClass, error) {
	code, ok := NormalizeClassCode(raw)
	if err := s.claimAttempt(ctx, userID); err != nil {
		return nil, err
	}
	if !ok {
		return nil, ErrClassCodeInvalid
	}
	c, err := s.repo.FindByCode(ctx, code)
	if err != nil {
		return nil, notFoundAs(err, ErrClassCodeInvalid)
	}
	if err := joinable(c, userID); err != nil {
		return nil, err
	}
	if err := notRemoved(ctx, s.repo, c, userID); err != nil {
		return nil, err
	}
	if err := s.repo.RefundJoinAttempt(ctx, userID); err != nil {
		return nil, err
	}
	return c, nil
}

// Join adds the learner to the class of code. consent must be true and consentVersion the
// version of the text the page showed (it must be ClassConsentVersion: an older page gets
// ErrClassConsentStale and shows the new text); the version is stored on the membership.
// Joining a class they are already in stores a newer consent version (audited as
// class.member.reconsent) or changes nothing. Audited as class.member.join.
func (s *ClassService) Join(ctx context.Context, userID uuid.UUID, raw string, consent bool, consentVersion, ip string) (*domain.LearnerClass, error) {
	if !consent {
		return nil, ErrClassConsent
	}
	if consentVersion != ClassConsentVersion {
		return nil, ErrClassConsentStale
	}
	code, ok := NormalizeClassCode(raw)
	if err := s.claimAttempt(ctx, userID); err != nil {
		return nil, err
	}
	if !ok {
		return nil, ErrClassCodeInvalid
	}
	var out *domain.LearnerClass
	err := s.tx.InTx(ctx, func(r repository.ClassRepository) error {
		c, err := r.LockByCode(ctx, code)
		if err != nil {
			return notFoundAs(err, ErrClassCodeInvalid)
		}
		if err := joinable(c, userID); err != nil {
			return err
		}
		if err := notRemoved(ctx, r, c, userID); err != nil {
			return err
		}
		n, err := r.CountCurrentMembers(ctx, c.ID)
		if err != nil {
			return err
		}
		joinedAt, created, reconsented, err := r.AddMember(ctx, c.ID, userID, ClassConsentVersion)
		if err != nil {
			return err
		}
		out = &domain.LearnerClass{ID: c.ID, Name: c.Name, TeacherEmail: c.TeacherEmail, JoinedAt: joinedAt}
		if reconsented {
			return r.InsertAudit(ctx, domain.AuditRecord{
				ActorID: &userID, Action: AuditClassMemberReconsent, TargetType: "class", TargetID: c.ID.String(),
				Detail: map[string]any{"userId": userID.String(), "consentVersion": ClassConsentVersion}, IP: ip,
			})
		}
		if !created {
			return nil
		}
		if n >= ClassMaxMembers {
			return ErrClassFull
		}
		// CLS-002: a re-join starts with no homework results (left over when an old pod
		// served the leave during a rolling deploy).
		if _, err := r.DeleteHomeworkResults(ctx, c.ID, userID); err != nil {
			return err
		}
		return r.InsertAudit(ctx, domain.AuditRecord{
			ActorID: &userID, Action: AuditClassMemberJoin, TargetType: "class", TargetID: c.ID.String(),
			Detail: map[string]any{"userId": userID.String(), "consentVersion": ClassConsentVersion}, IP: ip,
		})
	})
	if err != nil {
		return nil, err
	}
	if err := s.repo.RefundJoinAttempt(ctx, userID); err != nil {
		return nil, err
	}
	return out, nil
}

// MyClasses lists the classes the learner is a current member of.
func (s *ClassService) MyClasses(ctx context.Context, userID uuid.UUID) ([]domain.LearnerClass, error) {
	return s.repo.ListForLearner(ctx, userID)
}

// Leave ends the learner's membership (left_reason 'left'); the teacher loses access to their
// summary at once and their homework results of the class are deleted. Audited as class.member.leave.
func (s *ClassService) Leave(ctx context.Context, userID, classID uuid.UUID, ip string) error {
	return s.tx.InTx(ctx, func(r repository.ClassRepository) error {
		if err := r.Leave(ctx, classID, userID); err != nil {
			return notFoundAs(err, ErrClassNotFound)
		}
		// CLS-002: their homework results in this class are deleted at once.
		n, err := r.DeleteHomeworkResults(ctx, classID, userID)
		if err != nil {
			return err
		}
		return r.InsertAudit(ctx, domain.AuditRecord{
			ActorID: &userID, Action: AuditClassMemberLeave, TargetType: "class", TargetID: classID.String(),
			Detail: map[string]any{"userId": userID.String(), "homeworkResultsDeleted": n}, IP: ip,
		})
	})
}

// --- admin ---

// AdminList is the admin list of all classes (no codes, no member data).
func (s *ClassService) AdminList(ctx context.Context, f domain.ClassFilter) ([]domain.AdminClass, int64, error) {
	return s.repo.AdminList(ctx, f)
}
