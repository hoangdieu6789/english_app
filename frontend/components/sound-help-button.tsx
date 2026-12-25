"use client";

import { useState, type ComponentType, type CSSProperties } from "react";
import { Icon } from "@/components/icon";
import { useI18n } from "@/lib/i18n";
import { hasSoundGuide, phonemeToIpa } from "@/lib/phonemes";

// The guide (text for every sound, diagrams, dialog) is a separate chunk: it loads when a button
// is pressed (or hovered / focused, so it is usually ready), not with the page.
// It is loaded by hand, not with next/dynamic: when the chunk cannot load (offline, or a tab left
// open across a deploy), a failed dynamic() import throws into React and replaces the whole page
// (on Practice that loses the scored result). Here a failure only shows a message next to the
// button. Turbopack caches a failed chunk load for the life of the page, so the fix is a reload.
type DialogProps = { phoneme: string | null; onClose: () => void };
const VISUALLY_HIDDEN: CSSProperties = { position: "absolute", width: 1, height: 1, margin: -1, padding: 0, overflow: "hidden", clip: "rect(0 0 0 0)", whiteSpace: "nowrap", border: 0 };
let loaded: ComponentType<DialogProps> | null = null;
let loading: Promise<ComponentType<DialogProps>> | null = null;
function loadGuide(): Promise<ComponentType<DialogProps>> {
  if (loaded) return Promise.resolve(loaded);
  loading ??= import("@/components/sound-guide").then(
    (m) => (loaded = m.SoundGuideDialog),
    (err) => {
      loading = null; // let the next press try again
      throw err;
    },
  );
  return loading;
}

/**
 * A "How to say it" button that opens the guide for one sound. Renders nothing for unknown sounds.
 * compact: icon only; withSound: the text names the sound ("How to say /θ/").
 */
export function SoundHelpButton({ phoneme, compact = false, withSound = false }: { phoneme: string; compact?: boolean; withSound?: boolean }) {
  const { t } = useI18n();
  const [Dialog, setDialog] = useState<ComponentType<DialogProps> | null>(() => loaded);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  if (!hasSoundGuide(phoneme)) return null;
  const label = t("sounds.howToAria", { sound: phonemeToIpa(phoneme) });
  const prefetch = () => void loadGuide().catch(() => {});
  function press() {
    setFailed(false);
    if (Dialog) {
      setOpen(true);
      return;
    }
    setBusy(true);
    loadGuide().then(
      (C) => {
        setDialog(() => C);
        setBusy(false);
        setOpen(true);
      },
      () => {
        setBusy(false);
        setFailed(true);
      },
    );
  }
  return (
    <>
      <button
        type="button"
        className={compact ? "ds-btn ds-btn-text ds-btn-sm" : "ds-btn ds-btn-outline ds-btn-sm"}
        onClick={press}
        onPointerEnter={prefetch}
        onFocus={prefetch}
        aria-label={label}
        aria-haspopup="dialog"
        aria-busy={busy || undefined}
        title={failed ? t("sounds.loadFailed") : label}
        style={failed ? { color: "var(--ds-danger)" } : undefined}
      >
        <Icon name="mouth" />
        {!compact && <span>{withSound ? label : t("sounds.howTo")}</span>}
      </button>
      {failed && (
        // On failure the icon turns the danger colour. Compact buttons sit in fixed-size slots (the
        // Practice result): the message is then only read out and shown as the tooltip, so it
        // cannot squeeze the slot or widen the page. Other buttons also show it as text.
        <span role="alert" style={compact ? VISUALLY_HIDDEN : { color: "var(--ds-text-secondary)", fontSize: "var(--text-sm)" }}>
          {t("sounds.loadFailed")}
        </span>
      )}
      {open && Dialog && <Dialog phoneme={phoneme} onClose={() => setOpen(false)} />}
    </>
  );
}
