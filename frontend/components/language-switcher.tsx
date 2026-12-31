"use client";

import { useEffect, useId, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { LANGUAGES, takeBootFallback, useI18n, type Lang } from "@/lib/i18n";
import { Icon } from "@/components/icon";

/**
 * Picks the app language. sync: also save it on the server (signed-in pages), so AI feedback,
 * model answers and word meanings follow it on every device.
 */
export function LanguageSwitcher({ sync = false, showHint = false, hideLabel = false }: { sync?: boolean; showHint?: boolean; hideLabel?: boolean }) {
  const { lang, setLang, t } = useI18n();
  const queryClient = useQueryClient();
  const select = useRef<HTMLSelectElement>(null);
  const [failed, setFailed] = useState(false);
  const errId = useId();

  // The page was switched to the default language because the server's one could not load.
  useEffect(() => {
    if (takeBootFallback()) setFailed(true);
  }, []);

  async function change(next: Lang) {
    if (next === lang) return;
    setFailed(false);
    const result = await setLang(next, sync);
    if (result === "failed") {
      // The language stays as it was: show it again in the picker and say why.
      if (select.current) select.current.value = lang;
      setFailed(true);
      return;
    }
    if (result !== "switched") return;
    // Server texts (meanings, practice sentence glosses) are per language.
    queryClient.invalidateQueries();
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
      <label style={{ display: "inline-flex", alignItems: "center", gap: 8, fontSize: "var(--text-sm)", color: "var(--ds-text-muted)" }}>
        {!hideLabel && (
          <>
            <Icon name="language" />
            <span>{t("common.language")}</span>
          </>
        )}
        <select
          ref={select}
          className="ds-input"
          value={lang}
          onChange={(e) => change(e.target.value as Lang)}
          aria-label={t("common.language")}
          aria-invalid={failed || undefined}
          aria-describedby={failed ? errId : undefined}
          style={{ height: 44, padding: "0 10px", fontSize: "var(--text-sm)", width: "auto", minWidth: 160 }}
        >
          {LANGUAGES.map((l) => (
            <option key={l.code} value={l.code}>
              {l.label}
            </option>
          ))}
        </select>
      </label>
      {failed && (
        <div id={errId} role="alert" style={{ fontSize: "var(--text-sm)", color: "var(--ds-danger)", lineHeight: 1.5 }}>
          {t("common.languageLoadFailed")}
        </div>
      )}
      {showHint && <div style={{ fontSize: "var(--text-xs)", color: "var(--ds-text-muted)", lineHeight: 1.5 }}>{t("common.languageHint")}</div>}
    </div>
  );
}
