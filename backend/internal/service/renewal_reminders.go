package service

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"log"
	"strings"
	"time"

	"github.com/google/uuid"

	"englishapp/backend/internal/repository"
	"englishapp/backend/internal/repository/sqlcgen"
)

// Renewal reminder e-mails (SUB-001 P3, business review §4: no auto-renew, so renewal is the
// business). A Premium run gets a mail 7, 3 and 1 days before it ends, on its last day and on
// the last day of grace. Each (plan block, kind) is claimed in renewal_reminders before the
// mail goes out, so it is sent at most once even with several API replicas; a failed send is
// retried by the next run (up to 3 tries) while the window is open. No SMTP configured =
// nothing is sent or recorded (one log line per run).

// Reminder kinds.
const (
	ReminderT7      = "t7"
	ReminderT3      = "t3"
	ReminderT1      = "t1"
	ReminderLastDay = "last_day"
	ReminderGrace   = "grace"
)

// ReminderEvery is the reminder job interval.
const ReminderEvery = time.Hour

// ReminderKind is the reminder due at now for a run ending at end with grace days of grace
// ("" = none). Windows are 24 h wide, so an hourly job sees each one many times; the claim
// makes it one mail.
func ReminderKind(end time.Time, grace time.Duration, now time.Time) string {
	left := end.Sub(now)
	const day = 24 * time.Hour
	switch {
	case left > 6*day && left <= 7*day:
		return ReminderT7
	case left > 2*day && left <= 3*day:
		return ReminderT3
	case left > day && left <= 2*day:
		return ReminderT1
	case left > 0 && left <= day:
		return ReminderLastDay
	case left <= 0 && grace > 0:
		// The last day of grace (business review: "grace day 3" with 3 days of grace).
		g := end.Add(grace).Sub(now)
		if g > 0 && g <= day {
			return ReminderGrace
		}
	}
	return ""
}

// ReminderService sends the renewal reminders.
type ReminderService struct {
	db     *repository.Billing
	mailer Mailer
	smtp   bool   // false: SMTP not configured, log only
	appURL string // FRONTEND_ORIGIN, for the renew link
	now    func() time.Time
	// Opt-out: the HMAC key of the unsubscribe links and the sender line of the footer.
	unsubKey []byte
	sender   string
}

// NewReminderService returns the service. smtpConfigured false = log only, nothing sent.
func NewReminderService(db *repository.Billing, mailer Mailer, smtpConfigured bool, appURL string) *ReminderService {
	return &ReminderService{db: db, mailer: mailer, smtp: smtpConfigured && mailer != nil, appURL: strings.TrimRight(appURL, "/"), now: time.Now,
		sender: "SpeakUp"}
}

// UseOptOut sets the secret the unsubscribe links are signed with (derived from the API's
// JWT secret in main) and the sender identity printed in every mail footer.
func (r *ReminderService) UseOptOut(secret []byte, sender string) {
	m := hmac.New(sha256.New, secret)
	m.Write([]byte("speakup/renewal-reminders/unsubscribe/v1"))
	r.unsubKey = m.Sum(nil)
	if strings.TrimSpace(sender) != "" {
		r.sender = strings.TrimSpace(sender)
	}
}

// UnsubscribeToken is the signed token of a learner's unsubscribe link.
func (r *ReminderService) UnsubscribeToken(userID uuid.UUID) string {
	m := hmac.New(sha256.New, r.unsubKey)
	m.Write([]byte(userID.String()))
	return base64.RawURLEncoding.EncodeToString(m.Sum(nil)[:18])
}

// ErrBadUnsubscribe: the unsubscribe link is not valid.
var ErrBadUnsubscribe = errors.New("invalid unsubscribe link")

// Unsubscribe turns the reminder e-mails off for the learner of a valid link (idempotent).
func (r *ReminderService) Unsubscribe(ctx context.Context, userID uuid.UUID, token string) error {
	if len(r.unsubKey) == 0 || !hmac.Equal([]byte(r.UnsubscribeToken(userID)), []byte(token)) {
		return ErrBadUnsubscribe
	}
	_, err := r.db.SetRemindersOptOut(ctx, sqlcgen.SetRemindersOptOutParams{ID: userID, Now: repository.TS(r.now())})
	return err
}

// unsubscribeURL is the link in the footer (empty when no key is set).
func (r *ReminderService) unsubscribeURL(userID uuid.UUID) string {
	if len(r.unsubKey) == 0 {
		return ""
	}
	return r.appURL + "/unsubscribe?u=" + userID.String() + "&t=" + r.UnsubscribeToken(userID)
}

// SetClock replaces time.Now (tests).
func (r *ReminderService) SetClock(now func() time.Time) { r.now = now }

// ReminderStats is one run.
type ReminderStats struct {
	Due, Sent, Failed, Skipped int
}

// RunOnce sends the reminders due now.
func (r *ReminderService) RunOnce(ctx context.Context) (ReminderStats, error) {
	var st ReminderStats
	now := r.now()
	rows, err := r.db.ListReminderCandidates(ctx, sqlcgen.ListReminderCandidatesParams{
		FromTime: repository.TS(now.AddDate(0, 0, -7)), ToTime: repository.TS(now.Add(7 * 24 * time.Hour)),
	})
	if err != nil {
		return st, err
	}
	type due struct {
		row  sqlcgen.ListReminderCandidatesRow
		kind string
	}
	var list []due
	for _, row := range rows {
		if k := ReminderKind(row.EndsAt.Time, time.Duration(row.GraceDays)*24*time.Hour, now); k != "" {
			if k == ReminderGrace {
				// Renewed during grace (the new block starts after the old end, so it does not
				// touch it): a plan is running again, no grace mail.
				running, err := r.db.HasPlanAfter(ctx, sqlcgen.HasPlanAfterParams{UserID: row.UserID, Now: repository.TS(now)})
				if err != nil {
					return st, err
				}
				if running {
					continue
				}
			}
			list = append(list, due{row, k})
		}
	}
	st.Due = len(list)
	if !r.smtp {
		if st.Due > 0 {
			log.Printf("renewal reminders: %d due, SMTP_HOST not set: not sent", st.Due)
		}
		st.Skipped = st.Due
		return st, nil
	}
	for _, d := range list {
		_, err := r.db.ClaimReminder(ctx, sqlcgen.ClaimReminderParams{
			SubscriptionID: d.row.ID, Kind: d.kind, UserID: d.row.UserID, EndsAt: d.row.EndsAt, Now: repository.TS(now),
			Stale: repository.TS(now.Add(-time.Hour)),
		})
		if repository.IsNoRows(err) {
			st.Skipped++ // sent before, being sent, or out of tries
			continue
		}
		if err != nil {
			// e.g. the block was deleted meanwhile: skip it, keep going.
			log.Printf("renewal reminders: claim %s for block %s: %v", d.kind, d.row.ID, err)
			st.Failed++
			continue
		}
		subject, body := ReminderMail(d.row.Lang, d.kind, d.row.EndsAt.Time, d.row.EndsAt.Time.Add(time.Duration(d.row.GraceDays)*24*time.Hour), r.appURL,
			MailFooter{Email: d.row.Email, Sender: r.sender, UnsubscribeURL: r.unsubscribeURL(d.row.UserID)})
		sctx, cancel := context.WithTimeout(ctx, 30*time.Second)
		serr := r.mailer.Send(sctx, d.row.Email, subject, body)
		cancel()
		status, msg := "sent", ""
		if serr != nil {
			status, msg = "failed", clipUTF8(serr.Error(), 300)
			st.Failed++
			log.Printf("renewal reminders: %s to user %s: %v", d.kind, d.row.UserID, serr)
		} else {
			st.Sent++
		}
		if err := r.db.FinishReminder(context.WithoutCancel(ctx), sqlcgen.FinishReminderParams{
			SubscriptionID: d.row.ID, Kind: d.kind, Status: status, Error: repository.Text(msg), Now: repository.TS(r.now()),
		}); err != nil {
			return st, err
		}
	}
	return st, nil
}

// Run runs RunOnce now and then every interval until ctx ends.
func (r *ReminderService) Run(ctx context.Context, every time.Duration) {
	t := time.NewTicker(every)
	defer t.Stop()
	for {
		if st, err := r.RunOnce(ctx); err != nil {
			log.Printf("renewal reminders: %v", err)
		} else if st.Sent > 0 || st.Failed > 0 {
			log.Printf("renewal reminders: sent %d, failed %d", st.Sent, st.Failed)
		}
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		}
	}
}

// vietnam is the time zone of the dates in the mails (learners are in Vietnam).
var vietnam = func() *time.Location {
	if l, err := time.LoadLocation("Asia/Ho_Chi_Minh"); err == nil {
		return l
	}
	return time.FixedZone("ICT", 7*3600)
}()

// ReminderMail is the subject and plain-text body of a reminder, in vi or en (any other
// language gets English).
func ReminderMail(lang, kind string, end, graceEnd time.Time, appURL string, f MailFooter) (string, string) {
	link := appURL + "/upgrade"
	if lang == "vi" {
		at := end.In(vietnam).Format("15:04 ngày 02/01/2006")
		gat := graceEnd.In(vietnam).Format("15:04 ngày 02/01/2006")
		var subject, lead string
		switch kind {
		case ReminderT7:
			subject, lead = "Premium của bạn còn 7 ngày", "Gói Premium SpeakUp của bạn sẽ hết hạn lúc "+at+" (còn 7 ngày)."
		case ReminderT3:
			subject, lead = "Premium của bạn còn 3 ngày", "Gói Premium SpeakUp của bạn sẽ hết hạn lúc "+at+" (còn 3 ngày)."
		case ReminderT1:
			subject, lead = "Premium hết hạn vào ngày mai", "Gói Premium SpeakUp của bạn sẽ hết hạn lúc "+at+"."
		case ReminderLastDay:
			subject, lead = "Hôm nay là ngày cuối của Premium", "Gói Premium SpeakUp của bạn hết hạn lúc "+at+"."
		default:
			subject, lead = "Premium đã hết hạn: còn 1 ngày ân hạn", "Gói Premium SpeakUp của bạn đã hết hạn lúc "+at+
				". Bạn vẫn có giới hạn Premium đến "+gat+", sau đó tài khoản chuyển về gói Miễn phí."
		}
		body := "Chào bạn,\n\n" + lead + "\n\n" +
			"Gia hạn để tiếp tục luyện nói với chấm band IELTS đầy đủ, đề thi thử và nhiều lượt AI hơn mỗi ngày. " +
			"Nếu bạn gia hạn trước khi hết hạn, thời gian mới được cộng nối tiếp, không mất ngày nào.\n\n" +
			"Gia hạn: " + link + "\n\n" +
			"Lịch sử luyện tập và dữ liệu của bạn luôn được giữ, kể cả khi dùng gói Miễn phí.\n\n" +
			"SpeakUp\n(Email tự động, vui lòng không trả lời.)\n" + f.vi()
		return "SpeakUp: " + subject, body
	}
	at := end.In(vietnam).Format("15:04 on 2 Jan 2006") + " (Vietnam time)"
	gat := graceEnd.In(vietnam).Format("15:04 on 2 Jan 2006") + " (Vietnam time)"
	var subject, lead string
	switch kind {
	case ReminderT7:
		subject, lead = "Your Premium ends in 7 days", "Your SpeakUp Premium ends at "+at+" (7 days left)."
	case ReminderT3:
		subject, lead = "Your Premium ends in 3 days", "Your SpeakUp Premium ends at "+at+" (3 days left)."
	case ReminderT1:
		subject, lead = "Your Premium ends tomorrow", "Your SpeakUp Premium ends at "+at+"."
	case ReminderLastDay:
		subject, lead = "Today is the last day of your Premium", "Your SpeakUp Premium ends at "+at+"."
	default:
		subject, lead = "Your Premium has ended: 1 day of grace left", "Your SpeakUp Premium ended at "+at+
			". You keep the Premium limits until "+gat+"; then your account moves to the Free plan."
	}
	body := "Hello,\n\n" + lead + "\n\n" +
		"Renew to keep practising with full IELTS band reports, mock tests and more AI turns every day. " +
		"If you renew before the end, the new time is added after it, so you lose no days.\n\n" +
		"Renew: " + link + "\n\n" +
		"Your practice history and data are always kept, also on the Free plan.\n\n" +
		"SpeakUp\n(Automatic e-mail, please do not reply.)\n" + f.en()
	return "SpeakUp: " + subject, body
}

// MailFooter is the footer of every reminder: who sends it, to which account, and the link
// that turns these mails off.
type MailFooter struct {
	Email          string
	Sender         string
	UnsubscribeURL string
}

func (f MailFooter) vi() string {
	s := "\n--\nBạn nhận email này vì tài khoản SpeakUp " + f.Email + " có gói Premium sắp hết hạn.\nNgười gửi: " + f.Sender + "\n"
	if f.UnsubscribeURL != "" {
		s += "Không muốn nhận email nhắc gia hạn nữa: " + f.UnsubscribeURL + "\n"
	}
	return s
}

func (f MailFooter) en() string {
	s := "\n--\nYou get this e-mail because the SpeakUp account " + f.Email + " has a Premium plan that is ending.\nSent by: " + f.Sender + "\n"
	if f.UnsubscribeURL != "" {
		s += "Stop these renewal reminders: " + f.UnsubscribeURL + "\n"
	}
	return s
}
