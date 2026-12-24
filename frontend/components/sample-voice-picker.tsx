"use client";

import { useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Icon } from "@/components/icon";
import { meQuery } from "@/lib/auth-api";
import { useI18n } from "@/lib/i18n";
import {
  NO_VOICE_SAVE,
  SAMPLE_VOICES,
  chooseVoice,
  nextVoiceIndex,
  previewText,
  sampleVoiceOf,
  shownVoice,
  ttsVoiceParam,
  voiceSaveDone,
  type SampleVoice,
  type VoiceSave,
} from "@/lib/sample-voice";
import { useSessionStore, type SessionUser } from "@/lib/session-store";
import { saveSampleVoice } from "@/lib/settings-api";
import { speakNatural } from "@/lib/text-to-speech";

/**
 * Settings: the voice that reads sample sentences (saved on the server). A radio group with
 * roving focus (arrow keys, Home, End); each voice has its own preview button next to it.
 */
export function SampleVoicePicker() {
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const me = useQuery(meQuery);
  const setUser = useSessionStore((s) => s.setUser);
  // One PUT at a time; the newest choice waits and is sent next (the latest wins). The ref is
  // the live value for the async save loop; the state renders it.
  const [save, setSave] = useState<VoiceSave>(NO_VOICE_SAVE);
  const saveRef = useRef<VoiceSave>(NO_VOICE_SAVE);
  const [status, setStatus] = useState<{ ok: boolean; name: string } | null>(null);
  const [previewing, setPreviewing] = useState<string | null>(null);
  const radios = useRef<(HTMLButtonElement | null)[]>([]);

  const voice = sampleVoiceOf(me.data?.sampleVoice);
  const shown = shownVoice(save, voice);
  const ready = !!me.data;

  /** The voice the server has now (read live: the closure's `voice` is old after a save). */
  function savedVoice(): string {
    return sampleVoiceOf(queryClient.getQueryData<SessionUser>(meQuery.queryKey)?.sampleVoice);
  }

  function apply(next: VoiceSave) {
    saveRef.current = next;
    setSave(next);
  }

  function choose(v: SampleVoice) {
    const r = chooseVoice(saveRef.current, v.id, savedVoice());
    apply(r.next);
    setStatus(null);
    if (r.start) void send(r.start);
  }

  async function send(id: string) {
    let ok = false;
    try {
      const saved = await saveSampleVoice(id);
      const next = queryClient.setQueryData<SessionUser>(meQuery.queryKey, (old) => (old ? { ...old, sampleVoice: saved } : old));
      if (next) setUser(next);
      ok = true;
    } catch {
      // the saved voice stays; a voice picked meanwhile is still sent below
    }
    const r = voiceSaveDone(saveRef.current, savedVoice());
    apply(r.next);
    if (r.start) {
      void send(r.start);
      return;
    }
    setStatus({ ok, name: SAMPLE_VOICES.find((v) => v.id === id)?.name ?? id });
    if (!ok) {
      // The checked radio went back to the saved voice: move the focus there too, so the focus,
      // the checked radio and tabIndex 0 agree.
      const back = radios.current[SAMPLE_VOICES.findIndex((v) => v.id === shownVoice(r.next, savedVoice()))];
      if (back && radios.current.some((el) => el != null && el === document.activeElement)) back.focus();
    }
  }

  function onKeyDown(e: React.KeyboardEvent, index: number) {
    const to = nextVoiceIndex(index, e.key);
    if (to == null) return;
    e.preventDefault();
    radios.current[to]?.focus();
    choose(SAMPLE_VOICES[to]);
  }

  async function preview(v: SampleVoice) {
    setPreviewing(v.id);
    try {
      // The same ?voice= as speakNatural (none for Ava), so the browser keeps one clip per voice.
      await speakNatural(previewText(v), { voice: ttsVoiceParam(v.id) });
    } finally {
      setPreviewing((p) => (p === v.id ? null : p));
    }
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      <div role="radiogroup" aria-label={t("settings.voice.label")} style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 150px), 1fr))", gap: 8 }}>
        {SAMPLE_VOICES.map((v, i) => {
          const checked = v.id === shown;
          const meta = t(`settings.voice.${v.accent}.${v.gender}`);
          return (
            <div
              key={v.id}
              style={{
                display: "flex",
                alignItems: "center",
                gap: 4,
                padding: 4,
                borderRadius: "var(--ds-radius-lg)",
                border: `2px solid ${checked ? "var(--ds-primary)" : "var(--ds-border)"}`,
                background: checked ? "var(--ds-surface)" : "var(--ds-surface-muted)",
              }}
            >
              <button
                ref={(el) => {
                  radios.current[i] = el;
                }}
                type="button"
                role="radio"
                aria-checked={checked}
                tabIndex={checked ? 0 : -1}
                disabled={!ready}
                onClick={() => choose(v)}
                onKeyDown={(e) => onKeyDown(e, i)}
                style={{
                  flex: 1,
                  minWidth: 0,
                  minHeight: 44,
                  display: "flex",
                  flexDirection: "column",
                  alignItems: "flex-start",
                  justifyContent: "center",
                  padding: "4px 8px",
                  border: "none",
                  borderRadius: "var(--ds-radius-md)",
                  background: "transparent",
                  cursor: ready ? "pointer" : "default",
                  fontFamily: "var(--font-sans)",
                  textAlign: "left",
                  color: "var(--ds-text)",
                }}
              >
                <span style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: "var(--text-sm)", fontWeight: 700, color: checked ? "var(--ds-primary)" : "var(--ds-text)" }}>
                  {v.name}
                  {checked && <Icon name="check" size="sm" />}
                </span>
                <span style={{ fontSize: "var(--text-xs)", color: "var(--ds-text-muted)" }}>{meta}</span>
              </button>
              <button
                type="button"
                className="ls-round"
                onClick={() => void preview(v)}
                aria-label={t("settings.voice.preview", { name: v.name })}
                title={t("settings.voice.preview", { name: v.name })}
                aria-busy={previewing === v.id}
                style={{ flex: "none" }}
              >
                <Icon name={previewing === v.id ? "loading" : "listen"} size="md" />
              </button>
            </div>
          );
        })}
      </div>
      <p style={{ margin: 0, fontSize: "var(--text-xs)", color: "var(--ds-text-muted)", lineHeight: 1.5 }}>{t("settings.voice.what")}</p>
      <div role="status" aria-live="polite" style={{ fontSize: "var(--text-xs)", minHeight: "1.5em", color: status && !status.ok ? "var(--ds-danger)" : "var(--ds-success)" }}>
        {status ? (status.ok ? t("settings.voice.saved", { name: status.name }) : t("settings.voice.failed")) : ""}
      </div>
    </div>
  );
}
