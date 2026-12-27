"use client";

// Small pieces shared by the admin console pages (app/admin): role / status chips, the pager,
// the "not allowed" state and the inline confirm of a destructive action.

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useI18n } from "@/lib/i18n";
import { queryKeys } from "@/lib/query-keys";
import { EmptyState } from "@/components/empty-state";
import { Icon } from "@/components/icon";
import type { MessageKey } from "@/lib/i18n/languages";

export function roleKey(role: string): MessageKey {
  return (["owner", "admin", "teacher", "learner"].includes(role) ? `admin.role.${role}` : "admin.role.learner") as MessageKey;
}

export function RoleChip({ role }: { role: string }) {
  const { t } = useI18n();
  return (
    <span className="adm-chip" data-tone={role === "owner" || role === "admin" ? "primary" : undefined}>
      {t(roleKey(role))}
    </span>
  );
}

export function StatusChip({ status }: { status: string }) {
  const { t } = useI18n();
  return (
    <span className="adm-chip" data-tone={status === "disabled" ? "danger" : "success"}>
      {t(status === "disabled" ? "admin.status.disabled" : "admin.status.active")}
    </span>
  );
}

/** P1-c: activated = at least one scored answer; the title has the date of the first one. */
export function ActivatedChip({ at }: { at: string | null }) {
  const { t, locale } = useI18n();
  return (
    <span
      className="adm-chip"
      data-tone={at ? "success" : undefined}
      title={at ? t("admin.users.activatedOn", { date: new Date(at).toLocaleDateString(locale) }) : undefined}
    >
      {t(at ? "admin.users.activated.yes" : "admin.users.activated.no")}
    </span>
  );
}

/** Date and time in the reader's language, or "Never" for null. */
export function useWhen() {
  const { t, locale } = useI18n();
  return (iso: string | null | undefined) =>
    iso ? new Date(iso).toLocaleString(locale, { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" }) : t("admin.never");
}

/** The date only (no time), for table columns. */
export function useDay() {
  const { t, locale } = useI18n();
  return (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleDateString(locale, { day: "2-digit", month: "2-digit", year: "numeric" }) : t("admin.never"));
}

/** Refetch every admin query after a change (lists, the user, stats, the audit log). */
export function useAdminRefresh() {
  const qc = useQueryClient();
  return () => qc.invalidateQueries({ queryKey: queryKeys.admin() });
}

export function Pager({ page, total, pageSize, onPage }: { page: number; total: number; pageSize: number; onPage: (p: number) => void }) {
  const { t } = useI18n();
  const pages = Math.max(1, Math.ceil(total / pageSize));
  if (pages <= 1) return null;
  return (
    <nav className="adm-pager" aria-label={t("admin.pager")}>
      <button type="button" className="ds-btn ds-btn-outline ds-btn-sm" disabled={page <= 1} onClick={() => onPage(page - 1)}>
        <Icon name="back" />
        <span>{t("admin.prev")}</span>
      </button>
      <span aria-live="polite" style={{ fontSize: "var(--text-sm)", color: "var(--ds-text-secondary)" }}>
        {t("admin.page", { page, pages })}
      </span>
      <button type="button" className="ds-btn ds-btn-outline ds-btn-sm" disabled={page >= pages} onClick={() => onPage(page + 1)}>
        <span>{t("admin.next")}</span>
        <Icon name="next" />
      </button>
    </nav>
  );
}

export function NotAllowed() {
  const { t } = useI18n();
  return (
    <div className="ds-card">
      <EmptyState
        title={t("admin.notAllowed.title")}
        body={t("admin.notAllowed.body")}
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

/**
 * Put the focus back on the button that opened an inline confirm once it is on screen again
 * (it mounts after the confirm closes, so focusing it in the click handler would miss it).
 * Call ask(key) on close; the element registered under that key gets the focus after render.
 */
export function useFocusReturn() {
  const els = useRef<Record<string, HTMLElement | null>>({});
  const [pending, setPending] = useState<string | null>(null);
  useEffect(() => {
    if (pending === null) return;
    els.current[pending]?.focus();
    setPending(null);
  }, [pending]);
  return {
    ref: (key: string) => (el: HTMLElement | null) => {
      els.current[key] = el;
    },
    ask: (key: string) => setPending(key),
  };
}

/**
 * The confirm of a destructive action inside its card (docs/design-system.md): the question,
 * Cancel (focused first) and the action. Escape or Cancel closes it and the caller puts the
 * focus back on the button that opened it; while it works the buttons are aria-disabled.
 */
export function InlineConfirm({
  question,
  action,
  busy,
  error,
  onConfirm,
  onCancel,
  children,
}: {
  question: string;
  action: string;
  busy: boolean;
  error: string;
  onConfirm: () => void;
  onCancel: () => void;
  children?: React.ReactNode;
}) {
  const { t } = useI18n();
  const cancelRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    cancelRef.current?.focus();
  }, []);
  return (
    <div
      role="group"
      aria-label={question}
      onKeyDown={(e) => {
        if (e.key === "Escape" && !busy) {
          e.stopPropagation();
          onCancel();
        }
      }}
      style={{ display: "flex", flexDirection: "column", gap: "var(--ds-space-3)", padding: "var(--ds-space-3)", borderRadius: "var(--ds-radius-lg)", background: "var(--ds-surface-muted)" }}
    >
      <p style={{ margin: 0, fontSize: "var(--text-sm)", fontWeight: 700 }}>{question}</p>
      {children}
      <div style={{ display: "flex", gap: "var(--ds-space-2)", flexWrap: "wrap" }}>
        <button ref={cancelRef} type="button" className="ds-btn ds-btn-outline ds-btn-sm" aria-disabled={busy || undefined} onClick={() => !busy && onCancel()}>
          {t("admin.cancel")}
        </button>
        <button type="button" className="ds-btn ds-btn-danger ds-btn-sm" aria-disabled={busy || undefined} onClick={() => !busy && onConfirm()}>
          {busy && <Icon name="loading" spin />}
          <span>{action}</span>
        </button>
      </div>
      {error && (
        <p role="alert" style={{ margin: 0, fontSize: "var(--text-sm)", color: "var(--ds-danger)" }}>
          {error}
        </p>
      )}
    </div>
  );
}
