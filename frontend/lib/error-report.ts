// Browser error reports (CODE-30). Uncaught errors (window "error", which also gets React render
// errors that no custom boundary caught: Next calls window.reportError for them), unhandled
// promise rejections and errors caught by our own error boundaries are sent to the backend
// (POST /api/client-errors), which only logs them.
//
// - navigator.sendBeacon (survives a page unload); fetch keepalive when there is no beacon or
//   it refused the body. Sent as a text/plain string: no CORS preflight.
// - The same error is sent once per page load, and at most MAX_REPORTS per page load.
// - Errors thrown by browser extensions (chrome-extension:// etc. in the stack or file name),
//   cross-origin "Script error." and ResizeObserver loop notices are ignored.
// - Only the page path is sent (no query string: the reset link carries a token there).
// - Never throws: reporting must not break the page.
// connect-src of the CSP (lib/csp.ts) already allows the API origin.

import { API_BASE_URL } from "@/lib/http";

export const MAX_REPORTS = 5;
const MAX_MESSAGE = 500;
const MAX_STACK = 3000;
const MAX_BODY_BYTES = 7 * 1024; // the backend limit is 8 KB

export type ErrorSource = "error" | "unhandledrejection" | "boundary" | "manual";

const EXTENSION_URL = /\b(?:chrome|moz|safari(?:-web)?|ms-browser|edge)-extension:\/\//i;
const IGNORED_MESSAGES = [/^Script error\.?$/i, /ResizeObserver loop/i];

let sent = 0;
const seen = new Set<string>();

/** Is this an error of a browser extension (its URL in the stack or file name)? */
export function isExtensionError(...where: (string | undefined | null)[]): boolean {
  return where.some((w) => typeof w === "string" && EXTENSION_URL.test(w));
}

function describe(error: unknown): { message: string; stack: string } {
  if (error instanceof Error) {
    return { message: `${error.name}: ${error.message}`, stack: typeof error.stack === "string" ? error.stack : "" };
  }
  if (typeof error === "string") return { message: error, stack: "" };
  try {
    return { message: JSON.stringify(error) ?? String(error), stack: "" };
  } catch {
    return { message: String(error), stack: "" };
  }
}

function pagePath(): string {
  try {
    return typeof location === "undefined" ? "" : location.pathname;
  } catch {
    return "";
  }
}

function send(body: string): void {
  const url = `${API_BASE_URL}/client-errors`;
  try {
    if (typeof navigator !== "undefined" && typeof navigator.sendBeacon === "function" && navigator.sendBeacon(url, body)) return;
  } catch {
    // fall through to fetch
  }
  try {
    if (typeof fetch !== "function") return;
    fetch(url, { method: "POST", body, keepalive: true, credentials: "include", headers: { "Content-Type": "text/plain;charset=UTF-8" } }).catch(() => {});
  } catch {
    // nothing left to try
  }
}

/**
 * Sends one error report (for our error boundaries and intended reports; window errors and
 * rejections are reported by installErrorReporting). `filename`: the script URL of a window
 * error, checked for extension URLs. Returns whether a report was sent.
 */
export function reportClientError(error: unknown, source: ErrorSource = "manual", filename?: string): boolean {
  try {
    if (sent >= MAX_REPORTS) return false;
    const { message, stack } = describe(error);
    if (!message.trim() || IGNORED_MESSAGES.some((re) => re.test(message))) return false;
    if (isExtensionError(stack, filename)) return false;
    const key = `${message}\n${stack.split("\n", 2)[1] ?? ""}`;
    if (seen.has(key)) return false;
    seen.add(key);
    sent++;
    const body = (stackChars: number) =>
      JSON.stringify({
        message: message.slice(0, MAX_MESSAGE),
        stack: stack.slice(0, stackChars),
        url: pagePath(),
        release: process.env.NEXT_PUBLIC_RELEASE_SHA ?? "",
        source,
      });
    // The backend takes at most 8 KB: shorten the stack until the UTF-8 body fits.
    let stackChars = MAX_STACK;
    let text = body(stackChars);
    while (stackChars > 0 && new TextEncoder().encode(text).length > MAX_BODY_BYTES) {
      stackChars = Math.floor(stackChars / 2);
      text = body(stackChars);
    }
    send(text);
    return true;
  } catch {
    return false;
  }
}

/** Listens for uncaught errors and unhandled rejections; returns the clean-up. Safe to call twice. */
export function installErrorReporting(target: Pick<Window, "addEventListener" | "removeEventListener"> | undefined = typeof window === "undefined" ? undefined : window): () => void {
  if (!target) return () => {};
  const onError = (e: Event) => {
    const ev = e as ErrorEvent;
    reportClientError(ev.error ?? ev.message, "error", ev.filename);
  };
  const onRejection = (e: Event) => {
    reportClientError((e as PromiseRejectionEvent).reason, "unhandledrejection");
  };
  try {
    target.addEventListener("error", onError);
    target.addEventListener("unhandledrejection", onRejection);
  } catch {
    return () => {};
  }
  return () => {
    try {
      target.removeEventListener("error", onError);
      target.removeEventListener("unhandledrejection", onRejection);
    } catch {
      // ignore
    }
  };
}

/** Tests only: forget the sent errors and the count. */
export function resetErrorReporting(): void {
  sent = 0;
  seen.clear();
}
