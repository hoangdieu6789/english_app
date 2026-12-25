"use client";

import { useI18n } from "@/lib/i18n";
import { PALETTES, setHighContrast, setPalette, useHighContrast, usePalette } from "@/lib/theme";
import { Icon } from "@/components/icon";

/**
 * Colour theme (accent palette) and high contrast, next to the light / dark switch in Settings.
 * Native radio buttons (arrow keys move the choice) inside swatch cards; each swatch carries
 * data-palette, so its dot shows that palette's color in the current light / dark mode.
 */
export function AccentPicker() {
  const { t } = useI18n();
  const palette = usePalette();
  const high = useHighContrast();

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      <fieldset style={{ margin: 0, padding: 0, border: 0, minWidth: 0 }}>
        <legend className="ds-sub-title" style={{ marginBottom: 8, padding: 0 }}>
          {t("settings.palette.label")}
        </legend>
        <div className="ds-swatches">
        {PALETTES.map((p) => (
          <label key={p} className="ds-swatch" data-palette={p}>
            <input type="radio" name="palette" value={p} checked={palette === p} onChange={() => setPalette(p)} />
            <span className="ds-swatch-dot">
              <Icon name="check" />
            </span>
            <span style={{ minWidth: 0, lineHeight: 1.25 }}>{t(`settings.palette.${p}`)}</span>
          </label>
        ))}
        </div>
      </fieldset>
      <p className="ds-hint">{t("settings.palette.hint")}</p>

      <label className="ds-switch" style={{ borderTop: "1px solid var(--ds-border-subtle)", paddingTop: 12 }}>
        <span style={{ display: "flex", alignItems: "flex-start", gap: 10, minWidth: 0 }}>
          <Icon name="contrast" size="md" style={{ color: "var(--ds-text-secondary)", marginTop: 2 }} />
          <span style={{ display: "flex", flexDirection: "column", gap: 2, minWidth: 0 }}>
            <span style={{ fontSize: "var(--text-sm)", fontWeight: 700 }}>{t("settings.contrast.label")}</span>
            <span className="ds-hint">{t("settings.contrast.hint")}</span>
          </span>
        </span>
        <input type="checkbox" role="switch" checked={high} onChange={(e) => setHighContrast(e.target.checked)} />
      </label>
    </div>
  );
}
