"use client";

import { useCallback, useEffect, useState } from "react";
import { AppShell } from "@/components/app-shell";
import { Icon } from "@/components/icon";
import { MouthThumb } from "@/components/mouth-diagram";
import { SoundGuideDialog } from "@/components/sound-guide";
import { useI18n } from "@/lib/i18n";
import { guideEntry, searchSounds, soundsInGroup } from "@/lib/mouth-guide";
import { GROUPS, GUIDE_SOUNDS, mouthSound, type MouthSound } from "@/lib/mouth-shapes";

const WIDTH = 1040;

/** Keeps ?s=<phoneme> in the address bar, so a sound can be linked and the back button is not spammed. */
function setUrlSound(phoneme: string | null) {
  const url = new URL(window.location.href);
  if (phoneme) url.searchParams.set("s", phoneme);
  else url.searchParams.delete("s");
  window.history.replaceState(window.history.state, "", url);
}

function SoundCard({ sound, onOpen }: { sound: MouthSound; onOpen: () => void }) {
  const { t } = useI18n();
  const word = guideEntry(sound.phoneme)?.examples[0] ?? "";
  return (
    <button
      type="button"
      className="ds-card"
      onClick={onOpen}
      aria-haspopup="dialog"
      aria-label={t("sounds.open", { sound: `/${sound.ipa}/`, word })}
      style={{ display: "flex", alignItems: "center", gap: 10, padding: "var(--ds-card-pad-sm)", textAlign: "left", cursor: "pointer", font: "inherit", color: "inherit", minHeight: 76 }}
    >
      <span style={{ flex: "none", width: 60 }}>
        <MouthThumb sound={sound} width={60} />
      </span>
      <span style={{ display: "flex", flexDirection: "column", minWidth: 0 }}>
        <span style={{ font: "800 var(--text-xl)/1.2 var(--font-display)" }}>/{sound.ipa}/</span>
        <span style={{ fontSize: "var(--text-sm)", color: "var(--ds-text-muted)", overflowWrap: "anywhere" }}>{word}</span>
      </span>
    </button>
  );
}

export default function SoundsPage() {
  const { t } = useI18n();
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  const found = searchSounds(GUIDE_SOUNDS, query);

  // A link like /sounds?s=th opens that sound (read after the first render: static page).
  useEffect(() => {
    const s = new URLSearchParams(window.location.search).get("s");
    // eslint-disable-next-line react-hooks/set-state-in-effect -- reading the URL once on load
    if (s && mouthSound(s)) setOpen(s);
  }, []);

  const show = (phoneme: string) => {
    setOpen(phoneme);
    setUrlSound(phoneme);
  };
  const close = useCallback(() => {
    setOpen(null);
    setUrlSound(null);
  }, []);

  return (
    <AppShell width={WIDTH}>
      <div className="fade" style={{ maxWidth: WIDTH, margin: "0 auto", display: "flex", flexDirection: "column", gap: 22 }}>
        <div style={{ display: "flex", flexDirection: "column", gap: 6, maxWidth: 420 }}>
          <label htmlFor="sound-search" style={{ fontWeight: 700, fontSize: "var(--text-sm)" }}>
            {t("sounds.search")}
          </label>
          <div style={{ position: "relative" }}>
            <span style={{ position: "absolute", left: 14, top: "50%", transform: "translateY(-50%)", color: "var(--ds-text-muted)", display: "inline-flex" }}>
              <Icon name="search" />
            </span>
            <input
              id="sound-search"
              className="ds-input"
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t("sounds.searchHint")}
              autoComplete="off"
              spellCheck={false}
              style={{ paddingLeft: 40 }}
            />
          </div>
          <div aria-live="polite" style={{ fontSize: "var(--text-xs)", color: "var(--ds-text-muted)" }}>
            {query.trim() ? (found.length > 0 ? t("sounds.count", { n: found.length }) : t("sounds.noMatch", { q: query.trim() })) : ""}
          </div>
        </div>

        {GROUPS.map((g) => {
          const list = soundsInGroup(found, g);
          if (list.length === 0) return null;
          return (
            <section key={g} aria-labelledby={`group-${g}`} style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              <h2 id={`group-${g}`} style={{ margin: 0, font: "700 var(--text-lg)/1.3 var(--font-display)" }}>
                {t(`sounds.group.${g}`)} <span style={{ fontSize: "var(--text-sm)", fontWeight: 600, color: "var(--ds-text-muted)" }}>· {list.length}</span>
              </h2>
              <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(148px, 1fr))", gap: 10 }}>
                {list.map((s) => (
                  <li key={s.phoneme} style={{ display: "grid" }}>
                    <SoundCard sound={s} onOpen={() => show(s.phoneme)} />
                  </li>
                ))}
              </ul>
            </section>
          );
        })}
      </div>
      <SoundGuideDialog phoneme={open} onClose={close} />
    </AppShell>
  );
}
