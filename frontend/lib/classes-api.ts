// The teachers and classes API (backend/internal/handler/class_handler.go, SUB-001 P4). The
// types mirror backend/internal/handler/dto_class.go. Join codes go only in POST bodies.
import { CLASS_CONSENT_VERSION } from "./classes";
import { postJSON, request } from "./http";
import { queryKeys } from "./query-keys";

export type TeacherClass = {
  id: string;
  name: string;
  /** null = joining is off (no code, or it expired). */
  joinCode: string | null;
  joinLink: string | null;
  joinCodeExpiresAt: string | null;
  archived: boolean;
  archivedAt: string | null;
  memberCount: number;
  createdAt: string;
};

/** The summary of one current member, counted from joinedAt. null = no data in the window. */
export type MemberSummary = {
  userId: string;
  email: string;
  joinedAt: string;
  streak: number;
  attempts7d: number;
  attempts30d: number;
  avgScore30d: number | null;
  avgFluency30d: number | null;
  bandEstimate30d: number | null;
  bandedAnswers30d: number;
  lastActiveAt: string | null;
};

export type ClassProgress = {
  class: { id: string; name: string; archived: boolean; memberCount: number };
  members: MemberSummary[];
  generatedAt: string;
};

export type LearnerClass = { id: string; name: string; teacherEmail: string; joinedAt: string; archived: boolean };

export type ClassPreview = { name: string; teacherEmail: string; consentVersion: string; shares: string[] };

export type AdminClass = {
  id: string;
  name: string;
  teacherId: string;
  teacherEmail: string;
  archived: boolean;
  createdAt: string;
  codeActive: boolean;
  memberCount: number;
};

export type AdminClassList = { classes: AdminClass[]; total: number; page: number; pageSize: number };

const tz = () => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "Asia/Ho_Chi_Minh";
  } catch {
    return "Asia/Ho_Chi_Minh";
  }
};

export const teacherApi = {
  list: () => request<{ classes: TeacherClass[] }>("/teacher/classes"),
  get: (id: string) => request<TeacherClass>(`/teacher/classes/${encodeURIComponent(id)}`),
  create: (name: string) => postJSON<TeacherClass>("/teacher/classes", { name }),
  update: (id: string, body: { name?: string; archived?: boolean }) =>
    request<TeacherClass>(`/teacher/classes/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify(body) }),
  remove: (id: string) => request<void>(`/teacher/classes/${encodeURIComponent(id)}`, { method: "DELETE" }),
  newCode: (id: string, days?: number) => postJSON<TeacherClass>(`/teacher/classes/${encodeURIComponent(id)}/code`, days ? { days } : undefined),
  disableCode: (id: string) => request<TeacherClass>(`/teacher/classes/${encodeURIComponent(id)}/code`, { method: "DELETE" }),
  progress: (id: string) => request<ClassProgress>(`/teacher/classes/${encodeURIComponent(id)}/progress?tz=${encodeURIComponent(tz())}`),
  removeMember: (id: string, userId: string) =>
    request<void>(`/teacher/classes/${encodeURIComponent(id)}/members/${encodeURIComponent(userId)}`, { method: "DELETE" }),
};

export const learnerClassApi = {
  mine: () => request<{ classes: LearnerClass[]; consentVersion: string }>("/classes"),
  preview: (code: string) => postJSON<ClassPreview>("/classes/preview", { code }),
  // consentVersion: the consent text this page shows; the API refuses an older one (409 consent_outdated).
  join: (code: string) => postJSON<LearnerClass>("/classes/join", { code, consent: true, consentVersion: CLASS_CONSENT_VERSION }),
  leave: (id: string) => postJSON<void>(`/classes/${encodeURIComponent(id)}/leave`),
};

export const adminClassApi = {
  list: (q: string, page: number) => request<AdminClassList>(`/admin/classes?q=${encodeURIComponent(q)}&page=${page}&pageSize=25`),
};

export const teacherClassesQuery = { queryKey: queryKeys.teacherClasses(), queryFn: teacherApi.list };
export const myClassesQuery = { queryKey: queryKeys.myClasses(), queryFn: learnerClassApi.mine };
