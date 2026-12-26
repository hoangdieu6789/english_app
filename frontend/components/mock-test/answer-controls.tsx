"use client";

// The bottom of a mock test step: the waveform, the live status, the record / Done / Next
// buttons for the phase, the error or hint line, and Skip / End the test.

import { Waveform } from "@/components/charts/waveform";
import { Icon } from "@/components/icon";
import { LiveStatus, LiveTurnPanel, NoSpeechPanel } from "@/components/live-turn";
import { MicStartingButton, bigBtn } from "@/components/examiner-ui";
import { MAX_ANSWER_SECONDS, formatSecs } from "@/lib/use-recorder";
import { PART2_MIN_TALK_SECONDS, PART2_TALK_SECONDS } from "@/lib/mock-test";
import { useI18n } from "@/lib/i18n";
import type { MockTestFlow } from "./use-mock-test";

export function AnswerControls({ m }: { m: MockTestFlow }) {
  const { t } = useI18n();
  const { steps: shown, idx, phase, roundOff, prepLeft, error } = m;
  const { live } = m.options;
  const part2 = shown[idx]?.part === "part2";
  const rec = part2 ? m.talkRec : m.answerRec;
  // Live mode answers Part 1 / Part 3 (and the rounding-off question) with end-of-turn detection.
  const liveTurn = live && (roundOff != null || !part2);
  const maxSecs = part2 ? PART2_TALK_SECONDS : MAX_ANSWER_SECONDS;

  return (
    <div style={{ marginTop: 20, paddingTop: 20, borderTop: "1px solid var(--ds-border-subtle)", display: "flex", flexDirection: "column", alignItems: "center", gap: 14 }}>
      <div style={{ width: "100%", maxWidth: 520, height: 64, display: "grid", placeItems: "center", overflow: "hidden" }}>
        <Waveform active={phase === "recording"} />
      </div>
      {live && <LiveStatus text={m.status} />}

      {phase === "recording" && liveTurn ? (
        <LiveTurnPanel turn={m.liveRec} holdTip={idx === 0} />
      ) : phase === "nospeech" ? (
        <NoSpeechPanel onRetry={() => void m.startAnswer()} />
      ) : phase === "thinking" ? null : phase === "recording" ? (
        <>
          <button onClick={m.finishAnswer} className="ds-btn ds-btn-lg" style={{ ...bigBtn, animation: "recpulse 1.6s infinite" }}>
            <Icon name="stop" size="lg" />
            <span>{t("mock.finish", { time: formatSecs(rec.secs), max: formatSecs(maxSecs) })}</span>
          </button>
          <div style={{ width: 220, maxWidth: "100%", height: 6, borderRadius: 99, background: "var(--ds-surface-muted)", overflow: "hidden" }} title={t("ielts.micLevel")}>
            <div
              style={{
                height: "100%",
                width: `${Math.min(100, Math.round(rec.level * 400))}%`,
                background: rec.quiet ? "var(--ds-danger)" : "var(--ds-success)",
                transition: "width .2s",
              }}
            />
          </div>
          <div style={{ fontSize: "var(--text-sm)", fontWeight: 600, textAlign: "center", maxWidth: 460, color: rec.quiet ? "var(--ds-danger)" : "var(--ds-primary)" }}>
            {rec.quiet
              ? t("ielts.quiet")
              : rec.secs >= maxSecs - 10
                ? t("ielts.almostOver")
                : part2 && rec.secs < PART2_MIN_TALK_SECONDS
                  ? t("mock.keepTalking")
                  : t("practice.listening")}
          </div>
        </>
      ) : phase === "sent" ? (
        <>
          <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: "var(--text-sm)", color: "var(--ds-success)", fontWeight: 600, textAlign: "center" }}>
            <Icon name="done" />
            {t("mock.sent")}
          </div>
          <button onClick={() => m.goTo(idx + 1)} className="ds-btn ds-btn-lg" style={bigBtn}>
            <span>{idx + 1 >= shown.length ? t("mock.toReport") : t("mock.nextQuestion")}</span>
            <Icon name="next" size="lg" />
          </button>
        </>
      ) : phase === "starting" ? (
        <>
          <MicStartingButton />
          <div role="status" style={{ fontSize: "var(--text-sm)", color: "var(--ds-text-muted)", textAlign: "center" }}>
            {t("mock.micStartingHint")}
          </div>
        </>
      ) : (
        <>
          <button onClick={() => void m.startAnswer()} disabled={rec.starting} className="ds-btn ds-btn-lg" style={bigBtn}>
            <Icon name="record" size="lg" />
            <span>{part2 && !roundOff ? (phase === "prep" && prepLeft > 0 ? t("ielts.startNow") : t("ielts.start")) : t("ielts.tapToAnswer")}</span>
          </button>
          {error ? (
            <div role="alert" style={{ fontSize: "var(--text-sm)", color: "var(--ds-danger)", textAlign: "center" }}>
              {error}
            </div>
          ) : (
            <div style={{ fontSize: "var(--text-sm)", color: "var(--ds-text-muted)", textAlign: "center" }}>
              {part2 && !roundOff ? t("mock.talkLimit", { min: formatSecs(PART2_MIN_TALK_SECONDS), max: formatSecs(PART2_TALK_SECONDS) }) : t("ielts.maxSeconds", { s: MAX_ANSWER_SECONDS })}
            </div>
          )}
        </>
      )}

      <div style={{ display: "flex", gap: 8, justifyContent: "center", flexWrap: "wrap" }}>
        {phase !== "sent" && (
          <button onClick={m.skip} className="ds-btn ds-btn-text ds-btn-sm">
            <Icon name="skip" />
            <span>{t("mock.skip")}</span>
          </button>
        )}
        <button onClick={m.endTest} className="ds-btn ds-btn-text ds-btn-sm">
          <Icon name="stop" />
          <span>{t("mock.end")}</span>
        </button>
      </div>
    </div>
  );
}
