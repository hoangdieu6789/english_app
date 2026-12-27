"use client";

import { useRef, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { adminApi, INVITE_LABEL_RE, type CreatedInvite, type Invite } from "@/lib/admin-api";
import { queryKeys } from "@/lib/query-keys";
import { queryView } from "@/lib/query-state";
import { useI18n } from "@/lib/i18n";
import { canSetRoles } from "@/lib/roles";
import { EmptyState } from "@/components/empty-state";
import { ErrorState } from "@/components/error-state";
import { Icon } from "@/components/icon";
import { RadioButtons } from "@/components/radio-buttons";
import { Loading, SkeletonRows } from "@/components/skeleton";
import { InlineConfirm, RoleChip, useAdminRefresh, useFocusReturn, useWhen } from "./admin-ui";

const INVITE_TONE: Record<Invite["status"], string | undefined> = { active: "success", used: undefined, expired: "warning", revoked: "danger" };

// Invites tab: create an invite (optional e-mail, role, uses, days, note), copy its link once,
// see every invite with its status and revoke it.
export function AdminInvites({ myRole }: { myRole: string | undefined }) {
  const { t } = useI18n();
  const when = useWhen();
  const refresh = useAdminRefresh();
  const owner = canSetRoles(myRole);
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<"learner" | "admin">("learner");
  const [maxUses, setMaxUses] = useState(1);
  const [days, setDays] = useState(7);
  const [note, setNote] = useState("");
  // P1-a: cohort / channel label, copied to the new account (same rule as the API).
  const [label, setLabel] = useState("");
  const labelBad = label.trim() !== "" && !INVITE_LABEL_RE.test(label.trim());
  const [created, setCreated] = useState<CreatedInvite | null>(null);
  const [copy, setCopy] = useState<"" | "ok" | "failed">("");
  const [confirming, setConfirming] = useState<string | null>(null);
  const [status, setStatus] = useState("");
  const focusBack = useFocusReturn();
  const listRef = useRef<HTMLDivElement>(null);
  const adminInvite = role === "admin";

  const list = useQuery({ queryKey: queryKeys.adminInvites(), queryFn: adminApi.invites });
  const view = queryView(list);
  const create = useMutation({
    mutationFn: () => adminApi.createInvite({ email: email.trim(), role, maxUses: adminInvite ? 1 : maxUses, days, note: note.trim(), label: label.trim() }),
    onSuccess: (res) => {
      setCreated(res);
      setCopy("");
      setEmail("");
      setNote("");
      void refresh();
    },
  });
  const revoke = useMutation({
    mutationFn: (id: string) => adminApi.revokeInvite(id),
    onSuccess: () => {
      setConfirming(null);
      setStatus(t("admin.invites.revoked"));
      listRef.current?.focus();
      void refresh();
    },
  });

  async function copyLink() {
    if (!created) return;
    try {
      await navigator.clipboard.writeText(created.link);
      setCopy("ok");
    } catch {
      setCopy("failed");
    }
  }

  const invites = list.data?.invites ?? [];
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "var(--ds-page-gap)" }}>
      <section className="ds-card ds-section" aria-labelledby="adm-inv-new">
        <h2 id="adm-inv-new" className="ds-section-title">
          {t("admin.invites.new")}
        </h2>
        <form
          className="adm-form"
          onSubmit={(e) => {
            e.preventDefault();
            if (!create.isPending && !labelBad) create.mutate();
          }}
        >
          <label className="adm-field adm-wide">
            <span>{t("admin.invites.email")}</span>
            <input
              className="ds-input"
              type="email"
              autoComplete="off"
              value={email}
              required={adminInvite}
              maxLength={254}
              onChange={(e) => setEmail(e.target.value)}
              aria-describedby="adm-inv-email-hint"
            />
            <span id="adm-inv-email-hint" className="ds-hint" style={{ fontWeight: 450 }}>
              {adminInvite ? t("admin.invites.adminRule") : t("admin.invites.emailHint")}
            </span>
          </label>
          {owner && (
            <div className="adm-field adm-wide">
              <span id="adm-inv-role">{t("admin.invites.role")}</span>
              <RadioButtons
                label={t("admin.invites.role")}
                value={role}
                onChange={(v) => setRole(v)}
                options={[
                  { value: "learner", label: t("admin.role.learner") },
                  { value: "admin", label: t("admin.role.admin") },
                ]}
              />
            </div>
          )}
          <label className="adm-field">
            <span>{t("admin.invites.maxUses")}</span>
            <input
              className="ds-input"
              type="number"
              min={1}
              max={500}
              value={adminInvite ? 1 : maxUses}
              disabled={adminInvite}
              onChange={(e) => setMaxUses(Math.max(1, Math.min(500, Number(e.target.value) || 1)))}
            />
          </label>
          <label className="adm-field">
            <span>{t("admin.invites.days")}</span>
            <input className="ds-input" type="number" min={1} max={90} value={days} onChange={(e) => setDays(Math.max(1, Math.min(90, Number(e.target.value) || 1)))} />
          </label>
          <label className="adm-field adm-wide">
            <span>{t("admin.invites.label")}</span>
            <input
              className="ds-input"
              type="text"
              value={label}
              maxLength={40}
              autoComplete="off"
              spellCheck={false}
              placeholder="founding, tutor:lan"
              aria-invalid={labelBad || undefined}
              aria-describedby="adm-inv-label-hint"
              onChange={(e) => setLabel(e.target.value.toLowerCase())}
            />
            <span id="adm-inv-label-hint" className="ds-hint" style={{ fontWeight: 450, color: labelBad ? "var(--ds-danger)" : undefined }}>
              {labelBad ? t("admin.invites.labelBad") : t("admin.invites.labelHint")}
            </span>
          </label>
          <label className="adm-field adm-wide">
            <span>{t("admin.invites.note")}</span>
            <input className="ds-input" type="text" value={note} maxLength={200} onChange={(e) => setNote(e.target.value)} />
          </label>
          <div className="adm-wide" style={{ display: "flex", flexDirection: "column", gap: "var(--ds-space-2)" }}>
            <button type="submit" className="ds-btn" aria-disabled={create.isPending || undefined} style={{ alignSelf: "flex-start" }}>
              {create.isPending ? <Icon name="loading" spin /> : <Icon name="link" />}
              <span>{create.isPending ? t("admin.invites.creating") : t("admin.invites.create")}</span>
            </button>
            {create.isError && (
              <p role="alert" style={{ margin: 0, fontSize: "var(--text-sm)", color: "var(--ds-danger)" }}>
                {t("admin.invites.failed")}
              </p>
            )}
          </div>
        </form>
        {created && (
          <div role="status" style={{ display: "flex", flexDirection: "column", gap: "var(--ds-space-2)" }}>
            <p style={{ margin: 0, fontSize: "var(--text-sm)", fontWeight: 700 }}>{t("admin.invites.created")}</p>
            <div className="adm-link-box" aria-label={t("admin.invites.link")}>
              {created.link}
            </div>
            <div style={{ display: "flex", alignItems: "center", gap: "var(--ds-space-3)", flexWrap: "wrap" }}>
              <button type="button" className="ds-btn ds-btn-outline ds-btn-sm" onClick={() => void copyLink()}>
                <Icon name="copy" />
                <span>{t("admin.invites.copy")}</span>
              </button>
              {copy && (
                <span style={{ fontSize: "var(--text-sm)", color: copy === "ok" ? "var(--ds-success)" : "var(--ds-danger)" }}>
                  {copy === "ok" ? t("admin.invites.copied") : t("admin.invites.copyFailed")}
                </span>
              )}
            </div>
          </div>
        )}
      </section>

      <section className="ds-card ds-section" aria-labelledby="adm-inv-list">
        <h2 id="adm-inv-list" className="ds-section-title">
          {t("admin.invites.list")}
        </h2>
        <p role="status" className="ds-sr-only">
          {status}
        </p>
        {view.loading && (
          <Loading>
            <SkeletonRows rows={3} />
          </Loading>
        )}
        {view.failed && <ErrorState message={t("admin.invites.err")} onRetry={() => void list.refetch()} retrying={view.retrying} />}
        {list.data && invites.length === 0 && <EmptyState compact icon="link" title={t("admin.invites.empty")} body={t("admin.invites.emptyBody")} />}
        <div ref={listRef} tabIndex={-1} role="region" aria-labelledby="adm-inv-list" className="ds-rows" style={{ outline: "none" }}>
          {invites.map((inv) => (
            <div key={inv.id} style={{ padding: "var(--ds-space-3) 0", display: "flex", flexDirection: "column", gap: "var(--ds-space-2)" }}>
              <div style={{ display: "flex", alignItems: "center", gap: "var(--ds-space-2)", flexWrap: "wrap" }}>
                <span style={{ fontWeight: 700, fontSize: "var(--text-sm)", overflowWrap: "anywhere", flex: "1 1 200px" }}>{inv.email || t("admin.invites.anyone")}</span>
                <RoleChip role={inv.role} />
                {inv.label && (
                  <span className="adm-chip adm-mono" title={t("admin.invites.label")}>
                    {inv.label}
                  </span>
                )}
                <span className="adm-chip" data-tone={INVITE_TONE[inv.status]}>
                  {t(`admin.invites.status.${inv.status}`)}
                </span>
              </div>
              <div style={{ fontSize: "var(--text-xs)", color: "var(--ds-text-muted)", display: "flex", gap: "var(--ds-space-3)", flexWrap: "wrap" }}>
                <span>{t("admin.invites.uses", { uses: inv.uses, max: inv.maxUses })}</span>
                <span>{t("admin.invites.expires", { date: when(inv.expiresAt) })}</span>
                {inv.createdByEmail && <span>{t("admin.invites.by", { email: inv.createdByEmail })}</span>}
                {inv.note && <span>“{inv.note}”</span>}
              </div>
              {inv.status === "active" &&
                (confirming === inv.id ? (
                  <InlineConfirm
                    question={t("admin.invites.revokeConfirm")}
                    action={t("admin.invites.revoke")}
                    busy={revoke.isPending}
                    error={revoke.isError ? t("admin.invites.revokeFailed") : ""}
                    onConfirm={() => revoke.mutate(inv.id)}
                    onCancel={() => {
                      setConfirming(null);
                      revoke.reset();
                      focusBack.ask(inv.id);
                    }}
                  />
                ) : (
                  <button
                    ref={focusBack.ref(inv.id)}
                    type="button"
                    className="ds-btn ds-btn-outline ds-btn-sm"
                    style={{ alignSelf: "flex-start" }}
                    onClick={() => {
                      revoke.reset();
                      setConfirming(inv.id);
                    }}
                  >
                    <Icon name="close" />
                    <span>{t("admin.invites.revoke")}</span>
                  </button>
                ))}
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
