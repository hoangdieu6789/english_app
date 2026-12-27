// Roles of the admin console (SUB-001 P1), the frontend side of backend/internal/rbac. Only for
// showing or hiding things: the API checks every admin request itself. Pure (no @/ imports), so
// scripts/roles.test.mjs can load it in node.

export type Role = "owner" | "admin" | "teacher" | "learner";

export const ROLES: readonly Role[] = ["owner", "admin", "teacher", "learner"];

/** Roles the owner can set in the admin console (owner only by the `api set-owner` command;
 * teacher since P4). */
export const ASSIGNABLE_ROLES: readonly Role[] = ["learner", "teacher", "admin"];

function rank(role: string | undefined): number {
  switch (role) {
    case "owner":
      return 3;
    case "admin":
      return 2;
    case "teacher":
    case "learner":
      return 1;
  }
  return 0;
}

/** Owner or admin: sees the admin console. */
export function isStaff(role: string | undefined): boolean {
  return role === "owner" || role === "admin";
}

/** Teacher or owner: sees the teacher pages (classes.manage). An admin is not a teacher. */
export function canTeach(role: string | undefined): boolean {
  return role === "teacher" || role === "owner";
}

/** Only the owner sets roles and invites admins (admin.roles.write). */
export function canSetRoles(role: string | undefined): boolean {
  return role === "owner";
}

/** Why the actor may not change or disable the target, or "" when they may (the same rule as
 * the API: never yourself, only users ranked below you). */
export function actBlock(actorRole: string | undefined, actorId: string | undefined, targetRole: string, targetId: string): "" | "self" | "rank" {
  if (actorId && actorId === targetId) return "self";
  if (rank(targetRole) >= rank(actorRole)) return "rank";
  return "";
}
