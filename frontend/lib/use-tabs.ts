"use client";

// One accessible tabs pattern for every role="tab" row (WAI-ARIA APG tabs):
// - one Tab stop in the row (roving tabindex on the selected tab);
// - Left / Right (wrapping), Home / End move the focus (lib/tab-keys.ts, tested in node);
// - activation "auto" (default): the focused tab is selected at once. "manual": the arrows only
//   move the focus, Enter / Space (the button's own click) selects. Use manual when switching is
//   expensive or loses work (Practice Part tabs: a lazily loaded chunk and a fresh question set);
// - each tab has aria-controls on the one panel, the panel is aria-labelledby the selected tab,
//   and the tablist has an aria-label.
// Visuals stay with the caller: spread listProps / tabProps(value) / panelProps on its elements.

import { useId, useRef, type KeyboardEvent } from "react";
import { nextTabIndex, tabStopIndex } from "@/lib/tab-keys";

export type TabActivation = "auto" | "manual";
export type TabsApi<T extends string> = ReturnType<typeof useTabs<T>>;

export function useTabs<T extends string>({
  tabs,
  selected,
  onSelect,
  label,
  activation = "auto",
  isDisabled,
}: {
  tabs: readonly T[];
  selected: T;
  onSelect: (value: T) => void;
  label: string;
  activation?: TabActivation;
  isDisabled?: (value: T) => boolean;
}) {
  const base = useId();
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const at = tabs.indexOf(selected);
  const disabled = (i: number) => !!isDisabled?.(tabs[i]);
  const stop = tabStopIndex(at, tabs.length, disabled);
  const tabId = (value: T) => `${base}tab-${value}`;
  const panelId = `${base}panel`;

  function onKeyDown(e: KeyboardEvent<HTMLButtonElement>, i: number) {
    if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    const next = nextTabIndex(e.key, i, tabs.length, disabled);
    if (next === null) return;
    e.preventDefault();
    refs.current[next]?.focus();
    if (activation === "auto" && next !== at) onSelect(tabs[next]);
  }

  return {
    listProps: { role: "tablist" as const, "aria-label": label },
    tabProps: (value: T) => {
      const i = tabs.indexOf(value);
      return {
        ref: (el: HTMLButtonElement | null) => {
          refs.current[i] = el;
        },
        type: "button" as const,
        role: "tab" as const,
        id: tabId(value),
        "aria-selected": i === at,
        "aria-controls": panelId,
        tabIndex: i === stop ? 0 : -1,
        onKeyDown: (e: KeyboardEvent<HTMLButtonElement>) => onKeyDown(e, i),
      };
    },
    panelProps: { role: "tabpanel" as const, id: panelId, "aria-labelledby": at >= 0 ? tabId(selected) : undefined },
  };
}
