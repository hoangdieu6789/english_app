"use client";

import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { ChunkedText } from "@/components/chunked-text";
import { useI18n } from "@/lib/i18n";
import { saveToNotebook } from "@/lib/listening-api";
import { fetchSampleAnswer, improveAnswer, type ImprovedAnswer, type SampleAnswer } from "@/lib/pronunciation-api";
import { speakEnglish } from "@/lib/text-to-speech";
import { Icon } from "@/components/icon";

// The notebook keeps words and short phrases (backend NormalizeSaved: up to 6 words, 60 letters,
// only letters, digits, spaces and ' ’ - , . inside). Phrases it would reject get no button.
const MAX_SAVE_WORDS = 6;
const MAX_SAVE_CHARS = 60;

function canSave(phrase: string): boolean {
  const s = phrase.trim().replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");
  return s !== "" && s.length <= MAX_SAVE_CHARS && s.split(/\s+/).length <= MAX_SAVE_WORDS && /^[\p{L}\p{N} '’\-,.]+$/u.test(s);
}

function Listen({ text }: { text: string }) {
  const { t } = useI18n();
  return (
    <button className="ds-btn ds-btn-outline ds-btn-sm" onClick={() => speakEnglish(text)}>
      <Icon name="listen" />
      <span>{t("common.listen")}</span>
    </button>
  );
}

/** The sentence of `text` that contains `phrase` (the context saved with it), else "". */
function sentenceWith(text: string, phrase: string): string {
  const norm = (s: string) => s.toLowerCase().replace(/’/g, "'");
  const p = norm(phrase).replace(/[.…]+$/, "").trim();
  return text.split(/(?<=[.!?])\s+/).find((s) => norm(s).includes(p)) ?? "";
}

/** "Save to notebook" for a useful phrase of a model answer. */
function SavePhrase({ phrase, context }: { phrase: string; context: string }) {
  const { t } = useI18n();
  const qc = useQueryClient();
  const [state, setState] = useState<"idle" | "saving" | "saved" | "failed">("idle");
  if (!canSave(phrase)) return null;

  async function save() {
    setState("saving");
    try {
      await saveToNotebook(phrase, context);
      setState("saved");
      void qc.invalidateQueries({ queryKey: ["notebook"] });
      void qc.invalidateQueries({ queryKey: ["review"] });
    } catch {
      setState("failed");
    }
  }

  return (
    <button
      type="button"
      className="ds-btn ds-btn-text ds-btn-sm"
      onClick={save}
      disabled={state === "saving" || state === "saved"}
      aria-label={`${t("chunk.save")}: ${phrase}`}
    >
      <Icon name={state === "saved" ? "check" : state === "saving" ? "loading" : "bookmark"} spin={state === "saving"} />
      <span>{state === "saved" ? t("chunk.saved") : state === "failed" ? t("chunk.saveFailed") : t("chunk.save")}</span>
    </button>
  );
}

/** A model answer to the question at the learner's target band (cached on the server). */
export function SampleAnswerBox({ taskType, question }: { taskType: string; question: string }) {
  const { lang, t } = useI18n();
  const [sample, setSample] = useState<SampleAnswer | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState(false);

  async function load() {
    setOpen(true);
    if (sample) return;
    setLoading(true);
    setError(null);
    try {
      setSample(await fetchSampleAnswer(taskType, question, lang));
    } catch (err) {
      setError(err instanceof Error ? err.message : t("coach.sampleFailed"));
    } finally {
      setLoading(false);
    }
  }

  if (!open) {
    return (
      <button className="ds-btn ds-btn-outline ds-btn-sm" onClick={load}>
        <Icon name="tip" />
        <span>{t("coach.showSample")}</span>
      </button>
    );
  }
  return (
    <div style={{ textAlign: "left", background: "var(--ds-surface-subtle)", borderRadius: "var(--ds-radius-lg)", padding: "14px 16px", display: "flex", flexDirection: "column", gap: 10 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
        <b style={{ fontSize: "var(--text-sm)" }}>{t("coach.sampleTitle")}
          {sample ? t("coach.sampleBand", { band: sample.band.toFixed(1) }) : ""}</b>
        <div style={{ display: "flex", gap: 6 }}>
          {sample && <Listen text={sample.answer} />}
          <button className="ds-btn ds-btn-outline ds-btn-sm" onClick={() => setOpen(false)}>
            {t("common.hide")}
          </button>
        </div>
      </div>
      {loading && (
        <div style={{ fontSize: "var(--text-sm)", color: "var(--ds-text-muted)" }}>
          <Icon name="loading" spin style={{ marginRight: 6 }} />
          {t("coach.sampleLoading")}
        </div>
      )}
      {error && <div style={{ fontSize: "var(--text-sm)", color: "var(--ds-danger)" }}>{error}</div>}
      {sample && (
        <>
          <ChunkedText text={sample.answer} guideLink />
          {sample.phrases.length > 0 && (
            <div style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: "var(--text-sm)" }}>
              <b style={{ fontSize: "var(--text-sm)" }}>{t("coach.phrases")}</b>
              {sample.phrases.map((p) => (
                <div key={p.phrase} style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                  <span>
                    <span style={{ fontWeight: 600, color: "var(--ds-primary)" }}>{p.phrase}</span>
                    <span style={{ color: "var(--ds-text-muted)" }}> · {p.meaning}</span>
                  </span>
                  <SavePhrase phrase={p.phrase} context={sentenceWith(sample.answer, p.phrase)} />
                </div>
              ))}
            </div>
          )}
          {sample.tips.length > 0 && (
            <ul style={{ margin: 0, paddingLeft: 18, fontSize: "var(--text-sm)", color: "var(--ds-text-secondary)", lineHeight: 1.6 }}>
              {sample.tips.map((tip) => (
                <li key={tip}>{tip}</li>
              ))}
            </ul>
          )}
          <div style={{ fontSize: "var(--text-xs)", color: "var(--ds-text-muted)" }}>{t("coach.sampleNote")}</div>
        </>
      )}
    </div>
  );
}

/** The learner's answer rewritten at their target band, with the main changes. */
export function ImprovedAnswerBox({ attemptId, initial }: { attemptId: string; initial: ImprovedAnswer | null }) {
  const { lang, t } = useI18n();
  const [improved, setImproved] = useState<ImprovedAnswer | null>(initial && initial.lang === lang ? initial : null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function load() {
    setLoading(true);
    setError(null);
    try {
      setImproved(await improveAnswer(attemptId, lang));
    } catch (err) {
      setError(err instanceof Error ? err.message : t("coach.improveFailed"));
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="ds-card" style={{ padding: 20, display: "flex", flexDirection: "column", gap: 12 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
        <div>
          <div style={{ font: "700 var(--text-base)/1.3 var(--font-display)" }}>{t("coach.improvedTitle")}</div>
          <div style={{ fontSize: "var(--text-sm)", color: "var(--ds-text-muted)", marginTop: 3 }}>
            {t("coach.improvedHint")}
          </div>
        </div>
        {!improved && (
          <button className="ds-btn ds-btn-sm" onClick={load} disabled={loading}>
            <Icon name={loading ? "loading" : "ai"} spin={loading} />
            <span>{loading ? t("coach.improving") : t("coach.improve")}</span>
          </button>
        )}
      </div>
      {error && <div style={{ fontSize: "var(--text-sm)", color: "var(--ds-danger)" }}>{error}</div>}
      {improved && (
        <>
          <div style={{ background: "var(--ds-surface-subtle)", borderRadius: "var(--ds-radius-lg)", padding: "12px 14px" }}>
            <div style={{ fontSize: "var(--text-xs)", fontWeight: 600, color: "var(--ds-text-muted)", marginBottom: 4 }}>{t("coach.band", { band: improved.band.toFixed(1) })}</div>
            <ChunkedText text={improved.improved} guideLink extra={<Listen text={improved.improved} />} />
          </div>
          {improved.changes.length > 0 && (
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              {improved.changes.map((c, i) => (
                <div key={i} style={{ fontSize: "var(--text-sm)", lineHeight: 1.6 }}>
                  {c.original && (
                    <>
                      <span style={{ textDecoration: "line-through", color: "var(--ds-danger)" }}>{c.original}</span>
                      {" → "}
                    </>
                  )}
                  <b style={{ color: "var(--ds-success)" }}>{c.improved}</b>
                  <div style={{ color: "var(--ds-text-muted)" }}>{c.reason}</div>
                </div>
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );
}
