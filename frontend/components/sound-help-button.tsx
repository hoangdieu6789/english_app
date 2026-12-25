"use client";

import dynamic from "next/dynamic";
import { useState } from "react";
import { Icon } from "@/components/icon";
import { useI18n } from "@/lib/i18n";
import { hasSoundGuide, phonemeToIpa } from "@/lib/phonemes";

// The guide (text for every sound, diagrams, dialog) is a separate chunk: it loads when a button
// is pressed (or hovered / focused, so it is usually ready), not with the page.
const loadGuide = () => import("@/components/sound-guide");
const SoundGuideDialog = dynamic(() => loadGuide().then((m) => m.SoundGuideDialog), { ssr: false });

/**
 * A "How to say it" button that opens the guide for one sound. Renders nothing for unknown sounds.
 * compact: icon only; withSound: the text names the sound ("How to say /θ/").
 */
export function SoundHelpButton({ phoneme, compact = false, withSound = false }: { phoneme: string; compact?: boolean; withSound?: boolean }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  if (!hasSoundGuide(phoneme)) return null;
  const label = t("sounds.howToAria", { sound: phonemeToIpa(phoneme) });
  const prefetch = () => void loadGuide();
  return (
    <>
      <button
        type="button"
        className={compact ? "ds-btn ds-btn-text ds-btn-sm" : "ds-btn ds-btn-outline ds-btn-sm"}
        onClick={() => setOpen(true)}
        onPointerEnter={prefetch}
        onFocus={prefetch}
        aria-label={label}
        aria-haspopup="dialog"
        title={label}
      >
        <Icon name="mouth" />
        {!compact && <span>{withSound ? label : t("sounds.howTo")}</span>}
      </button>
      {open && <SoundGuideDialog phoneme={phoneme} onClose={() => setOpen(false)} />}
    </>
  );
}
