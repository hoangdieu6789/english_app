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

/** Phone width, the same breakpoint as the phone rules in globals.css (<= 640px). */
export const PHONE_QUERY = "(max-width: 640px)";
