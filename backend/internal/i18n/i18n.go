// Package i18n is the list of languages the app supports and the few learner-facing
// messages written by the backend. It has no HTTP code (services import it); the request's
// language is read by middleware.RequestLang. The frontend has its own messages
// (frontend/lib/i18n); both lists must name the same languages.
//
// To add a language: add it to languages below, add its messages to backendMessages, and
// add it to the frontend registry. No database change is needed.
package i18n

import "strings"

// Language is one UI / feedback language.
type Language struct {
	Code string // BCP 47 primary tag (vi, en, ...)
	Name string // English name, used in LLM prompts
	// English: the language is English, so no translation of English text is needed
	// (vocabulary meanings are simple English definitions, sentence glosses are empty).
	English bool
}

var languages = []Language{
	{Code: "vi", Name: "Vietnamese"},
	{Code: "en", Name: "English", English: true},
}

// Default is the language of new users and of requests without a supported language.
const Default = "vi"

// Header is the request header the frontend sends with the learner's language.
const Header = "X-App-Lang"

func find(code string) (Language, bool) {
	code = strings.ToLower(strings.TrimSpace(code))
	for _, l := range languages {
		if l.Code == code {
			return l, true
		}
	}
	return Language{}, false
}

// Supported reports whether code is a supported language.
func Supported(code string) bool {
	_, ok := find(code)
	return ok
}

// Normalize returns code when supported, else Default.
func Normalize(code string) string {
	if l, ok := find(code); ok {
		return l.Code
	}
	return Default
}

// Get returns the language for code (Default when unsupported).
func Get(code string) Language {
	l, _ := find(Normalize(code))
	return l
}

// Name is the English name of the language (for LLM prompts).
func Name(code string) string { return Get(code).Name }

// IsEnglish reports whether the learner's language is English.
func IsEnglish(code string) bool { return Get(code).English }

// Codes lists the supported language codes.
func Codes() []string {
	out := make([]string, 0, len(languages))
	for _, l := range languages {
		out = append(out, l.Code)
	}
	return out
}

// Message keys of backend-written learner-facing text.
const (
	MsgNoSpeech        = "no_speech"
	MsgNoSpeechStatus  = "no_speech_status" // %s: Azure recognition status
	MsgScoringFailed   = "scoring_failed"
	MsgAudioTooLong    = "audio_too_long" // %d: the longest recording allowed, in seconds
	MsgNoWordsLeft     = "no_words_left"
	MsgVocabUnenriched = "vocab_unenriched"
	MsgDeckTooSmall    = "deck_too_small"
	MsgLessonBusy      = "lesson_busy"
	MsgLessonOff       = "lesson_off"
	MsgLessonInvalid   = "lesson_invalid"
	MsgSavedInvalid    = "saved_invalid"
	MsgSentenceInvalid = "sentence_invalid"
	MsgLLMFailed       = "llm_failed"
	MsgResetSubject    = "reset_subject"
	MsgResetBody       = "reset_body" // %[1]s: email, %[2]s: link
	MsgSignupClosed    = "signup_closed"
	MsgAIDailyLimit    = "ai_daily_limit"  // %d: the daily limit
	MsgTTSDailyLimit   = "tts_daily_limit" // %d: the daily limit
	MsgTooManyRequests = "too_many_requests"
	MsgSentenceBusy    = "sentence_busy"
	MsgFollowupInvalid = "followup_invalid"
	MsgExaminerBusy    = "examiner_busy"
	MsgPasswordTooLong = "password_too_long" // %d: the maximum in bytes
	MsgForbidden       = "forbidden"
	MsgAccountDisabled = "account_disabled"
	MsgInviteInvalid   = "invite_invalid"
	MsgInviteEmail     = "invite_email"
	MsgTermsRequired   = "terms_required"
	// SUB-001 P2 plan limits. %[1]d: the limit, %[2]s: the feature (feature_<metric>).
	MsgQuotaDay       = "quota_day"
	MsgQuotaCap       = "quota_cap"
	MsgQuotaMonth     = "quota_month"
	MsgQuotaTotal     = "quota_total"
	MsgPaymentsOff    = "payments_off"
	MsgPriceNotForYou = "price_not_for_you"
	MsgTooManyOrders  = "too_many_orders"
	// MsgProviderUnavailable: payOS did not answer when the payment link was made (P3).
	MsgProviderUnavailable = "provider_unavailable"
	// SUB-001 P4 classes.
	MsgClassCodeInvalid     = "class_code_invalid"
	MsgClassJoinLimit       = "class_join_limit"
	MsgClassConsent         = "class_consent"
	MsgClassConsentOutdated = "class_consent_outdated"
	MsgClassFull            = "class_full"
	MsgClassOwn             = "class_own"
	MsgClassInvalid         = "class_invalid"
	MsgClassNameBlank       = "class_name_blank"
	MsgClassNameHidden      = "class_name_hidden"
	MsgClassTooMany         = "class_too_many"
	MsgClassArchived        = "class_archived"
	MsgClassNotFound        = "class_not_found"
	MsgClassMemberAbsent    = "class_member_absent"
	MsgClassRemoved         = "class_removed"
	MsgClassCodeDays        = "class_code_days"

	// CLS-002 class assignments and seats.
	MsgHwNotFound         = "assignment_not_found"
	MsgHwClosed           = "assignment_closed"
	MsgHwItemMismatch     = "assignment_item_mismatch"
	MsgHwNoTries          = "assignment_no_tries"
	MsgHwTooMany          = "assignment_too_many"
	MsgHwHasResults       = "assignment_has_results"
	MsgHwInvalid          = "assignment_invalid"
	MsgHwNote             = "assignment_note"
	MsgHwDue              = "assignment_due"
	MsgHwTitle            = "assignment_title_invalid"
	MsgHwTitleHidden      = "assignment_title_hidden"
	MsgHwTitleBlank       = "assignment_title_blank"
	MsgHwClassArchived    = "assignment_class_archived"
	MsgHwReopenDue        = "assignment_reopen_due"
	MsgClassHasPaidSeats  = "class_has_paid_seats"
	MsgHwPoolEmpty        = "homework_pool_empty"
	MsgHwPoolDaily        = "homework_pool_daily"
	MsgWordCount          = "word_count"
	MsgWordUnknown        = "word_unknown"
	MsgSeatInvalid        = "seat_invalid"
	MsgSeatAmount         = "seat_amount"
	MsgSeatTrialUsed      = "seat_trial_used"
	MsgSeatFoundingClosed = "seat_founding_closed"
	MsgSeatNotTeacher     = "seat_not_teacher"
	MsgSeatNotFound       = "seat_not_found"
)

var backendMessages = map[string]map[string]string{
	"vi": {
		MsgNoSpeech:              "Không nhận ra lời nói trong bản ghi. Kiểm tra micro, nói to và rõ hơn rồi thử lại.",
		MsgNoSpeechStatus:        "Không nhận ra lời nói trong bản ghi (Azure: %s). Kiểm tra micro, nói to và rõ hơn rồi thử lại.",
		MsgScoringFailed:         "Chấm điểm thất bại. Thử lại sau ít phút.",
		MsgAudioTooLong:          "Bản ghi quá dài (tối đa %d giây lời nói). Hãy ghi lại ngắn hơn.",
		MsgNoWordsLeft:           "Đã hết từ mới trong khoảng band này. Hãy nâng band mục tiêu.",
		MsgVocabUnenriched:       "AI chưa soạn được nghĩa cho từ mới. Thử lại sau ít phút.",
		MsgDeckTooSmall:          "Chưa đủ từ có nghĩa để chơi bộ này. Thử lại sau ít phút hoặc chọn bộ khác.",
		MsgLessonBusy:            "Bài trước của bạn vẫn đang được tạo. Đợi bài đó xong rồi tạo bài mới.",
		MsgLessonOff:             "Máy chủ chưa bật AI hoặc giọng đọc Azure nên chưa tạo được bài.",
		MsgLessonInvalid:         "Thông tin bài nghe chưa hợp lệ. Kiểm tra tiêu đề, link và transcript.",
		MsgSavedInvalid:          "Chỉ lưu được từ hoặc cụm từ 1–6 chữ.",
		MsgSentenceInvalid:       "Câu cần từ 3 đến 40 từ.",
		MsgLLMFailed:             "AI đang bận, chưa chấm được. Thử lại sau ít phút.",
		MsgResetSubject:          "Boltwise: đặt lại mật khẩu",
		MsgSignupClosed:          "Email này chưa được mời dùng ứng dụng. Hãy nhờ người quản lý thêm email của bạn.",
		MsgAIDailyLimit:          "Hôm nay bạn đã dùng hết %d lượt AI. Lượt mới có lại lúc 7 giờ sáng (giờ Việt Nam).",
		MsgTTSDailyLimit:         "Hôm nay bạn đã nghe hết %d câu đọc mới bằng giọng Azure. Ứng dụng dùng giọng của trình duyệt đến 7 giờ sáng (giờ Việt Nam).",
		MsgTooManyRequests:       "Bạn thử quá nhiều lần. Đợi một lát rồi thử lại.",
		MsgSentenceBusy:          "AI đang bận, chưa tạo được câu mới. Thử lại sau ít phút.",
		MsgFollowupInvalid:       "Chưa gửi được câu trả lời cho giám khảo. Hãy trả lời lại rồi thử lần nữa.",
		MsgExaminerBusy:          "Giám khảo AI đang bận, chưa đặt được câu hỏi tiếp. Thử lại sau ít phút.",
		MsgPasswordTooLong:       "Mật khẩu quá dài: tối đa %d byte (khoảng 72 chữ không dấu, ít hơn nếu có dấu).",
		MsgForbidden:             "Bạn không có quyền làm việc này.",
		MsgQuotaDay:              "Hôm nay bạn đã dùng hết %[1]d lượt %[2]s. Lượt mới có lại lúc 7 giờ sáng (giờ Việt Nam).",
		MsgQuotaCap:              "Hôm nay bạn đã dùng hết %[1]d lượt AI (giới hạn AI mỗi ngày của mọi tài khoản). Lượt mới có lại lúc 7 giờ sáng (giờ Việt Nam).",
		MsgQuotaMonth:            "Tháng này bạn đã dùng hết %[1]d lượt %[2]s. Lượt mới có lại vào ngày 1 tháng sau.",
		MsgQuotaTotal:            "Gói dùng thử có %[1]d lượt %[2]s và bạn đã dùng hết.",
		MsgPaymentsOff:           "Chưa nhận thanh toán chuyển khoản.",
		MsgPriceNotForYou:        "Giá này không áp dụng cho tài khoản của bạn.",
		MsgTooManyOrders:         "Bạn đang có vài đơn chưa thanh toán. Hãy thanh toán hoặc đợi một đơn hết hạn.",
		MsgProviderUnavailable:   "Cổng thanh toán payOS chưa phản hồi. Hãy thử lại sau ít phút.",
		MsgClassCodeInvalid:      "Mã lớp không đúng hoặc đã hết hạn. Hỏi lại giáo viên mã mới.",
		MsgClassJoinLimit:        "Bạn đã nhập sai mã lớp quá nhiều lần. Hãy đợi 15 phút rồi thử lại.",
		MsgClassConsent:          "Hãy đồng ý cho giáo viên xem tóm tắt tiến độ trước khi vào lớp.",
		MsgClassConsentOutdated:  "Nội dung đồng ý đã thay đổi. Hãy tải lại trang, đọc lại và đánh dấu để vào lớp.",
		MsgClassFull:             "Lớp đã đủ học viên.",
		MsgClassOwn:              "Bạn không thể vào lớp của chính mình.",
		MsgClassInvalid:          "Tên lớp cần từ 1 đến 80 ký tự.",
		MsgClassNameBlank:        "Tên lớp cần ít nhất một chữ, số, biểu tượng hoặc emoji nhìn thấy được.",
		MsgClassNameHidden:       "Tên lớp không được chứa ký tự ẩn (ký tự điều khiển hoặc định dạng).",
		MsgClassTooMany:          "Bạn đã có tối đa số lớp đang mở. Lưu trữ bớt một lớp trước.",
		MsgClassArchived:         "Lớp đã được lưu trữ. Mở lại lớp để bật mã tham gia.",
		MsgClassNotFound:         "Không tìm thấy lớp.",
		MsgClassMemberAbsent:     "Học viên này không còn trong lớp.",
		MsgClassRemoved:          "Giáo viên đã cho bạn rời lớp này. Hãy xin giáo viên mã mới nếu muốn vào lại.",
		MsgClassCodeDays:         "Mã tham gia dùng được từ 1 đến 90 ngày.",
		MsgHwNotFound:            "Bài tập này không còn (bạn đã rời lớp hoặc giáo viên đã xoá).",
		MsgHwClosed:              "Giáo viên đã đóng bài tập này nên không nộp thêm được.",
		MsgHwItemMismatch:        "Câu này không thuộc bài tập. Hãy mở lại bài tập từ danh sách Bài tập.",
		MsgHwNoTries:             "Bạn đã dùng hết %d lần chấm của câu này. Kết quả lần cuối được giữ lại.",
		MsgHwTooMany:             "Lớp đã có quá nhiều bài tập (tối đa %d bài đang mở và %d bài mới mỗi ngày). Hãy đóng bớt bài cũ.",
		MsgHwHasResults:          "Đã có học viên nộp bài nên không xoá được. Hãy đóng bài tập thay vì xoá.",
		MsgHwInvalid:             "Bài tập chưa hợp lệ. Kiểm tra loại bài, chủ đề và tiêu đề (1–80 ký tự).",
		MsgHwNote:                "Lời nhắn tối đa 500 ký tự và không được chứa ký tự ẩn.",
		MsgHwDue:                 "Hạn nộp phải sau thời điểm hiện tại và trong vòng 180 ngày.",
		MsgHwTitle:               "Tiêu đề bài tập cần từ 1 đến 80 ký tự.",
		MsgHwTitleHidden:         "Tiêu đề bài tập không được chứa ký tự ẩn (ký tự điều khiển hoặc định dạng).",
		MsgHwTitleBlank:          "Tiêu đề bài tập cần ít nhất một chữ, số, biểu tượng hoặc emoji nhìn thấy được.",
		MsgHwClassArchived:       "Lớp đã được lưu trữ nên không mở lại bài tập được. Hãy mở lại lớp trước.",
		MsgHwReopenDue:           "Hạn nộp đã qua hơn 30 ngày. Hãy đặt hạn nộp mới rồi mở lại bài tập.",
		MsgHwPoolEmpty:           "Lớp đã dùng hết lượt chấm AI của tháng này; giáo viên có thể thêm lượt.",
		MsgHwPoolDaily:           "Hôm nay bạn đã dùng hết %d lượt chấm do lớp trả. Hãy thử lại vào ngày mai.",
		MsgClassHasPaidSeats:     "Lớp còn chỗ đã thanh toán đang dùng nên không xoá được. Hãy lưu trữ lớp, hoặc liên hệ quản trị viên để chuyển hay huỷ chỗ trước.",
		MsgWordCount:             "Danh sách cần từ %d đến %d từ khác nhau.",
		MsgWordUnknown:           "Các từ này chưa có trong danh sách từ của ứng dụng: %s.",
		MsgSeatInvalid:           "Thông tin cấp chỗ chưa hợp lệ. Kiểm tra số chỗ, số tháng, nguồn và mã giao dịch.",
		MsgSeatAmount:            "Số tiền phải đúng %d ₫ cho gói này.",
		MsgSeatTrialUsed:         "Giáo viên này đã dùng gói dùng thử 30 ngày.",
		MsgSeatFoundingClosed:    "Giá sáng lập chỉ dành cho 10 giáo viên đầu tiên, trong 12 tháng kể từ lần đầu.",
		MsgSeatNotTeacher:        "Lớp này không thuộc một giáo viên đang hoạt động.",
		MsgSeatNotFound:          "Không tìm thấy lượt cấp chỗ này.",
		"feature_speech_scoring": "chấm phát âm",
		"feature_ielts_grading":  "báo cáo band AI đầy đủ",
		"feature_mock_tests":     "thi thử",
		"feature_ai_feedback":    "góp ý AI",
		"feature_ai_lessons":     "bài nghe AI",
		"feature_tts_clips":      "câu đọc mới bằng giọng Azure",
		MsgAccountDisabled:       "Tài khoản này đã bị khoá. Hãy liên hệ người quản lý.",
		MsgInviteInvalid:         "Lời mời không hợp lệ, đã hết hạn hoặc đã được dùng hết.",
		MsgInviteEmail:           "Lời mời này dành cho một email khác.",
		MsgTermsRequired:         "Bạn cần đồng ý với Điều khoản và Chính sách quyền riêng tư, và xác nhận đủ 16 tuổi hoặc đã được cha mẹ/người giám hộ đồng ý.",
		MsgResetBody: "Xin chào,\n\nBạn (hoặc ai đó) vừa yêu cầu đặt lại mật khẩu Boltwise cho %[1]s.\n" +
			"Mở link sau trong 30 phút để đặt mật khẩu mới:\n\n%[2]s\n\n" +
			"Nếu bạn không yêu cầu, hãy bỏ qua email này; mật khẩu cũ vẫn dùng được.\n",
	},
	"en": {
		MsgNoSpeech:              "No speech was recognised in the recording. Check the microphone, speak louder and more clearly, then try again.",
		MsgNoSpeechStatus:        "No speech was recognised in the recording (Azure: %s). Check the microphone, speak louder and more clearly, then try again.",
		MsgScoringFailed:         "Scoring failed. Try again in a few minutes.",
		MsgAudioTooLong:          "The recording is too long (at most %d seconds of speech). Record it again, shorter.",
		MsgNoWordsLeft:           "There are no new words left in this band range. Raise your target band.",
		MsgVocabUnenriched:       "The AI could not write the new words yet. Try again in a few minutes.",
		MsgDeckTooSmall:          "Not enough words with a meaning for this deck yet. Try again in a few minutes or pick another deck.",
		MsgLessonBusy:            "Your last lesson is still being made. Wait for it before you ask for a new one.",
		MsgLessonOff:             "AI lessons need the LLM and Azure text to speech, which are not set up on the server.",
		MsgLessonInvalid:         "The lesson is not valid. Check the title, the links and the transcript.",
		MsgSavedInvalid:          "You can save a word or a phrase of 1-6 words.",
		MsgSentenceInvalid:       "Write a sentence of 3 to 40 words.",
		MsgLLMFailed:             "The AI is busy and could not grade it. Try again in a few minutes.",
		MsgResetSubject:          "Boltwise: reset your password",
		MsgSignupClosed:          "This e-mail is not invited to the app yet. Ask the owner to add your e-mail.",
		MsgAIDailyLimit:          "You have used all %d AI requests for today. New ones come at 07:00 Vietnam time (00:00 UTC).",
		MsgTTSDailyLimit:         "You have used all %d new Azure voice clips for today. The app uses the browser voice until 07:00 Vietnam time (00:00 UTC).",
		MsgTooManyRequests:       "Too many attempts. Wait a moment and try again.",
		MsgSentenceBusy:          "The AI is busy and could not make a new sentence. Try again in a few minutes.",
		MsgFollowupInvalid:       "Your answer could not be sent to the examiner. Answer again, then try once more.",
		MsgExaminerBusy:          "The AI examiner is busy and could not ask a follow-up. Try again in a few minutes.",
		MsgPasswordTooLong:       "The password is too long: at most %d bytes (72 plain letters, fewer with accents or emoji).",
		MsgForbidden:             "You do not have permission to do this.",
		MsgAccountDisabled:       "This account is disabled. Contact the owner.",
		MsgInviteInvalid:         "The invite is not valid, has expired or has been used up.",
		MsgInviteEmail:           "This invite is for a different e-mail.",
		MsgTermsRequired:         "Please accept the Terms and the Privacy notice and confirm you are 16 or older or have a parent's or guardian's consent.",
		MsgQuotaDay:              "You have used all %[1]d %[2]s for today. New ones come at 07:00 Vietnam time (00:00 UTC).",
		MsgQuotaCap:              "You have used today's %[1]d AI turns (the daily AI limit of every account). New ones come at 07:00 Vietnam time (00:00 UTC).",
		MsgQuotaMonth:            "You have used all %[1]d %[2]s for this month. New ones come on the 1st of next month.",
		MsgQuotaTotal:            "Your trial includes %[1]d %[2]s and you have used them all.",
		MsgPaymentsOff:           "Bank transfer payment is not available yet.",
		MsgPriceNotForYou:        "This price is not available for your account.",
		MsgTooManyOrders:         "You already have several open orders. Pay or wait for one of them first.",
		MsgProviderUnavailable:   "The payOS payment gateway is not answering. Try again in a few minutes.",
		MsgClassCodeInvalid:      "The class code is wrong or has expired. Ask your teacher for a new one.",
		MsgClassJoinLimit:        "Too many wrong class codes. Wait 15 minutes and try again.",
		MsgClassConsent:          "Please agree that the teacher can see your progress summary before joining.",
		MsgClassConsentOutdated:  "What the teacher sees has changed. Reload the page, read it again and tick the box to join.",
		MsgClassFull:             "This class is full.",
		MsgClassOwn:              "You cannot join your own class.",
		MsgClassInvalid:          "A class name needs 1 to 80 characters.",
		MsgClassNameBlank:        "A class name needs at least one letter, digit, symbol or emoji that you can see.",
		MsgClassNameHidden:       "A class name can't contain hidden characters (control or formatting marks).",
		MsgClassTooMany:          "You already have the most open classes allowed. Archive one first.",
		MsgClassArchived:         "The class is archived. Reopen it to turn on a join code.",
		MsgClassNotFound:         "Class not found.",
		MsgClassMemberAbsent:     "This learner is no longer in the class.",
		MsgClassRemoved:          "Your teacher removed you from this class. Ask them for a new code to join again.",
		MsgClassCodeDays:         "A join code can work for 1 to 90 days.",
		MsgHwNotFound:            "This assignment is not available (you left the class or the teacher removed it).",
		MsgHwClosed:              "Your teacher closed this assignment, so it takes no more answers.",
		MsgHwItemMismatch:        "This question is not part of the assignment. Open the assignment again from your homework list.",
		MsgHwNoTries:             "You have used all %d graded tries for this question. Your last result is kept.",
		MsgHwTooMany:             "This class has too many assignments (at most %d open and %d new a day). Close an old one first.",
		MsgHwHasResults:          "Learners have already answered, so it can't be deleted. Close the assignment instead.",
		MsgHwInvalid:             "The assignment is not valid. Check the type, the topic and the title (1-80 characters).",
		MsgHwNote:                "A note can have at most 500 characters and no hidden characters.",
		MsgHwDue:                 "The due date must be in the future and within 180 days.",
		MsgHwTitle:               "An assignment title needs 1 to 80 characters.",
		MsgHwTitleHidden:         "An assignment title can't contain hidden characters (control or formatting marks).",
		MsgHwTitleBlank:          "An assignment title needs at least one letter, digit, symbol or emoji that you can see.",
		MsgHwClassArchived:       "The class is archived, so the assignment can't be reopened. Reopen the class first.",
		MsgHwReopenDue:           "The due date was more than 30 days ago. Set a new due date, then reopen the assignment.",
		MsgHwPoolEmpty:           "Your class has used this month's AI grading; your teacher can add more.",
		MsgHwPoolDaily:           "You have used today's %d class-paid answers. Try again tomorrow.",
		MsgClassHasPaidSeats:     "This class still has paid seats in use, so it can't be deleted. Archive the class, or ask an admin to move or cancel the seats first.",
		MsgWordCount:             "A word list needs %d to %d different words.",
		MsgWordUnknown:           "These words are not in the app word list yet: %s.",
		MsgSeatInvalid:           "The seat grant is not valid. Check the seats, months, source and payment reference.",
		MsgSeatAmount:            "The amount must be exactly %d VND for this grant.",
		MsgSeatTrialUsed:         "This teacher already had the 30-day trial.",
		MsgSeatFoundingClosed:    "The founding price is only for the first 10 teachers, for 12 months from their first grant.",
		MsgSeatNotTeacher:        "This class does not belong to an active teacher.",
		MsgSeatNotFound:          "Seat grant not found.",
		"feature_speech_scoring": "pronunciation scorings",
		"feature_ielts_grading":  "full AI band reports",
		"feature_mock_tests":     "mock tests",
		"feature_ai_feedback":    "AI feedback requests",
		"feature_ai_lessons":     "AI listening lessons",
		"feature_tts_clips":      "new Azure voice clips",
		MsgResetBody: "Hello,\n\nYou (or someone else) asked to reset the Boltwise password for %[1]s.\n" +
			"Open this link within 30 minutes to set a new password:\n\n%[2]s\n\n" +
			"If you did not ask for this, ignore this email; your current password still works.\n",
	},
}

// T returns the backend message key in lang (English when missing).
func T(lang, key string) string {
	if m, ok := backendMessages[Normalize(lang)]; ok {
		if s, ok := m[key]; ok {
			return s
		}
	}
	return backendMessages["en"][key]
}
