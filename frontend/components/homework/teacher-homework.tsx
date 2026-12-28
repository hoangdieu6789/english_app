"use client";

// Class page → "Bài tập / Homework" tab (CLS-002 A1 + A2): the class's assignments with
// counts, the class grading pool, the create form (IELTS Part 1, Part 2 + 3 or a word list from
// the app's shared content), and one assignment's table (status, tries, AI band per question;
// word score per word). Bands and scores only: no recording, transcript or feedback text.

import { useEffect, useMemo, useRef, useState } from "react";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { InlineConfirm } from "@/components/admin/admin-ui";
import { CopyBtn } from "@/components/classes/class-ui";
import { EmptyState } from "@/components/empty-state";
import { ErrorState } from "@/components/error-state";
import { Icon } from "@/components/icon";
import { Loading, SkeletonRows } from "@/components/skeleton";
import { CLASS_NAME_MAX, classNameLength } from "@/lib/classes";
import { ApiError } from "@/lib/http";
import type { TeacherClass } from "@/lib/classes-api";
import {
  NOTE_MAX,
  WORDS_MAX,
  WORDS_MIN,
  bandLabel,
  defaultDueAt,
  fromLocalInput,
  noteLength,
  poolPercent,
  sortHomeworkMembers,
  toLocalInput,
  wordPassed,
  zaloMessage,
  type AssignmentKind,
  type HomeworkStatus,
} from "@/lib/homework";
import { homeworkApi, type AssignmentDetail, type AssignmentSummary, type ClassPool, type HomeworkResult, type WordCheck } from "@/lib/homework-api";
import { useI18n, type MessageKey } from "@/lib/i18n";
import { queryKeys } from "@/lib/query-keys";
import { queryView } from "@/lib/query-state";

const KIND_LABEL: Record<AssignmentKind, MessageKey> = {
  ielts_part1: "assign.kind.part1",
  ielts_part23: "assign.kind.part23",
  word_list: "assign.kind.words",
};

const STATUS_TONE: Record<HomeworkStatus, string | undefined> = { not_started: undefined, in_progress: "primary", done: "success", late: "warning", consent: undefined };

/** Due date and time in the reader's language ("T6, 10/01 23:59"). */
export function useDueText() {
  const { locale } = useI18n();
  return (iso: string) =>
    new Date(iso).toLocaleString(locale, { weekday: "short", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
}

function useZalo() {
  const { t } = useI18n();
  const due = useDueText();
  return (a: { title: string; dueAt: string; link: string }) => zaloMessage(t("assign.zalo"), a.title, due(a.dueAt), a.link);
}

export function StatusChip({ status, done, total }: { status: HomeworkStatus; done?: number; total?: number }) {
  const { t } = useI18n();
  const text =
    status === "in_progress" && total !== undefined
      ? t("assign.status.doing", { done: done ?? 0, total })
      : t(`assign.status.${status}` as MessageKey);
  return (
    <span className="adm-chip" data-tone={STATUS_TONE[status]}>
      {text}
    </span>
  );
}

/** The class grading pool line + meter (A2). Hidden for a class without seats. */
export function PoolLine({ pool }: { pool: ClassPool }) {
  const { t, locale } = useI18n();
  if (pool.seats === 0) return <p className="ds-hint">{t("assign.pool.none")}</p>;
  const pct = poolPercent(pool.gradingUsed, pool.gradingLimit);
  const month = new Date(new Date(pool.resetsAt).getTime() - 86_400_000).toLocaleDateString(locale, { month: "long" });
  return (
    <div className="hw-pool">
      <div className="hw-pool-head">
        <span>{t("assign.pool", { used: pool.gradingUsed, limit: pool.gradingLimit, month })}</span>
        <span className="cls-sub">{t("assign.pool.seats", { n: pool.seats })}</span>
      </div>
      <div className="pay-meter" role="meter" aria-valuemin={0} aria-valuemax={pool.gradingLimit} aria-valuenow={pool.gradingUsed} aria-label={t("assign.pool.label")}>
        <span style={{ width: `${pct}%`, background: pct >= 100 ? "var(--ds-danger)" : pct >= 80 ? "var(--ds-warning)" : undefined }} />
      </div>
      {pct >= 100 && <p className="ds-hint">{t("assign.pool.empty")}</p>}
      {pool.withoutSeat > 0 && <p className="ds-hint">{t("assign.noSeat", { n: pool.withoutSeat })}</p>}
    </div>
  );
}

// ---- create ----

function SetPicker({ classId, part, value, onPick }: { classId: string; part: "part1" | "part23"; value: string; onPick: (id: string, topic: string) => void }) {
  const { t } = useI18n();
  const [search, setSearch] = useState("");
  const [q, setQ] = useState("");
  useEffect(() => {
    const id = setTimeout(() => setQ(search.trim()), 300);
    return () => clearTimeout(id);
  }, [search]);
  const sets = useQuery({
    queryKey: queryKeys.teacherQuestionSets({ classId, part, q }),
    queryFn: () => homeworkApi.questionSets(part, q, classId),
    placeholderData: keepPreviousData,
  });
  const view = queryView(sets);
  const list = sets.data?.sets ?? [];
  const picked = list.find((s) => s.id === value);
  return (
    <div className="hw-step">
      <label className="adm-field">
        <span>{t("assign.search")}</span>
        <input className="ds-input" type="search" value={search} maxLength={100} placeholder={t("assign.searchPlaceholder")} onChange={(e) => setSearch(e.target.value)} />
      </label>
      {view.loading && (
        <Loading>
          <SkeletonRows rows={3} />
        </Loading>
      )}
      {view.failed && <ErrorState compact message={t("assign.sets.err")} onRetry={() => void sets.refetch()} retrying={view.retrying} />}
      {sets.data && list.length === 0 && <p className="ds-hint">{t("assign.sets.none")}</p>}
      {list.length > 0 && (
        <fieldset className="hw-sets">
          <legend className="ds-sr-only">{t("assign.sets.legend")}</legend>
          {list.map((s) => (
            <div key={s.id} className="hw-set-row">
              <label className="hw-set" data-selected={s.id === value || undefined}>
                <input type="radio" name="hw-set" value={s.id} checked={s.id === value} onChange={() => onPick(s.id, s.topic)} />
                <span className="hw-set-main">
                  <span className="hw-set-topic">{s.topic}</span>
                  <span className="cls-sub">
                    {part === "part1" ? t("assign.sets.questions", { n: s.questions.length }) : t("assign.sets.cue", { n: s.questions.length })}
                  </span>
                </span>
                {s.used && <span className="adm-chip">{t("assign.sets.used")}</span>}
              </label>
              {/* The preview opens right under the chosen set (no scrolling past a long list). */}
              {picked && picked.id === s.id && (
                <div className="hw-preview" aria-live="polite">
                  <div className="cls-sub">{t("assign.preview")}</div>
                  {part === "part23" && (
                    <p className="hw-preview-cue">
                      <b>{picked.prompt}</b>
                      {picked.points.length > 0 && ` ${t("assign.youShouldSay")} ${picked.points.join("; ")}.`}
                    </p>
                  )}
                  <ol className="hw-questions">
                    {picked.questions.map((qq) => (
                      <li key={qq}>{qq}</li>
                    ))}
                  </ol>
                </div>
              )}
            </div>
          ))}
        </fieldset>
      )}
    </div>
  );
}

function WordsInput({ text, onText, checked, onChecked }: { text: string; onText: (v: string) => void; checked: WordCheck[] | null; onChecked: (w: WordCheck[] | null) => void }) {
  const { t } = useI18n();
  const check = useMutation({ mutationFn: () => homeworkApi.checkWords(text), onSuccess: (r) => onChecked(r.words) });
  useEffect(() => {
    if (!text.trim()) return;
    const id = setTimeout(() => check.mutate(), 500);
    return () => clearTimeout(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [text]);
  const known = (checked ?? []).filter((w) => w.status === "known").length;
  return (
    <div className="hw-step">
      <label className="adm-field">
        <span>{t("assign.words.label")}</span>
        <textarea
          className="ds-input hw-textarea"
          rows={5}
          value={text}
          maxLength={4000}
          placeholder={t("assign.words.placeholder")}
          aria-describedby="hw-words-hint"
          onChange={(e) => {
            onText(e.target.value);
            if (!e.target.value.trim()) onChecked(null);
          }}
        />
      </label>
      <p id="hw-words-hint" className="ds-hint" aria-live="polite">
        {check.isPending ? t("assign.words.checking") : t("assign.words.count", { n: known, min: WORDS_MIN, max: WORDS_MAX })}
      </p>
      {check.isError && <p className="cls-error">{t("assign.words.err")}</p>}
      {checked && checked.length > 0 && (
        <ul className="hw-words" aria-label={t("assign.words.result")}>
          {checked.map((w, i) => (
            <li key={`${w.input}-${i}`} data-status={w.status}>
              <Icon name={w.status === "known" ? "check" : w.status === "duplicate" ? "copy" : "close"} />
              <span>{w.status === "known" && w.word !== w.input.toLowerCase() ? `${w.input} → ${w.word}` : w.input}</span>
              {w.status !== "known" && <span className="cls-sub">{t(`assign.words.${w.status}` as MessageKey)}</span>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function CreateAssignment({ cls, members, onDone, onCancel }: { cls: TeacherClass; members: number; onDone: (d: AssignmentDetail) => void; onCancel: () => void }) {
  const { t } = useI18n();
  const firstRef = useRef<HTMLInputElement>(null);
  // Focus the first field when the form opens (F8).
  useEffect(() => firstRef.current?.focus(), []);
  const qc = useQueryClient();
  const [kind, setKind] = useState<AssignmentKind>("ielts_part1");
  const [setId, setSetId] = useState("");
  const [topic, setTopic] = useState("");
  const [words, setWords] = useState("");
  const [checked, setChecked] = useState<WordCheck[] | null>(null);
  const [title, setTitle] = useState("");
  const [note, setNote] = useState("");
  const [due, setDue] = useState(() => toLocalInput(defaultDueAt()));
  const [error, setError] = useState("");
  // The server refused the title (assignment_title_*): the field is marked and points at the alert.
  const [titleRefused, setTitleRefused] = useState(false);
  const knownWords = (checked ?? []).filter((w) => w.status === "known").map((w) => w.word);
  const ready = kind === "word_list" ? knownWords.length >= WORDS_MIN && knownWords.length <= WORDS_MAX : !!setId;
  const noteTooLong = noteLength(note) > NOTE_MAX;
  const titleLen = classNameLength(title.trim());
  const titleTooLong = titleLen > CLASS_NAME_MAX;
  const create = useMutation({
    mutationFn: () =>
      homeworkApi.create(cls.id, {
        kind,
        ...(kind === "word_list" ? { words: knownWords } : { questionSetId: setId }),
        title: title.trim() || undefined,
        note: note.trim() || undefined,
        dueAt: fromLocalInput(due) ?? undefined,
      }),
    onSuccess: (d) => {
      void qc.invalidateQueries({ queryKey: queryKeys.teacherAssignments(cls.id) });
      onDone(d);
    },
    onError: (e: Error) => {
      setTitleRefused(e instanceof ApiError && e.code.startsWith("assignment_title"));
      setError(e.message || t("assign.create.failed"));
    },
  });
  const titleInvalid = titleTooLong || titleRefused;
  return (
    <section className="ds-card ds-section" aria-labelledby="hw-create-title">
      <div className="ds-section-head">
        <h3 id="hw-create-title" className="ds-section-title">
          {t("assign.create.title")}
        </h3>
        <button type="button" className="ds-btn ds-btn-text ds-btn-sm" onClick={onCancel}>
          <Icon name="close" />
          <span>{t("assign.cancel")}</span>
        </button>
      </div>
      {members === 0 && <p className="ds-hint">{t("assign.noMembers")}</p>}
      <form
        className="hw-form"
        onSubmit={(e) => {
          e.preventDefault();
          setError("");
          setTitleRefused(false);
          if (!ready) return setError(kind === "word_list" ? t("assign.words.count", { n: knownWords.length, min: WORDS_MIN, max: WORDS_MAX }) : t("assign.pickSet"));
          if (titleTooLong) return setError(t("assign.titleTooLong", { max: CLASS_NAME_MAX }));
          if (!create.isPending && !noteTooLong) create.mutate();
        }}
      >
        <fieldset className="hw-kinds">
          <legend className="hw-legend">{t("assign.step.kind")}</legend>
          {(Object.keys(KIND_LABEL) as AssignmentKind[]).map((k) => (
            <label key={k} className="hw-kind" data-selected={kind === k || undefined}>
              <input
                ref={k === "ielts_part1" ? firstRef : undefined}
                type="radio"
                name="hw-kind"
                value={k}
                checked={kind === k}
                onChange={() => {
                  setKind(k);
                  setSetId("");
                  setTopic("");
                }}
              />
              <span>{t(KIND_LABEL[k])}</span>
            </label>
          ))}
        </fieldset>
        <div>
          <div className="hw-legend">{t("assign.step.content")}</div>
          {kind === "word_list" ? (
            <WordsInput text={words} onText={setWords} checked={checked} onChecked={setChecked} />
          ) : (
            <SetPicker
              key={kind}
              classId={cls.id}
              part={kind === "ielts_part1" ? "part1" : "part23"}
              value={setId}
              onPick={(id, tp) => {
                setSetId(id);
                setTopic(tp);
              }}
            />
          )}
        </div>
        <div>
          <div className="hw-legend">{t("assign.step.details")}</div>
          <div className="adm-form">
            <label className="adm-field">
              <span>{t("assign.dueLabel")}</span>
              <input className="ds-input" type="datetime-local" required value={due} onChange={(e) => setDue(e.target.value)} />
            </label>
            <label className="adm-field">
              <span>{t("assign.titleLabel")}</span>
              <input
                className="ds-input"
                value={title}
                maxLength={320}
                placeholder={topic || t("assign.titleAuto")}
                aria-invalid={titleInvalid || undefined}
                aria-describedby={titleRefused && error ? "hw-title-count hw-create-error" : "hw-title-count"}
                onChange={(e) => {
                  setTitle(e.target.value);
                  setTitleRefused(false);
                }}
              />
              <span id="hw-title-count" className="cls-sub" aria-live="polite" data-over={titleTooLong || undefined}>
                {titleTooLong ? t("assign.titleTooLong", { max: CLASS_NAME_MAX }) : t("assign.titleCount", { n: titleLen, max: CLASS_NAME_MAX })}
              </span>
            </label>
            <label className="adm-field adm-wide">
              <span>{t("assign.noteLabel")}</span>
              <textarea
                className="ds-input hw-textarea"
                rows={2}
                value={note}
                maxLength={NOTE_MAX * 4}
                aria-invalid={noteTooLong || undefined}
                placeholder={t("assign.notePlaceholder")}
                onChange={(e) => setNote(e.target.value)}
              />
              <span className="cls-sub" aria-live="polite">
                {t("assign.noteCount", { n: noteLength(note), max: NOTE_MAX })}
              </span>
            </label>
          </div>
        </div>
        <div className="cls-actions">
          <button type="submit" className="ds-btn" aria-disabled={create.isPending || !ready || noteTooLong || titleTooLong || undefined}>
            <Icon name={create.isPending ? "loading" : "check"} spin={create.isPending} />
            <span>{t("assign.create.submit")}</span>
          </button>
        </div>
        {error && (
          <p id="hw-create-error" role="alert" className="cls-error">
            {error}
          </p>
        )}
      </form>
    </section>
  );
}

// ---- one assignment ----

function ResultCell({ r, word }: { r: HomeworkResult | undefined; word: boolean }) {
  const { t } = useI18n();
  if (!r?.lastAt) return <span className="cls-sub">{t("classes.none")}</span>;
  if (word) {
    return (
      <span className="hw-cell" data-pass={wordPassed(r.score) || undefined}>
        {r.score ?? t("classes.none")}
        {wordPassed(r.score) && <Icon name="check" label={t("assign.passed")} />}
      </span>
    );
  }
  const band = bandLabel(r.band);
  const crit = r.criteria;
  const critText = [crit.fc, crit.lr, crit.gra, crit.p].every((v) => v != null)
    ? t("assign.criteria", { fc: bandLabel(crit.fc)!, lr: bandLabel(crit.lr)!, gra: bandLabel(crit.gra)!, p: bandLabel(crit.p)! })
    : "";
  return (
    <span className="cls-cell-stack hw-cell">
      <span>{band ?? (r.locked ? t("assign.locked") : t("assign.grading"))}</span>
      {critText && <span className="cls-sub">{critText}</span>}
      {r.tries > 1 && <span className="cls-sub">{t("assign.triesN", { n: r.tries })}</span>}
    </span>
  );
}

function AssignmentView({ cls, id, onBack, onDeleted }: { cls: TeacherClass; id: string; onBack: () => void; onDeleted: () => void }) {
  const { t, locale } = useI18n();
  const qc = useQueryClient();
  const dueText = useDueText();
  const zalo = useZalo();
  const q = useQuery({ queryKey: queryKeys.teacherAssignment(cls.id, id), queryFn: () => homeworkApi.get(cls.id, id) });
  const view = queryView(q);
  const [editDue, setEditDue] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  // The server refused the delete (someone answered meanwhile): Delete stays hidden.
  const [deleteRefused, setDeleteRefused] = useState(false);
  const [error, setError] = useState("");
  const [focusError, setFocusError] = useState(false);
  const errorRef = useRef<HTMLParagraphElement>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const focused = useRef(false);
  const refresh = () => qc.invalidateQueries({ queryKey: queryKeys.teacherAssignments(cls.id) });
  const update = useMutation({
    mutationFn: (body: { dueAt?: string; closed?: boolean }) => homeworkApi.update(cls.id, id, body),
    onSuccess: (d) => {
      qc.setQueryData(queryKeys.teacherAssignment(cls.id, id), d);
      setEditDue(null);
      setError("");
      void refresh();
    },
    onError: (e: Error) => setError(e.message || t("assign.update.failed")),
  });
  const del = useMutation({
    mutationFn: () => homeworkApi.remove(cls.id, id),
    onSuccess: () => {
      void refresh();
      // The row is gone: focus goes to "Give homework", not to the removed row (F8).
      onDeleted();
    },
    onError: (e: Error) => {
      // Hide Delete (the confirm held focus) and move focus to the alert.
      setConfirmDelete(false);
      setDeleteRefused(true);
      setError(e.message || t("assign.delete.failed"));
      setFocusError(true);
      void qc.invalidateQueries({ queryKey: queryKeys.teacherAssignment(cls.id, id) });
    },
  });
  const d = q.data;
  // Focus the title once the assignment has loaded (F8).
  useEffect(() => {
    if (d && !focused.current) {
      focused.current = true;
      titleRef.current?.focus();
    }
  }, [d]);
  useEffect(() => {
    if (focusError && error) {
      errorRef.current?.focus();
      setFocusError(false);
    }
  }, [focusError, error]);
  // An answered assignment can only be closed (the server refuses the delete). hasAnswers
  // comes from the server and also counts learners whose consent is not current (their
  // results are not shown); it is a yes/no, no name or count.
  const answered = !!d && (d.hasAnswers === true || deleteRefused || d.members.some((m) => m.results.some((r) => r.lastAt)));
  const members = useMemo(() => sortHomeworkMembers(d?.members ?? []), [d]);
  const isWords = d?.assignment.kind === "word_list";
  return (
    <section className="ds-card ds-section" aria-labelledby="hw-detail-title">
      <button type="button" className="ds-btn ds-btn-text ds-btn-sm" style={{ alignSelf: "flex-start" }} onClick={onBack}>
        <Icon name="back" />
        <span>{t("assign.backToList")}</span>
      </button>
      {view.loading && (
        <Loading>
          <SkeletonRows rows={4} />
        </Loading>
      )}
      {view.failed && <ErrorState message={t("assign.detail.err")} onRetry={() => void q.refetch()} retrying={view.retrying} />}
      {d && (
        <>
          <div className="hw-head">
            <h3 id="hw-detail-title" ref={titleRef} tabIndex={-1} className="ds-section-title" style={{ overflowWrap: "anywhere" }}>
              {d.assignment.title}
            </h3>
            <span className="adm-chip">{t(KIND_LABEL[d.assignment.kind])}</span>
            {d.assignment.closed && <span className="adm-chip">{t("assign.closed")}</span>}
          </div>
          <p className="cls-meta">
            <span>{t("assign.due", { date: dueText(d.assignment.dueAt) })}</span>
          </p>
          {d.assignment.note && <p className="hw-note">{d.assignment.note}</p>}
          <div className="cls-actions">
            <CopyBtn value={zalo(d.assignment)} label={t("assign.copyZalo")} />
            {editDue === null ? (
              <button type="button" className="ds-btn ds-btn-outline ds-btn-sm" onClick={() => setEditDue(toLocalInput(new Date(d.assignment.dueAt)))}>
                <Icon name="timer" />
                <span>{t("assign.editDue")}</span>
              </button>
            ) : (
              <form
                className="cls-row"
                onSubmit={(e) => {
                  e.preventDefault();
                  const v = fromLocalInput(editDue);
                  if (v && !update.isPending) update.mutate({ dueAt: v });
                }}
              >
                <label className="adm-field">
                  <span>{t("assign.dueLabel")}</span>
                  <input className="ds-input" type="datetime-local" required value={editDue} onChange={(e) => setEditDue(e.target.value)} />
                </label>
                <button type="submit" className="ds-btn ds-btn-sm" aria-disabled={update.isPending || undefined}>
                  <span>{t("assign.save")}</span>
                </button>
                <button type="button" className="ds-btn ds-btn-text ds-btn-sm" onClick={() => setEditDue(null)}>
                  <span>{t("assign.cancel")}</span>
                </button>
              </form>
            )}
            <button type="button" className="ds-btn ds-btn-outline ds-btn-sm" aria-disabled={update.isPending || undefined} onClick={() => !update.isPending && update.mutate({ closed: !d.assignment.closed })}>
              <Icon name={d.assignment.closed ? "enable" : "lock"} />
              <span>{d.assignment.closed ? t("assign.reopen") : t("assign.close")}</span>
            </button>
            {!confirmDelete && !answered && (
              <button type="button" className="ds-btn ds-btn-text ds-btn-sm" aria-expanded={false} onClick={() => setConfirmDelete(true)}>
                <Icon name="trash" />
                <span>{t("assign.delete")}</span>
              </button>
            )}
          </div>
          <p className="ds-hint">{answered ? t("assign.deleteAnswered") : t("assign.closeHint")}</p>
          {confirmDelete && !answered && (
            <InlineConfirm
              question={t("assign.delete.question", { title: d.assignment.title })}
              action={t("assign.delete")}
              busy={del.isPending}
              error=""
              onConfirm={() => del.mutate()}
              onCancel={() => setConfirmDelete(false)}
            />
          )}
          {error && (
            <p role="alert" className="cls-error" ref={errorRef} tabIndex={-1}>
              {error}
            </p>
          )}
          <p className="ds-hint">{t("assign.teacherSees")}</p>
          {members.length === 0 ? (
            <EmptyState compact icon="users" title={t("assign.noMembers.title")} body={t("assign.noMembers")} />
          ) : (
            <div className="cls-scroll">
              <table className="adm-table cls-table hw-table" aria-labelledby="hw-detail-title">
                <thead>
                  <tr>
                    <th scope="col">{t("teacher.col.learner")}</th>
                    <th scope="col">{t("assign.col.status")}</th>
                    <th scope="col" className="adm-num">
                      {t("assign.col.done")}
                    </th>
                    {d.items.map((it) => (
                      <th key={it.position} scope="col" className="adm-num" title={it.prompt}>
                        {isWords ? it.prompt : t("assign.col.q", { n: it.position + 1 })}
                      </th>
                    ))}
                    <th scope="col">{t("assign.col.last")}</th>
                  </tr>
                </thead>
                <tbody>
                  {members.map((m) => {
                    const byPos = new Map(m.results.map((r) => [r.position, r]));
                    const waiting = m.status === "consent";
                    return (
                      <tr key={m.userId}>
                        <th scope="row" className="cls-email">
                          {m.email}
                        </th>
                        <td data-label={t("assign.col.status")}>
                          <span>
                            <StatusChip status={m.status} done={m.done} total={d.items.length} />
                          </span>
                        </td>
                        <td data-label={t("assign.col.done")} className="adm-num">
                          {waiting ? t("classes.none") : `${m.done}/${d.items.length}`}
                        </td>
                        {d.items.map((it) => (
                          <td key={it.position} data-label={isWords ? it.prompt : t("assign.col.q", { n: it.position + 1 })} className="adm-num">
                            {waiting ? <span className="cls-sub">{t("classes.none")}</span> : <ResultCell r={byPos.get(it.position)} word={isWords} />}
                          </td>
                        ))}
                        <td data-label={t("assign.col.last")} className="adm-date">
                          {m.lastAt ? new Date(m.lastAt).toLocaleString(locale, { weekday: "short", hour: "2-digit", minute: "2-digit", day: "2-digit", month: "2-digit" }) : t("classes.none")}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
                <tfoot>
                  <tr>
                    <th scope="row">{t("assign.average")}</th>
                    <td />
                    <td />
                    {d.averages.map((a) => (
                      <td key={a.position} data-label={isWords ? d.items[a.position]?.prompt : t("assign.col.q", { n: a.position + 1 })} className="adm-num">
                        {isWords ? (a.score ?? t("classes.none")) : (bandLabel(a.band) ?? t("classes.none"))}
                      </td>
                    ))}
                    <td />
                  </tr>
                </tfoot>
              </table>
            </div>
          )}
          {members.some((m) => m.status === "consent") && <p className="ds-hint">{t("assign.consentHint")}</p>}
          <details className="hw-items">
            <summary>{t("assign.items", { n: d.items.length })}</summary>
            <ol className="hw-questions">
              {d.items.map((it) => (
                <li key={it.position}>
                  {it.prompt}
                  {it.points.length > 0 && <span className="cls-sub"> {t("assign.youShouldSay")} {it.points.join("; ")}.</span>}
                </li>
              ))}
            </ol>
          </details>
        </>
      )}
    </section>
  );
}

// ---- the tab ----

function AssignmentRow({ a, onOpen, focus }: { a: AssignmentSummary; onOpen: () => void; focus: boolean }) {
  const { t } = useI18n();
  const dueText = useDueText();
  const zalo = useZalo();
  const ref = useRef<HTMLButtonElement>(null);
  // Back from the assignment: focus goes to its row (F8).
  useEffect(() => {
    if (focus) ref.current?.focus();
  }, [focus]);
  return (
    <li>
      <div className="cls-list-main">
        <button ref={ref} type="button" className="ds-btn ds-btn-text hw-row-title" onClick={onOpen} aria-label={t("assign.openLabel", { title: a.title })}>
          <span className="cls-sub">{t(KIND_LABEL[a.kind])}</span>
          <span>{a.title}</span>
        </button>
        <span className="cls-meta">
          <span>{t("assign.due", { date: dueText(a.dueAt) })}</span>
          {a.closed && <span className="adm-chip">{t("assign.closed")}</span>}
        </span>
        <span className="cls-meta">
          <span>{t("assign.counts", { done: a.done + a.late, total: a.members })}</span>
          {a.late > 0 && <span>{t("assign.countsLate", { n: a.late })}</span>}
          {a.avgBand != null && <span>{t("assign.avgBand", { band: bandLabel(a.avgBand)! })}</span>}
          {a.consented < a.members && <span>{t("assign.countsConsent", { n: a.members - a.consented })}</span>}
        </span>
      </div>
      <div className="cls-actions">
        <button type="button" className="ds-btn ds-btn-outline ds-btn-sm" onClick={onOpen}>
          <Icon name="eye" />
          <span>{t("assign.view")}</span>
        </button>
        <CopyBtn value={zalo(a)} label={t("assign.copyZalo")} />
      </div>
    </li>
  );
}

export function ClassHomework({ cls }: { cls: TeacherClass }) {
  const { t } = useI18n();
  const zalo = useZalo();
  const q = useQuery({ queryKey: queryKeys.teacherAssignments(cls.id), queryFn: () => homeworkApi.list(cls.id) });
  const view = queryView(q);
  const [creating, setCreating] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const [created, setCreated] = useState<AssignmentDetail | null>(null);
  // Focus after a view change (F8): the row we came back from, or the "Give homework" button.
  const [returnTo, setReturnTo] = useState<string | null>(null);
  const ctaRef = useRef<HTMLButtonElement>(null);
  const listTitleRef = useRef<HTMLHeadingElement>(null);
  const [focusCta, setFocusCta] = useState(false);
  useEffect(() => {
    if (focusCta && !creating) {
      // No "Give homework" in an archived class: the list heading instead.
      (ctaRef.current ?? listTitleRef.current)?.focus();
      setFocusCta(false);
    }
  }, [focusCta, creating, open]);
  const list = q.data?.assignments ?? [];
  if (open)
    return (
      <AssignmentView
        cls={cls}
        id={open}
        onBack={() => {
          setReturnTo(open);
          setOpen(null);
        }}
        onDeleted={() => {
          setReturnTo(null);
          setOpen(null);
          setFocusCta(true);
        }}
      />
    );
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "var(--ds-page-gap)" }}>
      {creating ? (
        <CreateAssignment
          cls={cls}
          members={q.data?.members ?? cls.memberCount}
          onCancel={() => {
            setCreating(false);
            setFocusCta(true);
          }}
          onDone={(d) => {
            setCreating(false);
            setCreated(d);
            setFocusCta(true);
          }}
        />
      ) : null}
      <section className="ds-card ds-section" aria-labelledby="hw-list-title">
        <div className="ds-section-head">
          <h3 id="hw-list-title" ref={listTitleRef} tabIndex={-1} className="ds-section-title">
            {t("assign.title")}
          </h3>
          {!creating && !cls.archived && (
            <button ref={ctaRef} type="button" className="ds-btn ds-btn-sm" onClick={() => setCreating(true)}>
              <Icon name="pen" />
              <span>{t("assign.cta")}</span>
            </button>
          )}
        </div>
        {cls.archived && <p className="ds-hint">{t("assign.archived")}</p>}
        {q.data?.pool && <PoolLine pool={q.data.pool} />}
        {created && (
          <div className="hw-created" role="status">
            <span>
              <Icon name="check" /> {t("assign.created", { n: q.data?.members ?? cls.memberCount })}
            </span>
            <CopyBtn value={zalo(created.assignment)} label={t("assign.copyZalo")} />
          </div>
        )}
        {view.loading && (
          <Loading>
            <SkeletonRows rows={3} />
          </Loading>
        )}
        {view.failed && <ErrorState message={t("assign.list.err")} onRetry={() => void q.refetch()} retrying={view.retrying} />}
        {q.data && list.length === 0 && <EmptyState compact icon="notebook" title={t("assign.empty.title")} body={cls.memberCount === 0 ? t("assign.noMembers") : t("assign.empty")} />}
        {list.length > 0 && (
          <ul className="cls-list">
            {list.map((a) => (
              <AssignmentRow key={a.id} a={a} focus={returnTo === a.id} onOpen={() => setOpen(a.id)} />
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
