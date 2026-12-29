// Every API call goes through apiFetch. The access token cookie lives 15 minutes; when a
// call gets 401, apiFetch renews it once with the refresh token (POST /api/auth/refresh,
// rotated by the backend) and repeats the call. Parallel calls share one refresh. When the
// refresh fails (e.g. another tab won the race for the same token), the call is repeated once
// with whatever cookie the browser now has; if that fails too, the session is over and the
// learner is sent to the login page.
//
// This is the only HTTP client of the app: the lib/*-api.ts modules call apiFetch (or request
// for plain JSON calls) and every failed call throws an ApiError with the HTTP status.

import { mockTestHeader } from "@/lib/billing";
import { getCurrentLang } from "@/lib/i18n/current";
import { authPathWithNext, keepAsNext } from "@/lib/next-path";

export const API_BASE_URL = process.env.NEXT_PUBLIC_API_BASE_URL ?? "http://localhost:8080/api";

let refreshing: Promise<boolean> | null = null;

function refreshSession(): Promise<boolean> {
  refreshing ??= fetch(`${API_BASE_URL}/auth/refresh`, { method: "POST", credentials: "include" })
    .then((res) => res.ok)
    .catch(() => false)
    .finally(() => {
      refreshing = null;
    });
  return refreshing;
}

/** Renews the access cookie with the refresh token (shared with parallel callers). For requests
 * that do not go through apiFetch, e.g. an <audio> of /uploads that got 401. */
export function renewSession(): Promise<boolean> {
  return refreshSession();
}

const NO_REFRESH = ["/auth/login", "/auth/register", "/auth/refresh", "/auth/logout", "/auth/forgot-password", "/auth/reset-password", "/auth/invite/check"];

// The running mock test (POST /api/ielts/mock-tests id), or null.
let mockTestId: string | null = null;

/** Marks the calls of a running mock test (null when it ends). */
export function setMockTestId(id: string | null) {
  mockTestId = id;
}

export async function apiFetch(path: string, init: RequestInit = {}): Promise<Response> {
  // The learner's language: backend messages, AI feedback and meanings follow it.
  const headers = new Headers(init.headers);
  headers.set("X-App-Lang", getCurrentLang());
  // A running mock test covers its IELTS answers and follow-ups (SUB-001 P2): they don't use
  // the learner's other limits.
  const mock = mockTestHeader(path, mockTestId);
  if (mock) headers.set("X-Mock-Test-Id", mock);
  const call = () => fetch(`${API_BASE_URL}${path}`, { ...init, headers, credentials: "include" });
  let res = await call();
  if (res.status !== 401 || NO_REFRESH.includes(path)) return res;

  // The call is repeated even when the refresh fails: another tab may have rotated the same
  // refresh token a moment earlier (only one parallel refresh wins), and its new access
  // cookie is shared by this tab.
  await refreshSession();
  res = await call();
  if (res.status !== 401) return res;
  const onAuthPage = typeof window !== "undefined" && /^\/(login|register|forgot-password|reset-password)/.test(window.location.pathname);
  if (typeof window !== "undefined" && !onAuthPage) {
    // A full page load on purpose: the session is gone, so drop all in-memory state (React Query
    // cache, stores). This plain module has no router to call.
    // A homework link opened while signed out (CLS-002, Zalo) comes back after sign-in.
    const path = window.location.pathname;
    // eslint-disable-next-line @next/next/no-location-assign-relative-destination
    window.location.assign(keepAsNext(path) ? authPathWithNext("/login", path) : "/login");
  }
  return res;
}

/** The error of every failed API call: the backend's message and the HTTP status (e.g. 429
 * when the daily AI limit is used up). lib/query-state.ts httpStatus reads `status`. `code` is
 * the machine-readable reason some answers carry (403 "forbidden", "account_disabled",
 * "invite_invalid", ...); "" when the body has none. */
export class ApiError extends Error {
  status: number;
  code: string;
  /** The parsed error body (e.g. the 429 quota_exceeded fields: metric, limit, resetsAt). */
  data: unknown;

  constructor(status: number, message: string, code = "", data: unknown = undefined) {
    super(message);
    this.status = status;
    this.code = code;
    this.data = data;
  }
}

/** Window event of a plan limit (SUB-001 P2): every failed call whose body is a 429
 * quota_exceeded fires it once with the body as detail; components/upgrade-dialog.tsx shows
 * the paywall. No caller needs to handle it. */
export const QUOTA_EVENT = "speakup:quota";

/** The ApiError for a non-2xx response: the backend's `message`, else fallback. */
export async function errorFrom(res: Response, fallback: string): Promise<ApiError> {
  const body = await res.json().catch(() => ({ message: res.statusText }));
  const code = typeof body.code === "string" ? body.code : "";
  if (code === "quota_exceeded" && typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(QUOTA_EVENT, { detail: body }));
  }
  return new ApiError(res.status, body.message ?? fallback, code, body);
}

/** A JSON call through apiFetch: sends Content-Type application/json, throws an ApiError
 * (message: the backend's, else the status text) for a non-2xx response, and returns the
 * parsed body (undefined for an empty body, e.g. 202/204). */
export async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
  const res = await apiFetch(path, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      ...options.headers,
    },
  });
  if (!res.ok) throw await errorFrom(res, res.statusText);
  const text = await res.text();
  if (!text) {
    return undefined as T;
  }
  return JSON.parse(text) as T;
}

/** POST of an optional JSON body with request (no body when it is missing). */
export function postJSON<T>(path: string, body?: unknown): Promise<T> {
  return request<T>(path, { method: "POST", body: body ? JSON.stringify(body) : undefined });
}
