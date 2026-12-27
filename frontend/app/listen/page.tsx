"use client";

import { useEffect, useId, useRef, useState } from "react";
import Link from "next/link";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { queryKeys } from "@/lib/query-keys";
import { AppShell } from "@/components/app-shell";
import { Icon } from "@/components/icon";
import { useI18n } from "@/lib/i18n";
import { useTabs } from "@/lib/use-tabs";
import { NARROW_PHONE_QUERY, useMediaQuery } from "@/lib/use-media-query";
import { goalsQuery } from "@/lib/review-api";
import {
  AI_KINDS,
  IMPORT_KINDS,
  deleteLesson,
  generateLesson,
  importLesson,
  lessonsQuery,
  type ImportFields,
  type LessonKind,
  type LessonSource,
  type LessonSummary,
} from "@/lib/listening-api";
import { fmtTime } from "@/components/listening/lesson-audio";
import { EmptyState } from "@/components/empty-state";
import { ErrorState } from "@/components/error-state";
import { queryView } from "@/lib/query-state";
import { Loading, SkeletonCard } from "@/components/skeleton";

// Listening library (LISTEN-001): one tab per source. AI: make a lesson (kind, topic, band).
// VOA and Mine: add a lesson (audio file, audio link or YouTube link, and a transcript).

const SOURCES: LessonSource[] = ["ai", "voa", "mine"];
const TAB_KEY = "speakup.listen.tab";
const VOA_URL = "https://learningenglish.voanews.com/";
const BANDS = [4, 4.5, 5, 5.5, 6, 6.5, 7, 7.5, 8];

export default function ListenPage() {
  const { t } = useI18n();
  const [tab, setTab] = useState<LessonSource>("ai");
  useEffect(() => {
    const saved = localStorage.getItem(TAB_KEY) as LessonSource | null;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the tab is read once from the browser
    if (saved && SOURCES.includes(saved)) setTab(saved);
  }, []);
  function pick(s: LessonSource) {
    setTab(s);
    localStorage.setItem(TAB_KEY, s);
  }
  // Automatic activation: a source tab only swaps the list (cached per source).
  const tabs = useTabs({ tabs: SOURCES, selected: tab, onSelect: pick, label: t("listen.tabs") });

  return (
    <AppShell width={980}>
      <div className="fade" style={{ maxWidth: 980, display: "flex", flexDirection: "column", gap: 18 }}>
        <div style={{ display: "flex", justifyContent: "safe center", minWidth: 0 }}>
          <div {...tabs.listProps} className="ls-seg">
            {SOURCES.map((s) => (
              <button key={s} {...tabs.tabProps(s)} onClick={() => pick(s)}>
                <Icon name={s === "ai" ? "ai" : s === "voa" ? "headphones" : "upload"} size="sm" />
                {t(`listen.tab.${s}`)}
              </button>
            ))}
          </div>
        </div>
        <div {...tabs.panelProps} style={{ display: "flex", flexDirection: "column", gap: 18 }}>
          <p style={{ margin: 0, color: "var(--ds-text-muted)", textAlign: "center" }}>{t(`listen.tabHint.${tab}`)}</p>
          <Library key={tab} source={tab} />
        </div>
      </div>
    </AppShell>
  );
}

function Library({ source }: { source: LessonSource }) {
  const { t } = useI18n();
  const qc = useQueryClient();
  const q = useQuery({
    ...lessonsQuery(source),
    // Poll while an AI lesson is being made.
    refetchInterval: (query) => (query.state.data?.lessons.some((l) => l.status === "pending") ? 5000 : false),
  });
  const lessons = q.data?.lessons ?? [];
  const view = queryView(q);
  const gridRef = useRef<HTMLDivElement>(null);
  const headId = `ls-lessons-${source}`;
  const formId = useId();
  // Only one delete question open at a time.
  const [asking, setAsking] = useState<string | null>(null);
  // Said politely after a delete (the card, and the focus that was in it, are gone).
  const [status, setStatus] = useState("");
  // Phones: a returning learner usually wants to continue a lesson, so when there are lessons
  // the "New listening lesson" form folds behind a button (a disclosure) and the lessons come
  // right after it. No lessons yet: the form is open, as on wide screens. While the list loads on
  // a phone the form is hidden, so it doesn't appear and then fold away. There is ONE form: the
  // media query only shows / hides it, so a half-typed topic survives a resize or a new lesson.
  const phone = useMediaQuery(NARROW_PHONE_QUERY);
  const fold = source === "ai" && phone && lessons.length > 0;
  const waitForList = source === "ai" && phone && view.loading;
  const [formOpen, setFormOpen] = useState(false);
  const [focusLesson, setFocusLesson] = useState<string | null>(null);

  const setLessons = (fn: (ls: LessonSummary[]) => LessonSummary[]) =>
    qc.setQueryData<{ lessons: LessonSummary[]; canGenerate: boolean }>(queryKeys.lessonsBySource(source), (old) => (old ? { ...old, lessons: fn(old.lessons) } : old));

  async function remove(l: LessonSummary) {
    // Was the focus in this card (its Delete button)? The card unmounts after the update below.
    const focusInCard = !!document.getElementById(`lesson-${l.id}`)?.contains(document.activeElement);
    await deleteLesson(l.id); // a failure is shown in the card
    // Gone on the server: take it out of the list now, so a failing refetch can't leave the card
    // stuck on "Deleting…".
    setLessons((ls) => ls.filter((x) => x.id !== l.id));
    // Only close this card's question: another card's question opened meanwhile stays open.
    setAsking((a) => (a === l.id ? null : a));
    setStatus(t("listen.deleted", { title: l.title }));
    // Move focus only if it was in the deleted card (another card's open question keeps it).
    if (focusInCard) gridRef.current?.focus();
    void qc.invalidateQueries({ queryKey: queryKeys.lessonsBySource(source) });
  }

  function created(l: LessonSummary) {
    setStatus("");
    setLessons((ls) => (ls.some((x) => x.id === l.id) ? ls : [l, ...ls]));
    // On a phone the first lesson folds the form away (and the focused button with it): move
    // the focus to the new lesson.
    if (phone && !formOpen) setFocusLesson(l.id);
  }

  useEffect(() => {
    if (!focusLesson) return;
    document.getElementById(`lesson-${focusLesson}`)?.focus();
    // eslint-disable-next-line react-hooks/set-state-in-effect -- one-shot: the card is now in the DOM
    setFocusLesson(null);
  }, [focusLesson, q.data]);

  return (
    <>
      {source !== "ai" ? (
        <ImportForm source={source} />
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          {fold && (
            <button type="button" className="ds-btn ds-btn-outline" aria-expanded={formOpen} aria-controls={formId} onClick={() => setFormOpen((o) => !o)}>
              <Icon name="ai" />
              <span style={{ flex: 1, textAlign: "left" }}>{t("listen.new.title")}</span>
              <Icon name={formOpen ? "chevronUp" : "chevronDown"} />
            </button>
          )}
          <div id={formId} hidden={waitForList || (fold && !formOpen)}>
            <NewLessonForm canGenerate={q.data?.canGenerate ?? true} titled={!fold} onCreated={created} />
          </div>
        </div>
      )}
      {view.failed && (
        <div className="ds-card">
          <ErrorState message={t("listen.err.load")} onRetry={() => void q.refetch()} retrying={view.retrying} />
        </div>
      )}
      {view.loading && (
        <Loading className="ls-grid">
          {[0, 1, 2].map((i) => (
            <SkeletonCard key={i} lines={2} height={150} />
          ))}
        </Loading>
      )}
      {/* Always in the DOM (a live region must exist before its text changes); seen already:
          the card disappears, so it is for screen readers only. */}
      <p role="status" className="ds-sr-only">
        {status}
      </p>
      {q.data && lessons.length === 0 && <EmptyState compact icon="headphones" title={t(`listen.empty.${source}`)} />}
      {q.data && (
        <h2 id={headId} className="ds-sr-only">
          {t("listen.lessons")}
        </h2>
      )}
      {/* tabIndex -1: after a delete the focus lands here (the card it was in is gone). */}
      <div ref={gridRef} className="ls-grid" tabIndex={-1} role="region" aria-labelledby={q.data ? headId : undefined}>
        {lessons.map((l) => (
          <LessonCard
            key={l.id}
            l={l}
            confirming={asking === l.id}
            onAsk={() => {
              setStatus("");
              setAsking(l.id);
            }}
            onClose={() => setAsking(null)}
            onDelete={() => remove(l)}
          />
        ))}
      </div>
    </>
  );
}

function LessonCard({
  l,
  confirming,
  onAsk,
  onClose,
  onDelete,
}: {
  l: LessonSummary;
  confirming: boolean;
  onAsk: () => void;
  onClose: () => void;
  onDelete: () => Promise<void>;
}) {
  const { t } = useI18n();
  // A lesson that is still being made can't be deleted (its "Making…" chip must stay visible).
  const canDelete = l.canDelete && l.status !== "pending";
  // Delete asks first, inside the card (no browser confirm): focus goes to Cancel; Cancel or
  // Escape closes it and puts the focus back on the delete button. Opening another card's
  // question closes this one without moving the focus.
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const deleteRef = useRef<HTMLButtonElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const backToDelete = useRef(false);
  const textId = useId();

  useEffect(() => {
    if (confirming) {
      cancelRef.current?.focus();
    } else if (backToDelete.current) {
      backToDelete.current = false;
      deleteRef.current?.focus();
    }
  }, [confirming]);

  function cancel() {
    if (busy) return;
    backToDelete.current = true;
    onClose();
  }

  // aria-disabled, not disabled, while it works: a disabled button drops the keyboard focus.
  async function confirm() {
    if (busy) return;
    setBusy(true);
    setFailed(false);
    try {
      await onDelete();
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }

  const body = (
    <>
      {/* The chip row keeps room on the right for the round delete button, so it never covers a chip. */}
      <div style={{ display: "flex", gap: 6, flexWrap: "wrap", paddingRight: canDelete ? 48 : 0 }}>
        <span className="ls-tag" data-tone="accent">
          {t(`listen.kind.${l.kind}`)}
        </span>
        {l.band > 0 && <span className="ls-tag">Band {l.band.toFixed(1)}</span>}
        {l.status === "pending" && (
          <span className="ls-tag" data-tone="warn">
            <Icon name="loading" size="sm" spin /> {t("listen.status.pending")}
          </span>
        )}
        {l.status === "failed" && (
          <span className="ls-tag" data-tone="bad">
            {t("listen.status.failed")}
          </span>
        )}
      </div>
      <h3 style={{ margin: 0, font: "700 var(--text-lg)/1.3 var(--font-display)" }}>{l.title}</h3>
      <div className="ls-meta">
        {l.durationSec > 0 && <span>{fmtTime(l.durationSec)}</span>}
        {l.lines > 0 && <span>{t("listen.lines", { n: l.lines })}</span>}
        {l.progress?.listenedAt && <span>{t("listen.listened")}</span>}
        {l.progress?.dictationBest != null && <span>{t("listen.best", { n: Math.round(l.progress.dictationBest) })}</span>}
      </div>
      {l.status === "failed" && <div style={{ fontSize: "var(--text-sm)", color: "var(--ds-danger)" }}>{t("listen.err.failedLesson", { error: l.error })}</div>}
      {l.credit && <div style={{ fontSize: "var(--text-sm)", color: "var(--ds-text-muted)" }}>{t("listen.credit", { credit: l.credit })}</div>}
    </>
  );
  const cardId = `lesson-${l.id}`;
  return (
    <div style={{ position: "relative" }}>
      {confirming ? (
        // While asking, the card is not a link (a click on it must not open the lesson).
        <div id={cardId} tabIndex={-1} className="ds-card ls-lesson">
          {body}
          <div
            role="group"
            aria-labelledby={textId}
            className="ls-confirm"
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                cancel();
              }
            }}
          >
            <p id={textId} style={{ margin: 0, fontWeight: 700 }}>
              {t("listen.confirmDelete", { title: l.title })}
            </p>
            {failed && (
              <p role="alert" style={{ margin: 0, fontSize: "var(--text-sm)", color: "var(--ds-danger)" }}>
                {t("listen.err.delete")}
              </p>
            )}
            <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
              <button ref={cancelRef} type="button" className="ds-btn ds-btn-outline ds-btn-sm" onClick={cancel} aria-disabled={busy || undefined}>
                {t("common.cancel")}
              </button>
              <button type="button" className="ds-btn ds-btn-danger ds-btn-sm" onClick={() => void confirm()} aria-disabled={busy || undefined}>
                <Icon name={busy ? "loading" : "trash"} spin={busy} />
                <span>{busy ? t("listen.deleting") : t("listen.deleteYes")}</span>
              </button>
            </div>
          </div>
        </div>
      ) : l.status === "ready" ? (
        <Link id={cardId} href={`/listen/${l.id}`} className="ds-card ls-lesson" aria-label={`${t("listen.open")}: ${l.title}`}>
          {body}
        </Link>
      ) : (
        <div id={cardId} tabIndex={-1} className="ds-card ls-lesson">
          {body}
        </div>
      )}
      {canDelete && !confirming && (
        <button
          ref={deleteRef}
          type="button"
          className="ls-round"
          onClick={() => {
            setFailed(false);
            onAsk();
          }}
          aria-label={t("listen.delete")}
          title={t("listen.delete")}
          style={{ position: "absolute", top: 10, right: 10 }}
        >
          <Icon name="trash" size="sm" />
        </button>
      )}
    </div>
  );
}

function NewLessonForm({ canGenerate, titled = true, onCreated }: { canGenerate: boolean; titled?: boolean; onCreated?: (l: LessonSummary) => void }) {
  const { t } = useI18n();
  const qc = useQueryClient();
  const goals = useQuery(goalsQuery);
  const [kind, setKind] = useState<LessonKind>("podcast");
  const [topic, setTopic] = useState("");
  const [band, setBand] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const myBand = band ?? Math.min(8, Math.max(4, Math.round((goals.data?.currentBand ?? 5.5) * 2) / 2));

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErr("");
    try {
      const lesson = await generateLesson(kind, topic, myBand);
      setTopic("");
      onCreated?.(lesson);
      void qc.invalidateQueries({ queryKey: queryKeys.lessonsBySource("ai") });
    } catch (e) {
      setErr(e instanceof Error ? e.message : t("listen.err.generate"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form
      className="ds-card"
      onSubmit={submit}
      aria-label={titled ? undefined : t("listen.new.title")}
      style={{ padding: "var(--ds-card-pad)", display: "flex", flexDirection: "column", gap: 14 }}
    >
      {/* Folded on a phone, the disclosure button above already shows the title. */}
      {titled && <h2 className="ds-section-title">{t("listen.new.title")}</h2>}
      <div role="radiogroup" aria-label={t("listen.new.kind")} style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        {AI_KINDS.map((k) => (
          <button key={k} type="button" role="radio" aria-checked={kind === k} className="ls-chip" onClick={() => setKind(k)}>
            {t(`listen.kind.${k}`)}
          </button>
        ))}
      </div>
      <div style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr) auto", gap: 12, alignItems: "end" }}>
        <label className="ls-field">
          {t("listen.new.topic")}
          <input className="ds-input" value={topic} onChange={(e) => setTopic(e.target.value)} placeholder={t("listen.new.topicPh")} maxLength={80} />
        </label>
        <label className="ls-field">
          {t("listen.new.band")}
          <select className="ls-select" value={myBand} onChange={(e) => setBand(Number(e.target.value))}>
            {BANDS.map((b) => (
              <option key={b} value={b}>
                {b.toFixed(1)}
              </option>
            ))}
          </select>
        </label>
      </div>
      <div style={{ display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap" }}>
        <button type="submit" className="ds-btn" disabled={busy || !canGenerate}>
          <Icon name={busy ? "loading" : "ai"} spin={busy} />
          <span>{busy ? t("listen.new.making") : t("listen.new.submit")}</span>
        </button>
        <span style={{ fontSize: "var(--text-sm)", color: "var(--ds-text-muted)", flex: 1, minWidth: 200 }}>{canGenerate ? t("listen.new.hint") : t("listen.new.off")}</span>
      </div>
      {err && <div style={{ color: "var(--ds-danger)", fontSize: "var(--text-sm)" }}>{err}</div>}
    </form>
  );
}

const EMPTY = (source: "voa" | "mine"): ImportFields => ({
  source,
  kind: source === "voa" ? "news" : "other",
  title: "",
  transcript: "",
  audioUrl: "",
  videoUrl: "",
  sourceUrl: "",
  file: null,
});

function ImportForm({ source }: { source: "voa" | "mine" }) {
  const { t } = useI18n();
  const qc = useQueryClient();
  const [f, setF] = useState<ImportFields>(EMPTY(source));
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const set = <K extends keyof ImportFields>(k: K, v: ImportFields[K]) => setF((x) => ({ ...x, [k]: v }));

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!f.file && !f.audioUrl.trim() && !f.videoUrl.trim()) {
      setErr(t("listen.add.needAudio"));
      return;
    }
    setBusy(true);
    setErr("");
    try {
      await importLesson(f);
      setF(EMPTY(source));
      setOpen(false);
      void qc.invalidateQueries({ queryKey: queryKeys.lessonsBySource(source) });
    } catch (e) {
      setErr(e instanceof Error ? e.message : t("listen.err.import"));
    } finally {
      setBusy(false);
    }
  }

  if (!open) {
    return (
      <div className="ds-card" style={{ padding: "var(--ds-card-pad)", display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap" }}>
        <button type="button" className="ds-btn" onClick={() => setOpen(true)}>
          <Icon name="upload" />
          <span>{t("listen.add.title")}</span>
        </button>
        {source === "voa" && (
          <a className="ds-btn ds-btn-outline" href={VOA_URL} target="_blank" rel="noopener noreferrer">
            <Icon name="externalLink" />
            <span>{t("listen.add.voaOpen")}</span>
          </a>
        )}
        <span style={{ fontSize: "var(--text-sm)", color: "var(--ds-text-muted)", flex: 1, minWidth: 200 }}>{t(source === "voa" ? "listen.add.voaNote" : "listen.add.mineNote")}</span>
      </div>
    );
  }

  return (
    <form className="ds-card" onSubmit={submit} style={{ padding: "var(--ds-card-pad)", display: "flex", flexDirection: "column", gap: 14 }}>
      <div style={{ display: "flex", justifyContent: "space-between", gap: 10, alignItems: "center" }}>
        <h2 className="ds-section-title">{t("listen.add.title")}</h2>
        <button type="button" className="ls-round" onClick={() => setOpen(false)} aria-label={t("common.close")}>
          <Icon name="close" />
        </button>
      </div>
      {source === "voa" && <p style={{ margin: 0, fontSize: "var(--text-sm)", color: "var(--ds-text-muted)" }}>{t("listen.add.voaSteps")}</p>}
      <div style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr) auto", gap: 12, alignItems: "end" }}>
        <label className="ls-field">
          {t("listen.add.titleField")}
          <input className="ds-input" required value={f.title} onChange={(e) => set("title", e.target.value)} maxLength={120} />
        </label>
        <label className="ls-field">
          {t("listen.add.kind")}
          <select className="ls-select" value={f.kind} onChange={(e) => set("kind", e.target.value as LessonKind)}>
            {IMPORT_KINDS.map((k) => (
              <option key={k} value={k}>
                {t(`listen.kind.${k}`)}
              </option>
            ))}
          </select>
        </label>
      </div>
      <label className="ls-field">
        {t("listen.add.file")}
        <input className="ds-input" type="file" accept=".mp3,.m4a,.wav,.ogg,.webm,.aac,audio/*" onChange={(e) => set("file", e.target.files?.[0] ?? null)} />
      </label>
      <label className="ls-field">
        {t("listen.add.audioUrl")}
        <input className="ds-input" type="url" inputMode="url" value={f.audioUrl} onChange={(e) => set("audioUrl", e.target.value)} placeholder="https://…/story.mp3" />
      </label>
      {source === "mine" && (
        <label className="ls-field">
          {t("listen.add.videoUrl")}
          <input className="ds-input" type="url" inputMode="url" value={f.videoUrl} onChange={(e) => set("videoUrl", e.target.value)} placeholder="https://www.youtube.com/watch?v=…" />
        </label>
      )}
      <label className="ls-field">
        {t("listen.add.sourceUrl")}
        <input className="ds-input" type="url" inputMode="url" value={f.sourceUrl} onChange={(e) => set("sourceUrl", e.target.value)} placeholder={source === "voa" ? "https://learningenglish.voanews.com/a/…" : "https://…"} />
      </label>
      <label className="ls-field">
        {t("listen.add.transcript")}
        <textarea className="ls-textarea" value={f.transcript} onChange={(e) => set("transcript", e.target.value)} maxLength={20000} />
        <span style={{ fontWeight: 400, color: "var(--ds-text-muted)" }}>{t("listen.add.transcriptHint")}</span>
      </label>
      <div style={{ display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap" }}>
        <button type="submit" className="ds-btn" disabled={busy}>
          <Icon name={busy ? "loading" : "upload"} spin={busy} />
          <span>{busy ? t("listen.add.adding") : t("listen.add.submit")}</span>
        </button>
        {err && <span style={{ color: "var(--ds-danger)", fontSize: "var(--text-sm)" }}>{err}</span>}
      </div>
    </form>
  );
}
