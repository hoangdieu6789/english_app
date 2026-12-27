"use client";

import { useEffect } from "react";
import { installErrorReporting } from "@/lib/error-report";

// Installed when this module is evaluated, not in an effect: the root layout imports it, so the
// browser evaluates it with the client chunks, before React hydrates the page tree. A crash
// during the first render or hydration (when no effect has run yet) still reaches the
// listeners. installErrorReporting is idempotent (a marker on window), so HMR re-evaluating this
// module, StrictMode's double effects or the effect below never add a second pair. On the
// server (SSR of this client module) there is no window and nothing happens.
installErrorReporting();

/** Sends uncaught browser errors and unhandled rejections to the backend (lib/error-report.ts). Renders nothing. */
export function ErrorReporting() {
  // Re-installs after a clean-up (tests, devtools); a no-op otherwise. No clean-up on unmount:
  // the root layout never unmounts, and StrictMode's simulated unmount must not remove the
  // listeners installed above.
  useEffect(() => {
    installErrorReporting();
  }, []);
  return null;
}
