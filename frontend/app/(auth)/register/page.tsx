"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { authApi, authErrorMessage } from "@/lib/auth-api";
import { MAX_PASSWORD_BYTES, passwordTooLong } from "@/lib/password";
import { useSessionStore } from "@/lib/session-store";
import { useRedirectIfSignedIn } from "@/lib/use-redirect-if-signed-in";
import { saveLang, useI18n } from "@/lib/i18n";
import { AuthError, AuthField, AuthLayout, AuthSwitch } from "@/components/auth-layout";
import { Icon } from "@/components/icon";

export default function RegisterPage() {
  const router = useRouter();
  const { t, lang } = useI18n();
  const setUser = useSessionStore((s) => s.setUser);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  // Which field the error is about: only the password for "too long", both for a server answer.
  const [onlyPassword, setOnlyPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  useRedirectIfSignedIn();

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (passwordTooLong(password)) {
      setOnlyPassword(true);
      setError(t("auth.error.passwordTooLong", { max: MAX_PASSWORD_BYTES }));
      return;
    }
    setError(null);
    setOnlyPassword(false);
    setLoading(true);
    try {
      // The API signs the new learner in, so go straight into the app.
      setUser(await authApi.register(email, password));
      // Store the language picked on this page on the new account.
      await saveLang(lang);
      router.replace("/welcome");
    } catch (err) {
      setError(authErrorMessage(err, "register", t));
    } finally {
      setLoading(false);
    }
  }

  return (
    <AuthLayout heroTitle={t("auth.register.tagline")} heroIntro={t("auth.register.intro")} title={t("auth.register.title")} subtitle={t("auth.register.subtitle")}>
      <form onSubmit={handleSubmit} style={{ display: "flex", flexDirection: "column", gap: 18 }}>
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
          aria-invalid={error && !onlyPassword ? true : undefined}
          aria-describedby={error && !onlyPassword ? "register-error" : undefined}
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
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? "register-error" : undefined}
        />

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
