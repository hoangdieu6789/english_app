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
// - Non-Error rejections get a readable message (describe): "Response 500 /api/x", "Object".
// - Never throws: reporting must not break the page.
// - The listeners are installed when components/error-reporting.tsx is evaluated (before
//   hydration), once per window.
// connect-src of the CSP (lib/csp.ts) already allows the API origin.

import { API_BASE_URL } from "@/lib/http";

export const MAX_REPORTS = 5;
const MAX_MESSAGE = 500;
const MAX_STACK = 3000;
const MAX_BODY_BYTES = 7 * 1024; // the backend limit is 8 KB

// The backend logs any other source as "other".
const SOURCES = ["error", "unhandledrejection", "boundary", "manual"] as const;
export type ErrorSource = (typeof SOURCES)[number];

const EXTENSION_URL = /\b(?:chrome|moz|safari(?:-web)?|ms-browser|edge)-extension:\/\//i;
const IGNORED_MESSAGES = [/^Script error\.?$/i, /ResizeObserver loop/i];

let sent = 0;
const seen = new Set<string>();

/** Is this an error of a browser extension (its URL in the stack or file name)? */
export function isExtensionError(...where: (string | undefined | null)[]): boolean {
  return where.some((w) => typeof w === "string" && EXTENSION_URL.test(w));
}

/** The path of a URL (no query: it may hold a token); "" when it does not parse. */
function urlPath(url: unknown): string {
  if (typeof url !== "string" || !url) return "";
  try {
    return new URL(url, "http://x").pathname;
  } catch {
    return "";
  }
}

/** The constructor name of an object, else its Object.prototype.toString tag ("[object X]"). */
function typeName(value: object): string {
  try {
    const name = (value as { constructor?: { name?: unknown } }).constructor?.name;
    if (typeof name === "string" && name) return name;
  } catch {
    // a hostile getter
  }
  return Object.prototype.toString.call(value);
}

/**
 * The report text of anything thrown or rejected. Errors: "Name: message" + stack. A fetch
 * Response (rejected by code that throws the response): "Response <status> <path>". Other
 * objects: "<Constructor> <JSON>" ({} and unserialisable ones: just the type, e.g. "Object").
 */
export function describe(error: unknown): { message: string; stack: string } {
  try {
    return describeUnsafe(error);
  } catch {
    // a throwing getter (a Response-like object, a Proxy): fall back to the type tag
    return { message: safeTag(error), stack: "" };
  }
}

function safeTag(value: unknown): string {
  try {
    return Object.prototype.toString.call(value);
  } catch {
    return "unknown";
  }
}

function describeUnsafe(error: unknown): { message: string; stack: string } {
  if (error instanceof Error) {
    return { message: `${error.name}: ${error.message}`, stack: typeof error.stack === "string" ? error.stack : "" };
  }
  if (typeof error === "string") return { message: error, stack: "" };
  if (error === null || typeof error !== "object") return { message: String(error), stack: "" };
  const type = typeName(error);
  const r = error as { status?: unknown; url?: unknown; message?: unknown; name?: unknown };
  if ((typeof Response !== "undefined" && error instanceof Response) || (type === "Response" && typeof r.status === "number")) {
    return { message: `Response ${String(r.status)} ${urlPath(r.url)}`.trim(), stack: "" };
  }
  if (typeof r.message === "string" && r.message) {
    // Error-like objects from other realms, DOMException in old browsers, { message } literals.
    return { message: `${typeof r.name === "string" && r.name ? r.name : type}: ${r.message}`, stack: "" };
  }
  let json = "";
  try {
    json = JSON.stringify(error) ?? "";
  } catch {
    // cyclic or BigInt: the type alone
  }
  return { message: json && json !== "{}" ? `${type} ${json.slice(0, MAX_MESSAGE)}` : type, stack: "" };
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
    if (!SOURCES.includes(source)) source = "manual";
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

type ListenerTarget = Pick<Window, "addEventListener" | "removeEventListener">;

// Marks a target that already has the listeners. A global symbol on the target itself (not a
// module variable), so a module evaluated again (HMR, two chunks) does not add a second pair.
const INSTALLED = Symbol.for("speakup.errorReporting");

/**
 * Listens for uncaught errors and unhandled rejections; returns the clean-up. Idempotent: a
 * second call on the same target adds nothing and returns the first call's clean-up.
 */
export function installErrorReporting(target: ListenerTarget | undefined = typeof window === "undefined" ? undefined : window): () => void {
  if (!target) return () => {};
  const marked = target as ListenerTarget & { [INSTALLED]?: () => void };
  const existing = marked[INSTALLED];
  if (existing) return existing;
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
  const stop = () => {
    try {
      target.removeEventListener("error", onError);
      target.removeEventListener("unhandledrejection", onRejection);
      if (marked[INSTALLED] === stop) delete marked[INSTALLED];
    } catch {
      // ignore
    }
  };
  try {
    marked[INSTALLED] = stop;
  } catch {
    // a frozen target: still listening, just not marked
  }
  return stop;
}

/** Tests only: forget the sent errors and the count. */
export function resetErrorReporting(): void {
  sent = 0;
  seen.clear();
}
