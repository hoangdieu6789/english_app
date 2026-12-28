// The admin console API (backend/internal/handler/admin_handler.go, SUB-001 P1). The types
// mirror the typed DTOs in backend/internal/handler/dto.go.
import { postJSON, request } from "./http";
import { queryKeys } from "./query-keys";

export type AdminUser = {
  id: string;
  email: string;
  role: string;
  status: "active" | "disabled";
  disabledAt: string | null;
  lastSeenAt: string | null;
  createdAt: string;
  attempts: number;
  /** P1-c: at least one scored answer (activatedAt = the first one). */
  activated: boolean;
  activatedAt: string | null;
  attempts7d: number;
  /** P1-a: invite label at sign-up; null = no invite. */
  signupSource: string | null;
};

export type AdminUserList = { users: AdminUser[]; total: number; page: number; pageSize: number };

export type AdminUserDetail = {
  user: {
    id: string;
    email: string;
    role: string;
    status: "active" | "disabled";
    disabledAt: string | null;
    lastSeenAt: string | null;
    createdAt: string;
    lang: string;
    selfBand: number | null;
    targetBand: number | null;
    dailyGoal: number;
    signupSource: string | null;
    termsAcceptedAt: string | null;
    termsVersion: string | null;
  };
  usage: {
    attemptsTotal: number;
    attempts7d: number;
    lastAttemptAt: string | null;
    activatedAt: string | null;
    lessons: number;
    reviewWords: number;
    gamePlays: number;
    liveSessions: number;
  };
};

export type AdminStats = {
  usersTotal: number;
  admins: number;
  disabled: number;
  new7d: number;
  active7d: number;
  attemptsToday: number;
  attempts7d: number;
  lessons7d: number;
};

export type AuditEntry = {
  id: number;
  actorId: string | null;
  actorEmail: string;
  action: string;
  targetType: string;
  targetId: string;
  targetEmail: string;
  detail: Record<string, unknown>;
  createdAt: string;
};

export type AuditList = { entries: AuditEntry[]; total: number; page: number; pageSize: number };

export type Invite = {
  id: string;
  email: string;
  role: string;
  maxUses: number;
  uses: number;
  note: string;
  label: string | null;
  createdByEmail: string;
  expiresAt: string;
  revokedAt: string | null;
  createdAt: string;
  status: "active" | "used" | "expired" | "revoked";
};

export type CreatedInvite = { invite: Invite; token: string; link: string };

export type UserFilter = { q: string; role: string; status: string; page: number };
export type AuditFilter = { action: string; targetType: string; targetId: string; page: number };

/** Audit actions the backend writes (service/invite.go), for the filter and the labels. */
export const AUDIT_ACTIONS = [
  "user.role.set",
  "user.disable",
  "user.enable",
  "user.sessions.revoke",
  "invite.create",
  "invite.revoke",
  "invite.redeem",
  "owner.bootstrap",
  // SUB-001 P4 classes.
  "class.create",
  "class.update",
  "class.archive",
  "class.unarchive",
  "class.delete",
  "class.code.regenerate",
  "class.code.disable",
  "class.member.join",
  "class.member.leave",
  "class.member.remove",
  "class.member.reconsent",
  // CLS-002 class assignments and seats.
  "assignment.create",
  "assignment.update",
  "assignment.close",
  "assignment.reopen",
  "assignment.delete",
  "seats.grant",
  "seats.cancel",
] as const;

export const ADMIN_PAGE_SIZE = 25;

/** Invite labels (P1-a): the same rule as the API and the DB CHECK. */
export const INVITE_LABEL_RE = /^[a-z0-9:_-]{1,40}$/;

function query(params: Record<string, string | number>): string {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== "" && v !== 0) q.set(k, String(v));
  const s = q.toString();
  return s ? `?${s}` : "";
}

export const adminApi = {
  stats: () => request<AdminStats>("/admin/stats", { method: "GET" }),
  users: (f: UserFilter) =>
    request<AdminUserList>(`/admin/users${query({ q: f.q.trim(), role: f.role, status: f.status, page: f.page, pageSize: ADMIN_PAGE_SIZE })}`, { method: "GET" }),
  user: (id: string) => request<AdminUserDetail>(`/admin/users/${encodeURIComponent(id)}`, { method: "GET" }),
  setRole: (id: string, role: string, reason: string) =>
    request<AdminUserDetail>(`/admin/users/${encodeURIComponent(id)}/role`, { method: "PUT", body: JSON.stringify({ role, reason }) }),
  disable: (id: string, reason: string) => postJSON<AdminUserDetail>(`/admin/users/${encodeURIComponent(id)}/disable`, { reason }),
  enable: (id: string) => postJSON<AdminUserDetail>(`/admin/users/${encodeURIComponent(id)}/enable`),
  revokeSessions: (id: string) => postJSON<void>(`/admin/users/${encodeURIComponent(id)}/revoke-sessions`),
  audit: (f: AuditFilter) =>
    request<AuditList>(`/admin/audit${query({ action: f.action, targetType: f.targetType, targetId: f.targetId, page: f.page, pageSize: ADMIN_PAGE_SIZE })}`, { method: "GET" }),
  invites: () => request<{ invites: Invite[] }>("/admin/invites", { method: "GET" }),
  createInvite: (body: { email: string; role: string; maxUses: number; days: number; note: string; label: string }) => postJSON<CreatedInvite>("/admin/invites", body),
  revokeInvite: (id: string) => request<void>(`/admin/invites/${encodeURIComponent(id)}`, { method: "DELETE" }),
};

export const adminStatsQuery = { queryKey: queryKeys.adminStats(), queryFn: adminApi.stats } as const;
