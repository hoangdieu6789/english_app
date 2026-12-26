// Key handling for a row of tabs (WAI-ARIA APG tabs pattern), as plain index math.
// Pure (no @/ imports), so it is tested in node (scripts/tab-keys.test.mjs); the React side is
// lib/use-tabs.ts.
//
// Left / Right move to the previous / next tab and wrap around; Home / End go to the first /
// last. Disabled tabs are skipped. Up / Down are left alone (the rows are horizontal, and the
// page should still scroll with them).

export type TabKey = "ArrowLeft" | "ArrowRight" | "Home" | "End";

/**
 * The index the focus moves to for `key`, from tab `current` in a row of `count` tabs, or null
 * when the key is not a tab key or no other enabled tab exists (then the key is not handled).
 * `disabled(i)` marks tabs that can't take focus.
 */
export function nextTabIndex(key: string, current: number, count: number, disabled: (i: number) => boolean = () => false): number | null {
  if (count <= 0) return null;
  let start: number;
  let step: 1 | -1;
  switch (key) {
    case "ArrowRight":
      start = current + 1;
      step = 1;
      break;
    case "ArrowLeft":
      start = current - 1;
      step = -1;
      break;
    case "Home":
      start = 0;
      step = 1;
      break;
    case "End":
      start = count - 1;
      step = -1;
      break;
    default:
      return null;
  }
  const wrap = key === "ArrowRight" || key === "ArrowLeft";
  for (let n = 0, i = start; n < count; n++, i += step) {
    if (wrap) i = ((i % count) + count) % count;
    else if (i < 0 || i >= count) return null;
    if (!disabled(i)) return i === current && wrap ? null : i;
  }
  return null;
}

/** The tab that holds the one Tab stop (roving tabindex): the selected one, else the first enabled one. */
export function tabStopIndex(selected: number, count: number, disabled: (i: number) => boolean = () => false): number {
  if (selected >= 0 && selected < count && !disabled(selected)) return selected;
  for (let i = 0; i < count; i++) if (!disabled(i)) return i;
  return selected >= 0 && selected < count ? selected : 0;
}
