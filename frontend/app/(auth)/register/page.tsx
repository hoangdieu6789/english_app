"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { authApi, authErrorMessage, type InviteCheck } from "@/lib/auth-api";
import { takePendingJoinPath } from "@/lib/classes";
import { authPathWithNext, nextFromSearch } from "@/lib/next-path";
import { useNextPath } from "@/lib/use-next-path";
import { inviteFromHash, urlWithoutHash } from "@/lib/invite-link";
import { MAX_PASSWORD_BYTES, passwordTooLong } from "@/lib/password";
import { useSessionStore } from "@/lib/session-store";
import { useRedirectIfSignedIn } from "@/lib/use-redirect-if-signed-in";
import { saveLang, useI18n } from "@/lib/i18n";
import { AuthError, AuthField, AuthLayout, AuthSwitch } from "@/components/auth-layout";
import { Icon } from "@/components/icon";

/** The links to the terms and the privacy notice, next to the consent box but outside its
 * label (a link inside a label makes clicking the text ambiguous for pointer and screen-reader
 * users). They open in a new tab, so the form keeps what was typed. */
function ConsentLinks() {
  const { t } = useI18n();
  return (
    <span id="consent-links" className="auth-check-links">
      <span>{t("auth.consent.read")}</span>{" "}
      <Link href="/terms" target="_blank" rel="noopener" className="auth-check-link">
        {t("auth.consent.terms")}
        <span className="ds-sr-only"> {t("auth.consent.newTab")}</span>
      </Link>
      <span aria-hidden> · </span>
      <Link href="/privacy" target="_blank" rel="noopener" className="auth-check-link">
        {t("auth.consent.privacy")}
        <span className="ds-sr-only"> {t("auth.consent.newTab")}</span>
      </Link>
    </span>
  );
}

export default function RegisterPage() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const { t, lang } = useI18n();
  const setUser = useSessionStore((s) => s.setUser);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  // The consent box (P1-b): terms + privacy, and 16+ or a parent's/guardian's consent.
  const [consent, setConsent] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Which field the error is about: the password ("too long"), the consent box, or both fields
  // for a server answer.
  const [errorOn, setErrorOn] = useState<"fields" | "password" | "consent">("fields");
  const [loading, setLoading] = useState(false);
  const next = useNextPath();
  const consentRef = useRef<HTMLInputElement>(null);
  // Invite link (/register#invite=<token>): the token is in the fragment, which no server ever
  // sees. Read it once, take it out of the address bar (history, bookmarks, screen shares) and
  // send it in POST bodies only.
  const [invite, setInvite] = useState("");
  const [inviteInfo, setInviteInfo] = useState<InviteCheck | null>(null);
  useRedirectIfSignedIn();
  useEffect(() => {
    // Also on hashchange: pasting an invite link into a tab already on /register only changes
    // the fragment (no page load).
    function readInvite() {
      const token = inviteFromHash(window.location.hash);
      if (window.location.hash) window.history.replaceState(window.history.state, "", urlWithoutHash(window.location.pathname, window.location.search));
      if (!token) return;
      setInvite(token);
      setInviteInfo(null);
      setError(null);
      authApi.checkInvite(token).then(setInviteInfo, (err) => setError(authErrorMessage(err, "register", t)));
    }
    readInvite();
    window.addEventListener("hashchange", readInvite);
    return () => window.removeEventListener("hashchange", readInvite);
    // The handler reads the URL itself; t only localises an error message.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (passwordTooLong(password)) {
      setErrorOn("password");
      setError(t("auth.error.passwordTooLong", { max: MAX_PASSWORD_BYTES }));
      return;
    }
    // Checked here (not with the native `required`) so the message is ours, in the page's
    // language; the API refuses a sign-up without consent anyway.
    if (!consent) {
      setErrorOn("consent");
      setError(t("auth.error.termsRequired"));
      consentRef.current?.focus();
      return;
    }
    setError(null);
    setErrorOn("fields");
    setLoading(true);
    try {
      // The API signs the new learner in, so go straight into the app.
      setUser(await authApi.register(email, password, consent, invite || undefined));
      // Store the language picked on this page on the new account.
      await saveLang(lang);
      // Nothing cached before sign-up belongs to this account (`me` is kept for 5 min).
      queryClient.clear();
      // A class join link opened while signed out goes on after sign-up (SUB-001 P4).
      // A homework link (?next=) too (CLS-002).
      router.replace(takePendingJoinPath(window.sessionStorage) ?? nextFromSearch(window.location.search) ?? "/welcome");
    } catch (err) {
      setError(authErrorMessage(err, "register", t));
    } finally {
      setLoading(false);
    }
  }

  const fieldsInvalid = error !== null && errorOn === "fields";
  const passwordInvalid = error !== null && errorOn !== "consent";
  const consentInvalid = error !== null && errorOn === "consent";
  return (
    <AuthLayout heroTitle={t("auth.register.tagline")} heroIntro={t("auth.register.intro")} title={t("auth.register.title")} subtitle={t("auth.register.subtitle")}>
      <form onSubmit={handleSubmit} style={{ display: "flex", flexDirection: "column", gap: 18 }}>
        {inviteInfo && (
          <p role="status" style={{ margin: 0, fontSize: "var(--text-sm)", color: "var(--ds-text-secondary)" }}>
            {inviteInfo.emailBound ? t("auth.register.invitedFor", { email: inviteInfo.emailHint }) : t("auth.register.invited")}
          </p>
        )}
        <AuthField
          id="email"
          label={t("auth.field.email")}
          type="email"
          autoComplete="email"
          required
          placeholder={t("auth.field.emailPlaceholder")}
          value={email}
          onChange={(e) => {
            setEmail(e.target.value);
            setError(null);
          }}
          aria-invalid={fieldsInvalid ? true : undefined}
          aria-describedby={fieldsInvalid ? "register-error" : undefined}
        />
        <AuthField
          id="password"
          label={t("auth.field.password")}
          type="password"
          autoComplete="new-password"
          required
          minLength={8}
          placeholder={t("auth.field.passwordMin")}
          value={password}
          onChange={(e) => {
            setPassword(e.target.value);
            setError(null);
          }}
          aria-invalid={passwordInvalid ? true : undefined}
          aria-describedby={passwordInvalid ? "register-error" : undefined}
        />

        <div className="auth-check auth-check-top">
          <input
            ref={consentRef}
            id="consent"
            type="checkbox"
            checked={consent}
            aria-required="true"
            aria-invalid={consentInvalid ? true : undefined}
            aria-describedby={consentInvalid ? "consent-links register-error" : "consent-links"}
            onChange={(e) => {
              setConsent(e.target.checked);
              if (errorOn === "consent") setError(null);
            }}
          />
          <div className="auth-check-body">
            <label htmlFor="consent">{t("auth.consent.text", { terms: t("auth.consent.terms"), privacy: t("auth.consent.privacy") })}</label>
            <ConsentLinks />
          </div>
        </div>

        <AuthError id="register-error" error={error} />

        <button type="submit" disabled={loading} className="ds-btn ds-btn-lg" style={{ width: "100%" }}>
          <span>{loading ? t("auth.register.submitting") : t("auth.register.submit")}</span>
          <Icon name="next" />
        </button>

        <AuthSwitch text={t("auth.register.haveAccount")} href={authPathWithNext("/login", next)} link={t("auth.register.loginLink")} />
      </form>
    </AuthLayout>
  );
}
