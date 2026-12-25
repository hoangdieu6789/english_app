"use client";

// A row of buttons that work as one choice (role radiogroup / radio): one Tab stop (roving
// tabindex), the arrow keys move the choice and the focus, Home / End go to the first / last.
// value null (none picked, e.g. a 3D view turned by hand): the first button takes the Tab stop.

import { useRef, type KeyboardEvent } from "react";

export type RadioOption<T extends string | number> = { value: T; label: string };

export function RadioButtons<T extends string | number>({ label, options, value, onChange }: { label: string; options: RadioOption<T>[]; value: T | null; onChange: (v: T) => void }) {
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const at = options.findIndex((o) => o.value === value);
  function onKeyDown(e: KeyboardEvent<HTMLButtonElement>, i: number) {
    const n = options.length;
    const next = e.key === "ArrowRight" || e.key === "ArrowDown" ? (i + 1) % n : e.key === "ArrowLeft" || e.key === "ArrowUp" ? (i - 1 + n) % n : e.key === "Home" ? 0 : e.key === "End" ? n - 1 : -1;
    if (next < 0) return;
    e.preventDefault();
    onChange(options[next].value);
    refs.current[next]?.focus();
  }
  return (
    <div role="radiogroup" aria-label={label} style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
      {options.map((o, i) => {
        const checked = i === at;
        return (
          <button
            key={String(o.value)}
            ref={(el) => {
              refs.current[i] = el;
            }}
            type="button"
            role="radio"
            aria-checked={checked}
            tabIndex={checked || (at < 0 && i === 0) ? 0 : -1}
            className={`ds-btn ds-btn-sm${checked ? "" : " ds-btn-outline"}`}
            onClick={() => onChange(o.value)}
            onKeyDown={(e) => onKeyDown(e, i)}
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}
