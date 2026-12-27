"use client";

import { Suspense, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { authApi, authErrorMessage } from "@/lib/auth-api";
import { MAX_PASSWORD_BYTES, passwordTooLong } from "@/lib/password";
import { AuthCard } from "@/components/auth-card";
import { AuthError, AuthField } from "@/components/auth-layout";
import { useI18n } from "@/lib/i18n";

function ResetPasswordForm() {
  const router = useRouter();
  const { t } = useI18n();
  const token = useSearchParams().get("token") ?? "";
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState<string | null>(null);
  // Which field the error is about: the new password for "too long", the repeat for a mismatch,
  // both for a server answer.
  const [errorField, setErrorField] = useState<"new" | "confirm" | "both">("both");
  const [loading, setLoading] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (password !== confirm) {
      setErrorField("confirm");
      setError(t("auth.reset.mismatch"));
      return;
    }
    if (passwordTooLong(password)) {
      setErrorField("new");
      setError(t("auth.error.passwordTooLong", { max: MAX_PASSWORD_BYTES }));
      return;
    }
    setError(null);
    setErrorField("both");
    setLoading(true);
    try {
      await authApi.resetPassword(token, password);
      router.replace("/login?reset=1");
    } catch (err) {
      setError(authErrorMessage(err, "reset", t));
    } finally {
      setLoading(false);
    }
  }

  const marks = (field: "new" | "confirm") =>
    error && (errorField === "both" || errorField === field)
      ? { "aria-invalid": true, "aria-describedby": "reset-error" }
      : {};

  if (!token) {
    return (
      <p style={{ fontSize: "var(--text-sm)", color: "var(--ds-danger)" }}>
        {t("auth.reset.missingToken")}
      </p>
    );
  }
  return (
    <form onSubmit={handleSubmit} style={{ display: "flex", flexDirection: "column", gap: 18 }}>
      <AuthField
        id="new-password"
        label={t("auth.reset.newPassword")}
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
        {...marks("new")}
      />
      <AuthField
        id="confirm-password"
        label={t("auth.reset.confirmPassword")}
        type="password"
        autoComplete="new-password"
        required
        minLength={8}
        value={confirm}
        onChange={(e) => {
          setConfirm(e.target.value);
          setError(null);
        }}
        {...marks("confirm")}
      />
      <AuthError id="reset-error" error={error} />
      <button type="submit" disabled={loading} className="ds-btn ds-btn-lg" style={{ width: "100%" }}>
        <span>{loading ? t("common.saving") : t("auth.reset.submit")}</span>
      </button>
    </form>
  );
}

export default function ResetPasswordPage() {
  const { t } = useI18n();
  return (
    <AuthCard title={t("auth.reset.title")} subtitle={t("auth.reset.subtitle")}>
      <Suspense fallback={null}>
        <ResetPasswordForm />
      </Suspense>
    </AuthCard>
  );
}
