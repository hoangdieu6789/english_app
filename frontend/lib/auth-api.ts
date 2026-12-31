import { ApiError, postJSON, request } from "./http";
import { queryKeys } from "./query-keys";
import type { SessionUser } from "./session-store";
import type { MessageKey } from "./i18n/languages";

export const authApi = {
  // Register also signs the learner in (the API sets the auth cookies). inviteToken: from an
  // invite link (/register?invite=...); a valid invite skips the sign-up allowlist.
  // acceptTerms: the consent box (terms + privacy, 16+ or a parent's/guardian's consent); the
  // API refuses a sign-up without it (400 terms_required).
  register: (email: string, password: string, acceptTerms: boolean, inviteToken?: string) =>
    postJSON<SessionUser>("/auth/register", inviteToken ? { email, password, acceptTerms, inviteToken } : { email, password, acceptTerms }),
  /** Who an invite link is for (masked e-mail), or an ApiError 404 invite_invalid. */
  // POST with the token in the body: a token in a URL ends up in server and proxy logs.
  checkInvite: (token: string) => postJSON<InviteCheck>("/auth/invite/check", { token }),
  // remember = false: the session ends when the browser closes (and after 24 h at most).
  login: (email: string, password: string, remember = true) =>
    postJSON<SessionUser>("/auth/login", { email, password, remember }),
  logout: () => postJSON<void>("/auth/logout"),
  me: () => request<SessionUser>("/auth/me", { method: "GET" }),
  // Always succeeds for a valid e-mail (the API does not say whether it is registered).
  forgotPassword: (email: string) => postJSON<void>("/auth/forgot-password", { email }),
  resetPassword: (token: string, password: string) => postJSON<void>("/auth/reset-password", { token, password }),
};

/** GET /auth/me as a shared query: the app shell, the dashboard (daily goal) and Settings read it.
 * staleTime 5 min: the shell is mounted on every page, and the user changes rarely. Every change
 * updates or refetches it right away: sign-in and sign-up clear the cache (login/register pages),
 * sign-out clears it (lib/use-logout.ts), the language switch invalidates every query, the daily
 * goal and sample voice pickers set it, the band goal form invalidates it. */
export const meQuery = {
  queryKey: queryKeys.me(),
  queryFn: authApi.me,
  retry: false,
  staleTime: 5 * 60_000,
  // Focus refetches it even while fresh: a sign-in or role change in another tab shows on return.
  // A failed focus refetch (network not back after sleep) keeps the last user: AppShell reads
  // lib/load-state.ts shellState; a real end of session (401) is sent to /login by lib/http.ts.
  refetchOnWindowFocus: "always",
} as const;

/** GET /auth/invite/:token (public). */
export type InviteCheck = { emailBound: boolean; emailHint: string; role: string; expiresAt: string };

/** A learner-facing message for a failed login or registration. t: the translator from useI18n(). */
export function authErrorMessage(err: unknown, action: "login" | "register" | "reset", t: (key: MessageKey) => string): string {
  if (err instanceof ApiError) {
    if (err.code === "account_disabled") return t("auth.error.accountDisabled");
    if (err.code === "terms_required") return t("auth.error.termsRequired");
    if (err.code === "invite_email_mismatch") return t("auth.error.inviteEmail");
    if (err.code === "invite_invalid") return t("auth.error.inviteInvalid");
    if (err.status === 401) return t("auth.error.wrongCredentials");
    if (err.status === 409) return t("auth.error.emailTaken");
    if (err.status === 403 && action === "register") return t("auth.error.signupClosed");
    if (err.status === 400) return t("auth.error.invalidInput");
    if (err.status === 429) return t("auth.error.tooManyAttempts");
    if (err.status === 410) return t("auth.error.resetLinkInvalid");
  } else if (err instanceof TypeError) {
    return t("auth.error.network");
  }
  if (action === "login") return t("auth.error.loginFailed");
  if (action === "register") return t("auth.error.registerFailed");
  return t("auth.error.resetFailed");
}
