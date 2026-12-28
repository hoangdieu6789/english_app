"use client";

// The learner's class homework (CLS-002): the dashboard card, the consent v3 banner, the list
// rows and the word drill. A homework answer goes through the normal scoring API with the
// assignment id + item; the teacher then sees the band (IELTS) or the score (words) of it.

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Icon } from "@/components/icon";
import { Waveform } from "@/components/charts/waveform";
import { CLASS_SHARED } from "@/lib/classes";
import { bandLabel, daysLeft, homeworkPracticePath, sortLearnerAssignments, wordPassed, type AssignmentKind, type LockReason } from "@/lib/homework";
import { learnerHomeworkApi, myAssignmentsQuery, type LearnerAssignment, type LearnerAssignmentDetail, type LearnerItem } from "@/lib/homework-api";
import { useI18n, type MessageKey } from "@/lib/i18n";
import { scoreWord } from "@/lib/pronunciation-api";
import { queryKeys } from "@/lib/query-keys";
import { useRecorder } from "@/lib/use-recorder";
import { speakEnglish } from "@/lib/text-to-speech";

export const KIND_SHORT: Record<AssignmentKind, MessageKey> = {
  ielts_part1: "assign.kind.part1",
  ielts_part23: "assign.kind.part23",
  word_list: "assign.kind.words",
};

/** "Due in 2 days" / "Due today" / "Late" for a learner. */
export function useDueLeft() {
  const { t, locale } = useI18n();
  return (a: Pick<LearnerAssignment, "dueAt" | "closed">) => {
    if (a.closed) return t("assign.closed");
    const n = daysLeft(a.dueAt);
    if (new Date(a.dueAt).getTime() < Date.now()) return t("hw.overdue");
    if (n === 0) return t("hw.dueToday", { time: new Date(a.dueAt).toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" }) });
    if (n === 1) return t("hw.dueTomorrow");
    return t("hw.dueIn", { n });
  };
}

/** Consent v3: a member who agreed to an older list keeps the class; the teacher sees no
 * homework result until they agree to the new list (homework results added). */
export function ConsentBanner({ classId, className }: { classId: string; className: string }) {
  const { t } = useI18n();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const agree = useMutation({
    mutationFn: () => learnerHomeworkApi.reconsent(classId),
    onSuccess: () => void qc.invalidateQueries({ queryKey: queryKeys.myAssignments() }),
  });
  const outdated = agree.error && (agree.error as { code?: string }).code === "consent_outdated";
  return (
    <div className="hw-consent" role="region" aria-label={t("hw.consent.title")}>
      <p className="hw-eye" style={{ margin: 0 }}>
        <Icon name="eye" /> {t("hw.consent.body", { name: className })}
      </p>
      <button type="button" className="ds-btn ds-btn-text ds-btn-sm" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <span>{t("hw.consent.what")}</span>
        <Icon name={open ? "chevronUp" : "chevronDown"} />
      </button>
      {open && (
        <ul className="cls-shares">
          {CLASS_SHARED.map((k) => (
            <li key={k}>{t(`classes.share.${k}` as MessageKey)}</li>
          ))}
        </ul>
      )}
      <div className="cls-actions">
        <button type="button" className="ds-btn ds-btn-sm" aria-disabled={agree.isPending || undefined} onClick={() => !agree.isPending && agree.mutate()}>
          <Icon name={agree.isPending ? "loading" : "check"} spin={agree.isPending} />
          <span>{t("hw.consent.agree")}</span>
        </button>
        <Link href="/settings#classes" className="ds-btn ds-btn-text ds-btn-sm">
          <span>{t("hw.consent.leave")}</span>
        </Link>
      </div>
      {agree.isError && (
        <p role="alert" className="cls-error">
          {outdated ? t("hw.consent.outdated") : t("hw.consent.failed")}
        </p>
      )}
    </div>
  );
}

/** Dashboard card: up to 3 open assignments; hidden when there is none (and on errors: the
 * dashboard stays usable). */
export function HomeworkCard() {
  const { t } = useI18n();
  const dueLeft = useDueLeft();
  const q = useQuery(myAssignmentsQuery);
  const all = q.data?.assignments ?? [];
  const open = sortLearnerAssignments(all).filter((a) => !a.closed && a.doneCount < a.itemCount);
  if (open.length === 0) return null;
  const stale = all.find((a) => !a.consentCurrent);
  const classes = new Set(open.map((a) => a.className));
  return (
    <section className="ds-card ds-section hw-card" aria-labelledby="dash-hw-title">
      <div className="ds-section-head">
        <h2 id="dash-hw-title" className="ds-section-title">
          {classes.size === 1 ? t("hw.card.titleOne", { name: [...classes][0] }) : t("hw.card.title")}
        </h2>
        <Link href="/assignments" className="ds-btn ds-btn-text ds-btn-sm">
          <span>{t("hw.card.all")}</span>
          <Icon name="chevronRight" />
        </Link>
      </div>
      {stale && <ConsentBanner classId={stale.classId} className={stale.className} />}
      <ul className="cls-list">
        {open.slice(0, 3).map((a) => (
          <li key={a.id}>
            <div className="cls-list-main">
              <Link href={`/assignments/${a.id}`} className="cls-list-name">
                {t(KIND_SHORT[a.kind])} · {a.title}
              </Link>
              <span className="cls-meta">
                <span>{t(a.kind === "word_list" ? "hw.progressWords" : "hw.progress", { done: a.doneCount, total: a.itemCount })}</span>
                <span>{dueLeft(a)}</span>
              </span>
            </div>
            <Link
              href={a.kind === "word_list" ? `/assignments/${a.id}` : homeworkPracticePath(a.id)}
              className="ds-btn ds-btn-sm"
              aria-label={`${a.doneCount > 0 ? t("hw.continue") : t("hw.start")}: ${t(KIND_SHORT[a.kind])} · ${a.title}`}
            >
              <Icon name="record" />
              <span>{a.doneCount > 0 ? t("hw.continue") : t("hw.start")}</span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

const LOCK_LINE: Record<LockReason, MessageKey> = {
  plan_limit: "assign.locked",
  class_pool_empty: "hw.item.poolEmpty",
  class_pool_daily: "hw.item.poolDaily",
  grading_failed: "hw.item.gradingFailed",
};

/** One item of the learner's assignment page: ✓ and the band / score of the latest try (and
 * why there is no band: the learner's plan, the class pool, a failed grading). The tries line
 * only while the assignment is open. */
export function ItemLine({ item, kind, closed }: { item: LearnerItem; kind: AssignmentKind; closed: boolean }) {
  const { t } = useI18n();
  const r = item.result;
  const done = !!r?.lastAt;
  const lock = item.lockReason ? LOCK_LINE[item.lockReason] : null;
  return (
    <li className="hw-item" data-done={done || undefined}>
      <Icon name={done ? "check" : "next"} label={done ? t("hw.item.done") : t("hw.item.todo")} />
      <span className="hw-item-main">
        <span className="cls-sub">{item.taskType === "word" ? t("hw.word") : t(`hw.task.${item.taskType}` as MessageKey)}</span>
        <span>{item.prompt}</span>
      </span>
      {done && (
        <span className="hw-item-score">
          {kind === "word_list" ? (
            <span data-pass={wordPassed(r!.score) || undefined}>{t("hw.score", { n: r!.score ?? 0 })}</span>
          ) : r!.band ? (
            <span>{t("hw.band", { band: bandLabel(r!.band)! })}</span>
          ) : (
            <span className="cls-sub">{lock ? t(lock) : r!.locked ? t("assign.locked") : t("assign.grading")}</span>
          )}
          {!closed && item.triesLeft > 0 && <span className="cls-sub">{t("assign.tries", { n: item.triesLeft })}</span>}
        </span>
      )}
    </li>
  );
}

/** The word drill: say each word of a list; the score is saved for the teacher and the word
 * goes to My words. */
export function WordDrill({ a, onChanged }: { a: LearnerAssignmentDetail; onChanged: () => void }) {
  const { t } = useI18n();
  const items = a.items;
  const firstOpen = items.findIndex((i) => !i.result?.lastAt && i.triesLeft > 0);
  const [index, setIndex] = useState(firstOpen < 0 ? 0 : firstOpen);
  const [phase, setPhase] = useState<"ready" | "recording" | "scoring" | "result" | "error">("ready");
  const [last, setLast] = useState<{ score: number; heard: string } | null>(null);
  const [error, setError] = useState("");
  const [added, setAdded] = useState(0);
  const item = items[index];
  const itemRef = useRef(item);
  useEffect(() => {
    itemRef.current = item;
  }, [item]);
  const recorder = useRecorder(
    5,
    (wav) => void submit(wav),
    (err) => {
      setError(err.message);
      setPhase("error");
    },
  );
  async function submit(wav: Blob) {
    const it = itemRef.current;
    setPhase("scoring");
    try {
      const r = await scoreWord(it.prompt, wav, { assignmentId: a.id, position: it.position });
      setLast({ score: Math.round(r.score), heard: r.heard });
      setPhase("result");
      if (!it.result?.lastAt) setAdded((n) => n + 1);
      onChanged();
    } catch (e) {
      setError(e instanceof Error ? e.message : t("common.scoringFailed"));
      setPhase("error");
    }
  }
  if (!item) return null;
  const triesLeft = item.triesLeft;
  const allDone = items.every((i) => i.result?.lastAt);
  return (
    <section className="ds-card ds-section hw-drill" aria-labelledby="hw-drill-title">
      <h2 id="hw-drill-title" className="ds-section-title">
        {t("hw.drill.title")}
      </h2>
      <p className="cls-sub">{t("hw.drill.of", { n: index + 1, total: items.length })}</p>
      <div className="hw-drill-word" aria-live="polite">
        {item.prompt}
      </div>
      <div className="cls-actions" style={{ justifyContent: "center" }}>
        <button type="button" className="ds-btn ds-btn-outline ds-btn-sm" onClick={() => speakEnglish(item.prompt)}>
          <Icon name="listen" />
          <span>{t("hw.drill.listen")}</span>
        </button>
      </div>
      <div style={{ height: 48, display: "grid", placeItems: "center" }}>
        <Waveform active={phase === "recording"} />
      </div>
      <div className="cls-actions" style={{ justifyContent: "center" }}>
        {phase === "recording" ? (
          <button
            type="button"
            className="ds-btn"
            onClick={() => {
              try {
                const wav = recorder.stop();
                if (wav) void submit(wav);
              } catch (e) {
                setError(e instanceof Error ? e.message : t("common.noAudio"));
                setPhase("error");
              }
            }}
          >
            <Icon name="stop" />
            <span>{t("hw.drill.stop")}</span>
          </button>
        ) : (
          <button
            type="button"
            className="ds-btn"
            aria-disabled={phase === "scoring" || triesLeft === 0 || a.closed || undefined}
            onClick={async () => {
              if (phase === "scoring" || triesLeft === 0 || a.closed) return;
              setError("");
              try {
                await recorder.start();
                setPhase("recording");
              } catch {
                setError(t("common.micDenied"));
                setPhase("error");
              }
            }}
          >
            <Icon name={phase === "scoring" ? "loading" : "record"} spin={phase === "scoring"} />
            <span>{phase === "scoring" ? t("hw.drill.scoring") : t("hw.drill.say")}</span>
          </button>
        )}
      </div>
      {triesLeft === 0 && <p className="ds-hint" style={{ textAlign: "center" }}>{t("hw.drill.noTries")}</p>}
      {phase === "result" && last && (
        <p className="hw-drill-result" data-pass={wordPassed(last.score) || undefined} role="status">
          {t("hw.drill.result", { n: last.score })}
          {last.heard && last.heard.toLowerCase() !== item.prompt.toLowerCase() && ` ${t("hw.drill.heard", { word: last.heard })}`}
        </p>
      )}
      {error && (
        <p role="alert" className="cls-error" style={{ textAlign: "center" }}>
          {error}
        </p>
      )}
      <div className="cls-actions" style={{ justifyContent: "space-between" }}>
        <button type="button" className="ds-btn ds-btn-text ds-btn-sm" disabled={index === 0 || phase === "recording" || phase === "scoring"} onClick={() => { setIndex(index - 1); setPhase("ready"); setLast(null); }}>
          <Icon name="back" />
          <span>{t("hw.drill.prev")}</span>
        </button>
        <button type="button" className="ds-btn ds-btn-outline ds-btn-sm" disabled={index + 1 >= items.length || phase === "recording" || phase === "scoring"} onClick={() => { setIndex(index + 1); setPhase("ready"); setLast(null); }}>
          <span>{t("hw.drill.next")}</span>
          <Icon name="next" />
        </button>
      </div>
      {added > 0 && <p className="ds-hint" role="status">{t("assign.wordsAdded", { n: added })}</p>}
      {allDone && <p className="hw-done" role="status">{a.consentCurrent ? t("hw.allDoneOne") : t("hw.allDoneConsent")}</p>}
    </section>
  );
}
