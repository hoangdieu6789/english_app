"use client";

// The mouth-shape guide for one sound and its dialog. Heavy (guide text, diagrams): pages that
// only show a "How to say it" button load it on demand (components/sound-help-button.tsx).
import Link from "next/link";
import { useEffect, useId, useRef } from "react";
import { Icon } from "@/components/icon";
import { MouthDiagram } from "@/components/mouth-diagram";
import { useI18n } from "@/lib/i18n";
import { stopTts } from "@/lib/listening-api";
import { CONTRASTS } from "@/lib/minimal-pairs";
import { contrastsFor, guideEntry } from "@/lib/mouth-guide";
import { mouthSound } from "@/lib/mouth-shapes";
import { speakNatural, stopSpeaking } from "@/lib/text-to-speech";

const slash = (ipa: string) => `/${ipa}/`;

function Block({ title, tone, children }: { title: string; tone?: "warning" | "success"; children: React.ReactNode }) {
  return (
    <section
      style={{
        display: "flex",
        flexDirection: "column",
        gap: 6,
        padding: tone ? "12px 14px" : 0,
        borderRadius: "var(--ds-radius-lg)",
        background: tone ? `var(--ds-${tone}-bg)` : undefined,
        border: tone ? `1px solid var(--ds-${tone}-border)` : undefined,
      }}
    >
      <h3 style={{ margin: 0, font: "700 var(--text-base)/1.3 var(--font-display)", color: tone ? `var(--ds-${tone})` : "var(--ds-text)" }}>{title}</h3>
      {children}
    </section>
  );
}

/** Everything about one sound: pictures, steps, the usual mistake and fix, examples, pair drills. */
export function SoundGuide({ phoneme, headingId }: { phoneme: string; headingId?: string }) {
  const { t, lang } = useI18n();
  const sound = mouthSound(phoneme);
  const entry = guideEntry(phoneme);
  if (!sound || !entry) return null;
  const text = entry.text[lang];
  const pairs = contrastsFor(sound.phoneme, CONTRASTS);
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 18 }}>
      {headingId && (
        <h2 id={headingId} style={{ margin: 0, font: "800 var(--text-2xl)/1.2 var(--font-display)", paddingRight: 48 }}>
          {t("sounds.dialogTitle", { sound: slash(sound.ipa) })}
        </h2>
      )}
      <MouthDiagram key={sound.phoneme} sound={sound} />
      <Block title={t("sounds.steps")}>
        <ol style={{ margin: 0, paddingLeft: 24, listStyle: "decimal", display: "flex", flexDirection: "column", gap: 4, lineHeight: 1.6 }}>
          {text.steps.map((s, i) => (
            <li key={i}>{s}</li>
          ))}
        </ol>
        {text.note && (
          <p style={{ margin: 0, fontSize: "var(--text-sm)", lineHeight: 1.6, color: "var(--ds-text-secondary)" }}>
            <b>{t("sounds.note")}:</b> {text.note}
          </p>
        )}
      </Block>
      <Block title={t("sounds.mistake")} tone="warning">
        <p style={{ margin: 0, lineHeight: 1.6, color: "var(--ds-text)" }}>{text.mistake}</p>
      </Block>
      <Block title={t("sounds.fix")} tone="success">
        <p style={{ margin: 0, lineHeight: 1.6, color: "var(--ds-text)" }}>{text.fix}</p>
      </Block>
      <Block title={t("sounds.examples")}>
        <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "flex", flexWrap: "wrap", gap: 8 }}>
          {entry.examples.map((w) => (
            <li key={w} style={{ display: "inline-flex", gap: 2 }}>
              <button type="button" className="ds-btn ds-btn-outline ds-btn-sm" onClick={() => speakNatural(w)} aria-label={t("sounds.listen", { word: w })}>
                <Icon name="listen" />
                <span>{w}</span>
              </button>
              <button type="button" className="ds-btn ds-btn-text ds-btn-sm" onClick={() => speakNatural(w, { slow: true })} aria-label={t("sounds.listenSlow", { word: w })} title={t("common.listenSlow")}>
                <Icon name="listenSlow" />
              </button>
            </li>
          ))}
        </ul>
      </Block>
      {pairs.length > 0 && (
        <Block title={t("sounds.pairs")}>
          <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "flex", flexWrap: "wrap", gap: 8 }}>
            {pairs.map((c) => {
              const pair = `${slash(c.a.ipa)} – ${slash(c.b.ipa)}`;
              return (
                <li key={c.id}>
                  <Link href={`/pairs?c=${c.id}`} className="ds-btn ds-btn-outline ds-btn-sm" aria-label={t("sounds.pairLink", { pair })}>
                    <Icon name="pairs" />
                    <span>{pair}</span>
                    <span style={{ color: "var(--ds-text-muted)", fontWeight: 600 }}>{c.pairs[0].join(" / ")}</span>
                  </Link>
                </li>
              );
            })}
          </ul>
        </Block>
      )}
    </div>
  );
}

/**
 * The guide for one sound in a modal dialog (a bottom sheet on phones). Native <dialog>:
 * focus stays inside, Esc and a click outside close it, focus goes back to the opener. While it is
 * open the page behind does not scroll; closing it stops any example word still playing.
 */
export function SoundGuideDialog({ phoneme, onClose }: { phoneme: string | null; onClose: () => void }) {
  const { t } = useI18n();
  const ref = useRef<HTMLDialogElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  const headingId = "sound-guide-" + useId().replace(/[^a-zA-Z0-9_-]/g, "");

  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (phoneme && !d.open) {
      opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      d.showModal();
      d.scrollTop = 0;
    } else if (!phoneme && d.open) {
      d.close();
    }
  }, [phoneme]);

  // Scroll lock while open; on close (or when the page goes away) restore it and stop the audio.
  const isOpen = !!phoneme;
  useEffect(() => {
    if (!isOpen) return;
    const root = document.documentElement;
    const before = root.style.overflow;
    const gutter = root.style.scrollbarGutter;
    // Keep the scrollbar's space (only if there is one) so the page does not shift sideways.
    if (root.scrollHeight > root.clientHeight) root.style.scrollbarGutter = "stable";
    root.style.overflow = "hidden";
    return () => {
      root.style.overflow = before;
      root.style.scrollbarGutter = gutter;
      stopTts();
      stopSpeaking();
    };
  }, [isOpen]);

  // A click on the backdrop closes the dialog only when it started there too: a text selection
  // dragged out of the dialog, or a press that ends on the content, does not close it.
  const press = useRef({ down: false, up: false });

  // Every way out (close button, Esc, a click outside) ends here; running twice is harmless.
  function finish() {
    opener.current?.focus();
    onClose();
  }
  // close() already ran finish(), so the close events it causes are skipped. They can arrive
  // late (Chrome fires them with the next frame) and after the dialog was opened again: count them.
  const ownCloses = useRef(0);
  function close() {
    if (ref.current?.open) {
      ownCloses.current += 1;
      ref.current.close();
    }
    finish();
  }
  function onNativeClose() {
    if (ownCloses.current > 0) ownCloses.current -= 1;
    else finish();
  }

  return (
    <dialog
      ref={ref}
      className="sound-guide-dialog"
      aria-labelledby={headingId}
      // Esc: close through the same path (the native close event can come late, after a frame).
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
      onClose={onNativeClose}
      onPointerDown={(e) => {
        press.current = { down: e.target === ref.current, up: false };
      }}
      onPointerUp={(e) => {
        press.current.up = e.target === ref.current;
      }}
      onClick={(e) => {
        const { down, up } = press.current;
        press.current = { down: false, up: false };
        if (e.target === ref.current && down && up) close(); // the backdrop, pressed and released there
      }}
    >
      {/* Dialog frame only (no colors of its own): the theme tokens do the rest. */}
      <style>{`
        .sound-guide-dialog { margin: auto; width: min(760px, calc(100vw - 32px)); max-height: calc(100dvh - 48px); padding: 0; overscroll-behavior: contain; border: 1px solid var(--ds-border); border-radius: var(--ds-radius-xl); background: var(--ds-surface); color: var(--ds-text); box-shadow: var(--ds-shadow-xl); }
        .sound-guide-body { position: relative; padding: 20px 20px 24px; }
        .sound-guide-dialog::backdrop { background: color-mix(in srgb, var(--ds-surface-inverse) 55%, transparent); }
        @media (max-width: 599px) {
          .sound-guide-dialog { width: 100vw; max-width: 100vw; margin: auto 0 0; max-height: 92dvh; border-radius: var(--ds-radius-xl) var(--ds-radius-xl) 0 0; }
          .sound-guide-body { padding-left: max(20px, env(safe-area-inset-left)); padding-right: max(20px, env(safe-area-inset-right)); padding-bottom: calc(24px + env(safe-area-inset-bottom)); }
        }
      `}</style>
      {phoneme && (
        <div className="sound-guide-body">
          <button
            type="button"
            className="app-iconbtn"
            onClick={close}
            aria-label={t("sounds.close")}
            title={t("sounds.close")}
            style={{ position: "absolute", top: 12, right: 12 }}
          >
            <Icon name="close" size="md" />
          </button>
          <SoundGuide phoneme={phoneme} headingId={headingId} />
        </div>
      )}
    </dialog>
  );
}
