"use client";

import { useSyncExternalStore } from "react";
import { nextFromSearch } from "./next-path";

const noSubscribe = () => () => {};

/** The safe ?next= path of the current page (lib/next-path.ts); null on the server. */
export function useNextPath(): string | null {
  const search = useSyncExternalStore(noSubscribe, () => window.location.search, () => "");
  return nextFromSearch(search);
}
