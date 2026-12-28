package middleware

import (
	"strings"
	"testing"

	"englishapp/backend/internal/service"
)

// Round 3: a refusal by the daily AI limit of every account (AI_DAILY_LIMIT_PER_USER) names that
// limit, not a plan metric, in both languages; the log text has no empty plan.
func TestQuotaMessageCap(t *testing.T) {
	qe := &service.QuotaError{Metric: service.MetricSpeech, Period: service.PeriodDay, Limit: 3, Plan: service.PlanFree, Cap: true}
	en, vi := QuotaMessage("en", qe), QuotaMessage("vi", qe)
	if !strings.Contains(en, "3 AI turns") || !strings.Contains(en, "daily AI limit") || strings.Contains(en, "pronunciation") {
		t.Fatalf("en = %q", en)
	}
	if !strings.Contains(vi, "3 lượt AI") || !strings.Contains(vi, "giới hạn AI mỗi ngày") {
		t.Fatalf("vi = %q", vi)
	}
	refill := &service.QuotaError{Metric: service.MetricAITotal, Period: service.PeriodDay, Limit: 3, Cap: true}
	if got := refill.Error(); got != "quota exceeded: ai_total 3 per day (daily AI limit)" {
		t.Fatalf("log text = %q", got)
	}
	if got := qe.Error(); !strings.HasSuffix(got, " on free") {
		t.Fatalf("log text = %q", got)
	}
}
