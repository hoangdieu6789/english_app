"use client";

import { useCallback, useSyncExternalStore } from "react";

/**
 * True while a CSS media query matches (live). The server render and the first client render
 * use `serverValue` (false by default), so pick the value that matches the wide layout.
 */
export function useMediaQuery(query: string, serverValue = false): boolean {
  const subscribe = useCallback(
    (notify: () => void) => {
      const media = matchMedia(query);
      media.addEventListener("change", notify);
      return () => media.removeEventListener("change", notify);
    },
    [query],
  );
  return useSyncExternalStore(
    subscribe,
    () => matchMedia(query).matches,
    () => serverValue,
  );
}

/** Narrow phones, the same breakpoint as the `max-width: 640px` rules in globals.css. (The
 * phone tab bar uses PHONE_QUERY in lib/nav.ts, < 900px.) */
export const NARROW_PHONE_QUERY = "(max-width: 640px)";
