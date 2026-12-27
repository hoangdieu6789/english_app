"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { authApi, authErrorMessage, type InviteCheck } from "@/lib/auth-api";
import { MAX_PASSWORD_BYTES, passwordTooLong } from "@/lib/password";
import { useSessionStore } from "@/lib/session-store";
import { useRedirectIfSignedIn } from "@/lib/use-redirect-if-signed-in";
import { saveLang, useI18n } from "@/lib/i18n";
import { AuthError, AuthField, AuthLayout, AuthSwitch } from "@/components/auth-layout";
import { Icon } from "@/components/icon";

/** The consent sentence with [terms] / [privacy] turned into links (new tab, so the form
 * keeps what was typed). */
function ConsentText() {
  const { t } = useI18n();
  const parts = t("auth.consent.text").split(/(\[terms\]|\[privacy\])/);
  return (
    <>
      {parts.map((p, i) =>
        p === "[terms]" || p === "[privacy]" ? (
          <Link key={i} href={p === "[terms]" ? "/terms" : "/privacy"} target="_blank" rel="noopener" className="auth-check-link">
            {t(p === "[terms]" ? "auth.consent.terms" : "auth.consent.privacy")}
            <span className="ds-sr-only"> {t("auth.consent.newTab")}</span>
          </Link>
        ) : (
          p
        ),
      )}
    </>
  );
}

export default function RegisterPage() {
  const router = useRouter();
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
  const consentRef = useRef<HTMLInputElement>(null);
  // Invite link (/register?invite=...): read once on the client; the API checks it.
  const [invite, setInvite] = useState("");
  const [inviteInfo, setInviteInfo] = useState<InviteCheck | null>(null);
  useRedirectIfSignedIn();
  useEffect(() => {
    const token = new URLSearchParams(window.location.search).get("invite")?.trim() ?? "";
    if (!token) return;
    setInvite(token);
    authApi.checkInvite(token).then(setInviteInfo, (err) => setError(authErrorMessage(err, "register", t)));
    // Only on the first render: the link does not change while the page is open.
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
      router.replace("/welcome");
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
            aria-describedby={consentInvalid ? "register-error" : undefined}
            onChange={(e) => {
              setConsent(e.target.checked);
              if (errorOn === "consent") setError(null);
            }}
          />
          <label htmlFor="consent">
            <ConsentText />
          </label>
        </div>

        <AuthError id="register-error" error={error} />

        <button type="submit" disabled={loading} className="ds-btn ds-btn-lg" style={{ width: "100%" }}>
          <span>{loading ? t("auth.register.submitting") : t("auth.register.submit")}</span>
          <Icon name="next" />
        </button>

        <AuthSwitch text={t("auth.register.haveAccount")} href="/login" link={t("auth.register.loginLink")} />
      </form>
    </AuthLayout>
  );
}
