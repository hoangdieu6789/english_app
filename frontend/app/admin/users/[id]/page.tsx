"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { AppShell } from "@/components/app-shell";
import { AdminAudit } from "@/components/admin/admin-audit";
import { InlineConfirm, NotAllowed, RoleChip, StatusChip, roleKey, useAdminRefresh, useFocusReturn, useWhen } from "@/components/admin/admin-ui";
import { EmptyState } from "@/components/empty-state";
import { ErrorState } from "@/components/error-state";
import { Icon, IconTile, type IconName } from "@/components/icon";
import { RadioButtons } from "@/components/radio-buttons";
import { Loading, SkeletonCard } from "@/components/skeleton";
import { adminApi, type AdminUserDetail } from "@/lib/admin-api";
import { meQuery } from "@/lib/auth-api";
import { UserBillingCard } from "@/components/admin/admin-billing";
import { useI18n } from "@/lib/i18n";
import { LANGUAGES } from "@/lib/i18n/languages";
import { queryKeys } from "@/lib/query-keys";
import { isClientError, queryView } from "@/lib/query-state";
import { actBlock, ASSIGNABLE_ROLES, canSetRoles, isStaff } from "@/lib/roles";

function Usage({ d }: { d: AdminUserDetail }) {
  const { t } = useI18n();
  const when = useWhen();
  const u = d.usage;
  const tiles: { icon: IconName; label: string; value: number; note?: string }[] = [
    {
      icon: "practice",
      label: t("admin.usage.attempts"),
      value: u.attemptsTotal,
      note: `${t("admin.usage.attempts7d", { n: u.attempts7d })} · ${u.lastAttemptAt ? t("admin.usage.lastAttempt", { date: when(u.lastAttemptAt) }) : t("admin.usage.noAttempt")}`,
    },
    { icon: "headphones", label: t("admin.usage.lessons"), value: u.lessons },
    { icon: "review", label: t("admin.usage.words"), value: u.reviewWords },
    { icon: "games", label: t("admin.usage.games"), value: u.gamePlays },
  ];
  return (
    <section aria-labelledby="adm-usage">
      <h2 id="adm-usage" className="ds-sr-only">
        {t("admin.user.usage")}
      </h2>
      <div className="ds-stat-grid">
        {tiles.map((x) => (
          <div key={x.label} className="ds-card">
            <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
              <IconTile name={x.icon} />
              <span style={{ fontSize: "var(--text-sm)", color: "var(--ds-text-muted)" }}>{x.label}</span>
            </div>
            <div style={{ font: "700 var(--text-3xl)/1.3 var(--font-display)", marginTop: 6 }}>{x.value}</div>
            {x.note && <div style={{ fontSize: "var(--text-xs)", color: "var(--ds-text-muted)", marginTop: 2 }}>{x.note}</div>}
          </div>
        ))}
      </div>
    </section>
  );
}

function Profile({ d }: { d: AdminUserDetail }) {
  const { t } = useI18n();
  const when = useWhen();
  const u = d.user;
  const lang = LANGUAGES.find((l) => l.code === u.lang)?.label ?? u.lang;
  const band = (v: number | null) => (v == null ? "—" : v.toFixed(1));
  return (
    <section className="ds-card ds-section" aria-labelledby="adm-profile">
      <div className="ds-section-head">
        <h2 id="adm-profile" className="ds-section-title">
          {t("admin.user.profile")}
        </h2>
        <span style={{ display: "inline-flex", gap: "var(--ds-space-2)" }}>
          <RoleChip role={u.role} />
          <StatusChip status={u.status} />
        </span>
      </div>
      <dl className="adm-dl">
        <dt>{t("admin.user.email")}</dt>
        <dd>{u.email}</dd>
        <dt>{t("admin.user.created")}</dt>
        <dd>{when(u.createdAt)}</dd>
        <dt>{t("admin.user.lastSeen")}</dt>
        <dd>{when(u.lastSeenAt)}</dd>
        <dt>{t("admin.user.lang")}</dt>
        <dd>{lang}</dd>
        <dt>{t("admin.user.band")}</dt>
        <dd>
          {band(u.selfBand)} → {band(u.targetBand)}
        </dd>
        <dt>{t("admin.user.dailyGoal")}</dt>
        <dd>{t("admin.user.dailyGoalValue", { n: u.dailyGoal })}</dd>
        <dt>{t("admin.user.source")}</dt>
        <dd className={u.signupSource ? "adm-mono" : undefined}>{u.signupSource ?? t("admin.users.noSource")}</dd>
        <dt>{t("admin.user.activated")}</dt>
        <dd>{d.usage.activatedAt ? when(d.usage.activatedAt) : t("admin.users.activated.no")}</dd>
        <dt>{t("admin.user.terms")}</dt>
        <dd>{u.termsAcceptedAt ? t("admin.user.termsValue", { date: when(u.termsAcceptedAt), version: u.termsVersion ?? "" }) : t("admin.user.termsNone")}</dd>
      </dl>
    </section>
  );
}

/** Role, status and sessions: the actions an admin can take on this account. */
type Notices = { role: string; status: string };

function Actions({ d, myRole, myId, notices, setNotices }: { d: AdminUserDetail; myRole: string | undefined; myId: string | undefined; notices: Notices; setNotices: (n: Notices) => void }) {
  const { t } = useI18n();
  const when = useWhen();
  const refresh = useAdminRefresh();
  const u = d.user;
  const block = actBlock(myRole, myId, u.role, u.id);
  const blockLine = block === "self" ? t("admin.block.self") : block === "rank" ? t("admin.block.rank") : "";
  const [role, setRole] = useState(u.role);
  const [roleReason, setRoleReason] = useState("");
  const roleMsg = notices.role;
  const setRoleMsg = (role: string) => setNotices({ role, status: "" });
  const [confirm, setConfirm] = useState<"" | "disable" | "sessions">("");
  const [reason, setReason] = useState("");
  const statusMsg = notices.status;
  const setStatusMsg = (status: string) => setNotices({ role: "", status });
  const focusBack = useFocusReturn();

  const saveRole = useMutation({
    mutationFn: () => adminApi.setRole(u.id, role, roleReason.trim()),
    onSuccess: () => {
      setRoleMsg(t("admin.roleCard.saved", { role: t(roleKey(role)) }));
      setRoleReason("");
      void refresh();
    },
  });
  const status = useMutation({
    mutationFn: (op: "disable" | "enable") => (op === "disable" ? adminApi.disable(u.id, reason.trim()) : adminApi.enable(u.id)),
    onSuccess: (_, op) => {
      setConfirm("");
      setReason("");
      setStatusMsg(op === "disable" ? t("admin.statusCard.disabled") : t("admin.statusCard.enabled"));
      void refresh();
    },
  });
  const sessions = useMutation({
    mutationFn: () => adminApi.revokeSessions(u.id),
    onSuccess: () => {
      setConfirm("");
      setStatusMsg(t("admin.sessions.done"));
      void refresh();
    },
  });

  const roleAllowed = canSetRoles(myRole) && !block && ASSIGNABLE_ROLES.includes(u.role as (typeof ASSIGNABLE_ROLES)[number]);
  const roleHint = !canSetRoles(myRole) ? t("admin.roleCard.ownerOnly") : blockLine;

  return (
    <>
      <section className="ds-card ds-section" aria-labelledby="adm-role">
        <h2 id="adm-role" className="ds-section-title">
          {t("admin.roleCard.title")}
        </h2>
        <p className="ds-hint">{t("admin.roleCard.what")}</p>
        {roleAllowed ? (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              setRoleMsg("");
              if (!saveRole.isPending && role !== u.role) saveRole.mutate();
            }}
            style={{ display: "flex", flexDirection: "column", gap: "var(--ds-space-3)" }}
          >
            <RadioButtons label={t("admin.roleCard.label")} value={role} onChange={(v) => setRole(v)} options={ASSIGNABLE_ROLES.map((r) => ({ value: r, label: t(roleKey(r)) }))} />
            <label className="adm-field">
              <span>{t("admin.reason")}</span>
              <input className="ds-input" type="text" maxLength={200} value={roleReason} onChange={(e) => setRoleReason(e.target.value)} />
            </label>
            <button type="submit" className="ds-btn" style={{ alignSelf: "flex-start" }} aria-disabled={saveRole.isPending || role === u.role || undefined}>
              {saveRole.isPending && <Icon name="loading" spin />}
              <span>{saveRole.isPending ? t("admin.roleCard.saving") : t("admin.roleCard.save")}</span>
            </button>
          </form>
        ) : (
          <p style={{ margin: 0, fontSize: "var(--text-sm)", color: "var(--ds-text-secondary)" }}>{roleHint}</p>
        )}
        <p role="status" style={{ margin: 0, fontSize: "var(--text-sm)", color: "var(--ds-success)" }}>
          {roleMsg}
        </p>
        {saveRole.isError && (
          <p role="alert" style={{ margin: 0, fontSize: "var(--text-sm)", color: "var(--ds-danger)" }}>
            {t("admin.roleCard.failed")}
          </p>
        )}
      </section>

      <section className="ds-card ds-section" aria-labelledby="adm-status">
        <h2 id="adm-status" className="ds-section-title">
          {t("admin.statusCard.title")}
        </h2>
        <p style={{ margin: 0, fontSize: "var(--text-sm)" }}>
          {u.status === "disabled" ? t("admin.statusCard.disabledLine", { date: when(u.disabledAt) }) : t("admin.statusCard.activeLine")}
        </p>
        <p style={{ margin: 0, fontSize: "var(--text-sm)", color: "var(--ds-text-secondary)" }}>{t("admin.sessions.line", { n: d.usage.liveSessions })}</p>
        {block ? (
          <p style={{ margin: 0, fontSize: "var(--text-sm)", color: "var(--ds-text-secondary)" }}>{blockLine}</p>
        ) : confirm === "disable" ? (
          <InlineConfirm
            question={t("admin.statusCard.confirm", { email: u.email })}
            action={t("admin.statusCard.confirmBtn")}
            busy={status.isPending}
            error={status.isError ? t("admin.statusCard.failed") : ""}
            onConfirm={() => status.mutate("disable")}
            onCancel={() => {
              setConfirm("");
              status.reset();
              focusBack.ask("disable");
            }}
          >
            <label className="adm-field">
              <span>{t("admin.reason")}</span>
              <input className="ds-input" type="text" maxLength={200} value={reason} onChange={(e) => setReason(e.target.value)} />
            </label>
          </InlineConfirm>
        ) : confirm === "sessions" ? (
          <InlineConfirm
            question={t("admin.sessions.confirm", { email: u.email })}
            action={t("admin.sessions.confirmBtn")}
            busy={sessions.isPending}
            error={sessions.isError ? t("admin.sessions.failed") : ""}
            onConfirm={() => sessions.mutate()}
            onCancel={() => {
              setConfirm("");
              sessions.reset();
              focusBack.ask("sessions");
            }}
          />
        ) : (
          <div style={{ display: "flex", gap: "var(--ds-space-2)", flexWrap: "wrap" }}>
            {u.status === "disabled" ? (
              <button type="button" className="ds-btn ds-btn-sm" aria-disabled={status.isPending || undefined} onClick={() => !status.isPending && status.mutate("enable")}>
                {status.isPending ? <Icon name="loading" spin /> : <Icon name="enable" />}
                <span>{t("admin.statusCard.enable")}</span>
              </button>
            ) : (
              <button
                ref={focusBack.ref("disable")}
                type="button"
                className="ds-btn ds-btn-outline ds-btn-sm"
                onClick={() => {
                  status.reset();
                  setStatusMsg("");
                  setConfirm("disable");
                }}
              >
                <Icon name="disable" />
                <span>{t("admin.statusCard.disable")}</span>
              </button>
            )}
            <button
              ref={focusBack.ref("sessions")}
              type="button"
              className="ds-btn ds-btn-outline ds-btn-sm"
              onClick={() => {
                sessions.reset();
                setStatusMsg("");
                setConfirm("sessions");
              }}
            >
              <Icon name="logout" />
              <span>{t("admin.sessions.revoke")}</span>
            </button>
          </div>
        )}
        <p role="status" style={{ margin: 0, fontSize: "var(--text-sm)", color: "var(--ds-success)" }}>
          {statusMsg}
        </p>
        {status.isError && confirm === "" && (
          <p role="alert" style={{ margin: 0, fontSize: "var(--text-sm)", color: "var(--ds-danger)" }}>
            {t("admin.statusCard.failed")}
          </p>
        )}
      </section>
    </>
  );
}

// One user in the admin console: profile, usage from the existing tables, role (owner only),
// disable / enable, sign out everywhere, and the audit rows about this account.
export default function AdminUserPage() {
  const { t } = useI18n();
  const { id } = useParams<{ id: string }>();
  const me = useQuery(meQuery);
  const staff = isStaff(me.data?.role);
  const q = useQuery({
    queryKey: queryKeys.adminUser(id),
    queryFn: () => adminApi.user(id),
    enabled: staff,
    refetchOnWindowFocus: (query) => !isClientError(query.state.error),
  });
  const view = queryView(q);
  const d = q.data;
  // The success lines of the action cards live here: the cards are re-made after each change
  // (key below), and the line must stay on screen after that.
  const [notices, setNotices] = useState({ role: "", status: "" });

  return (
    <AppShell width={860}>
      <div className="fade" style={{ maxWidth: 860, display: "flex", flexDirection: "column", gap: "var(--ds-page-gap)" }}>
        <Link href="/admin" className="ds-back">
          <Icon name="back" />
          <span>
            {t("nav.backTo")} {t("nav.admin")}
          </span>
        </Link>
        {me.data && !staff ? (
          <NotAllowed />
        ) : view.failed ? (
          <div className="ds-card">
            {isClientError(q.error) ? (
              <EmptyState icon="search" title={t("admin.user.notFound")} body={t("admin.user.notFoundBody")} />
            ) : (
              <ErrorState message={t("admin.user.err")} onRetry={() => void q.refetch()} retrying={view.retrying} />
            )}
          </div>
        ) : !d ? (
          <Loading style={{ display: "flex", flexDirection: "column", gap: "var(--ds-page-gap)" }}>
            <SkeletonCard lines={4} height={220} />
            <SkeletonCard lines={2} height={140} />
          </Loading>
        ) : (
          <>
            <Profile d={d} />
            <Usage d={d} />
            <UserBillingCard
              owner={canSetRoles(me.data?.role)}
              userId={d.user.id}
              blocked={(() => {
                const b = actBlock(me.data?.role, me.data?.id, d.user.role, d.user.id);
                return b === "self" ? t("admin.block.self") : b === "rank" ? t("admin.block.rank") : null;
              })()}
            />
            {/* key: a fresh form after each change (the role picker starts at the saved role). */}
            <Actions key={`${d.user.role}-${d.user.status}`} d={d} myRole={me.data?.role} myId={me.data?.id} notices={notices} setNotices={setNotices} />
            <AdminAudit targetId={d.user.id} title={t("admin.user.history")} />
          </>
        )}
      </div>
    </AppShell>
  );
}
