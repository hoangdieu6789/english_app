"use client";

// Pieces shared by the teacher pages (SUB-001 P4): the copy button, the join-code card and the
// learners' summary table. Summary only: the table has no audio, transcript or answer column.

import { useState } from "react";
import Link from "next/link";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { EmptyState } from "@/components/empty-state";
import { Icon } from "@/components/icon";
import { InlineConfirm, useFocusReturn } from "@/components/admin/admin-ui";
import { bandText, formatClassCode, isInactive, sortMembers } from "@/lib/classes";
import { teacherApi, type MemberSummary, type TeacherClass } from "@/lib/classes-api";
import { useI18n } from "@/lib/i18n";
import { queryKeys } from "@/lib/query-keys";

/** Shown to accounts that are not teachers (the API refuses them anyway: 403). */
export function TeacherOnly() {
  const { t } = useI18n();
  return (
    <div className="ds-card">
      <EmptyState
        icon="users"
        title={t("teacher.notAllowed.title")}
        body={t("teacher.notAllowed.body")}
        action={
          <Link href="/dashboard" className="ds-btn ds-btn-outline ds-btn-sm">
            <Icon name="home" />
            <span>{t("admin.notAllowed.home")}</span>
          </Link>
        }
      />
    </div>
  );
}

export function CopyBtn({ value, label }: { value: string; label: string }) {
  const { t } = useI18n();
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      className="ds-btn ds-btn-outline ds-btn-sm"
      onClick={() => {
        void navigator.clipboard?.writeText(value).then(() => {
          setDone(true);
          setTimeout(() => setDone(false), 1500);
        });
      }}
    >
      <Icon name={done ? "check" : "copy"} />
      <span aria-live="polite">{done ? t("teacher.code.copied") : label}</span>
    </button>
  );
}

/** The date in the reader's language, or "Never". */
export function useDate() {
  const { t, locale } = useI18n();
  return (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleDateString(locale, { day: "2-digit", month: "2-digit", year: "numeric" }) : t("classes.never"));
}

export function useClassRefresh() {
  const qc = useQueryClient();
  return () => qc.invalidateQueries({ queryKey: queryKeys.teacherClasses() });
}

/** Join code: the code and the link to copy, a new code, joining off. */
export function CodeCard({ cls }: { cls: TeacherClass }) {
  const { t } = useI18n();
  const date = useDate();
  const refresh = useClassRefresh();
  const [error, setError] = useState("");
  const change = useMutation({
    mutationFn: (what: "new" | "off") => (what === "new" ? teacherApi.newCode(cls.id) : teacherApi.disableCode(cls.id)),
    onSuccess: () => {
      setError("");
      void refresh();
    },
    onError: () => setError(t("teacher.code.failed")),
  });
  const busy = change.isPending;
  return (
    <section className="ds-card ds-section" aria-labelledby="cls-code-title">
      <h2 id="cls-code-title" className="ds-section-title">
        {t("teacher.code.title")}
      </h2>
      {cls.archived ? (
        <p className="ds-hint">{t("teacher.code.archivedBody")}</p>
      ) : cls.joinCode ? (
        <>
          <div className="cls-code" aria-label={`${t("classes.code")}: ${cls.joinCode.split("").join(" ")}`}>
            {formatClassCode(cls.joinCode)}
          </div>
          {cls.joinCodeExpiresAt && <p className="ds-hint">{t("teacher.code.until", { date: date(cls.joinCodeExpiresAt) })}</p>}
          {cls.joinLink && <p className="cls-link adm-mono">{cls.joinLink}</p>}
          <p className="ds-hint">{t("teacher.code.hint")}</p>
          <div className="cls-actions">
            <CopyBtn value={cls.joinCode} label={t("teacher.code.copyCode")} />
            {cls.joinLink && <CopyBtn value={cls.joinLink} label={t("teacher.code.copyLink")} />}
            <button type="button" className="ds-btn ds-btn-outline ds-btn-sm" aria-disabled={busy || undefined} aria-describedby="cls-new-hint" onClick={() => !busy && change.mutate("new")}>
              <Icon name={busy && change.variables === "new" ? "loading" : "refresh"} spin={busy && change.variables === "new"} />
              <span>{t("teacher.code.new")}</span>
            </button>
            <button type="button" className="ds-btn ds-btn-text ds-btn-sm" aria-disabled={busy || undefined} onClick={() => !busy && change.mutate("off")}>
              <Icon name="lock" />
              <span>{t("teacher.code.off")}</span>
            </button>
          </div>
          <p id="cls-new-hint" className="ds-hint">
            {t("teacher.code.newHint")}
          </p>
        </>
      ) : (
        <>
          <p className="ds-hint">{t("teacher.code.offBody")}</p>
          <div className="cls-actions">
            <button type="button" className="ds-btn ds-btn-sm" aria-disabled={busy || undefined} onClick={() => !busy && change.mutate("new")}>
              <Icon name={busy ? "loading" : "link"} spin={busy} />
              <span>{t("teacher.code.make")}</span>
            </button>
          </div>
        </>
      )}
      {error && (
        <p role="alert" className="cls-error">
          {error}
        </p>
      )}
    </section>
  );
}

/** An e-mail that may wrap after the "@" (not in the middle of a word). */
function EmailText({ email }: { email: string }) {
  const at = email.indexOf("@");
  if (at < 0) return <>{email}</>;
  return (
    <>
      {email.slice(0, at)}
      <wbr />
      {email.slice(at)}
    </>
  );
}

/** The learners' summary table (current members only, counted from when each joined). */
export function MemberTable({ classId, members }: { classId: string; members: MemberSummary[] }) {
  const { t } = useI18n();
  const date = useDate();
  const refresh = useClassRefresh();
  const focus = useFocusReturn();
  const [confirm, setConfirm] = useState<string | null>(null);
  const [error, setError] = useState("");
  const remove = useMutation({
    mutationFn: (userId: string) => teacherApi.removeMember(classId, userId),
    onSuccess: () => {
      setConfirm(null);
      setError("");
      void refresh();
    },
    onError: () => setError(t("teacher.remove.failed")),
  });
  const none = t("classes.none");
  const rows = sortMembers(members);
  const confirmed = rows.find((m) => m.userId === confirm);
  return (
    <>
      <table className="adm-table cls-table" aria-labelledby="cls-members-title">
        <thead>
          <tr>
            <th scope="col">{t("teacher.col.learner")}</th>
            <th scope="col" className="adm-num">
              {t("teacher.col.streak")}
            </th>
            <th scope="col" className="adm-num">
              {t("teacher.col.answers")}
            </th>
            <th scope="col" className="adm-num">
              {t("teacher.col.score")}
            </th>
            <th scope="col" className="adm-num">
              {t("teacher.col.band")}
            </th>
            <th scope="col">{t("teacher.col.lastActive")}</th>
            <th scope="col">
              <span className="ds-sr-only">{t("teacher.col.actions")}</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((m) => {
            const band = bandText(m.bandEstimate30d);
            const inactive = isInactive(m.lastActiveAt);
            return (
              <tr key={m.userId}>
                <th scope="row" className="cls-email">
                  <span className="cls-cell-stack">
                    <span>
                      <EmailText email={m.email} />
                    </span>
                    <span className="cls-sub">{t("myClasses.joined", { date: date(m.joinedAt) })}</span>
                  </span>
                </th>
                <td data-label={t("teacher.col.streak")} className="adm-num">
                  {t("teacher.streakDays", { n: m.streak })}
                </td>
                <td data-label={t("teacher.col.answers")} className="adm-num">
                  <span aria-hidden>{t("teacher.answers", { week: m.attempts7d, month: m.attempts30d })}</span>
                  <span className="ds-sr-only">{t("teacher.answersLabel", { week: m.attempts7d, month: m.attempts30d })}</span>
                </td>
                <td data-label={t("teacher.col.score")} className="adm-num">
                  {m.avgScore30d ?? none}
                </td>
                <td data-label={t("teacher.col.band")} className="adm-num">
                  {band ?? none}
                </td>
                <td data-label={t("teacher.col.lastActive")} className="adm-date">
                  <span className="cls-cell-stack">
                    <span>{date(m.lastActiveAt)}</span>
                    {inactive && (
                      <span className="adm-chip" data-tone="warning">
                        {t("teacher.inactive")}
                      </span>
                    )}
                  </span>
                </td>
                <td>
                  <button
                    ref={focus.ref(m.userId)}
                    type="button"
                    className="ds-btn ds-btn-text ds-btn-sm"
                    aria-label={t("teacher.removeLabel", { email: m.email })}
                    aria-expanded={confirm === m.userId}
                    onClick={() => {
                      setError("");
                      setConfirm(m.userId);
                    }}
                  >
                    <Icon name="close" />
                    <span>{t("teacher.remove")}</span>
                  </button>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {confirmed && (
        <InlineConfirm
          question={t("teacher.remove.question", { email: confirmed.email })}
          action={t("teacher.remove")}
          busy={remove.isPending}
          error={error}
          onConfirm={() => remove.mutate(confirmed.userId)}
          onCancel={() => {
            setConfirm(null);
            focus.ask(confirmed.userId);
          }}
        />
      )}
    </>
  );
}
