// The class homework API (CLS-002; backend/internal/handler/homework_handler.go). The types
// mirror backend/internal/handler/dto_homework.go. The teacher sees bands and scores only.
import { CLASS_CONSENT_VERSION } from "./classes";
import type { AssignmentKind, HomeworkStatus, HomeworkTaskType, LockReason } from "./homework";
import { postJSON, request } from "./http";
import { queryKeys } from "./query-keys";

export type Assignment = {
  id: string;
  classId: string;
  kind: AssignmentKind;
  title: string;
  note: string;
  questionSetId: string | null;
  dueAt: string;
  closed: boolean;
  closedAt: string | null;
  createdAt: string;
  itemCount: number;
  link: string;
};

export type ClassPool = {
  classId: string;
  className: string;
  teacherEmail?: string;
  archived: boolean;
  members: number;
  seats: number;
  seatsEndAt: string | null;
  gradingUsed: number;
  gradingLimit: number;
  speechUsed: number;
  speechLimit: number;
  withoutSeat: number;
  resetsAt: string;
};

export type AssignmentSummary = Assignment & { members: number; consented: number; done: number; late: number; inProgress: number; avgBand: number | null };

export type AssignmentItem = { position: number; taskType: HomeworkTaskType; prompt: string; points: string[] };

export type HomeworkResult = {
  position: number;
  tries: number;
  band: number | null;
  criteria: { fc: number | null; lr: number | null; gra: number | null; p: number | null };
  score: number | null;
  locked: boolean;
  lastAt: string | null;
  late: boolean;
};

export type MemberHomework = { userId: string; email: string; status: HomeworkStatus; done: number; tries: number; lastAt: string | null; results: HomeworkResult[] };

export type AssignmentDetail = {
  assignment: Assignment;
  items: AssignmentItem[];
  members: MemberHomework[];
  averages: { position: number; band: number | null; score: number | null; count: number }[];
  maxTries: number;
  /** A learner stored a graded try (also one whose consent is not current): delete is refused. Yes/no only. */
  hasAnswers?: boolean;
};

export type TeacherQuestionSet = { id: string; kind: "part1" | "cue_card"; topic: string; prompt: string; points: string[]; questions: string[]; source: string; used: boolean };

export type WordCheck = { input: string; word: string; status: "known" | "unknown" | "duplicate" };

export type SeatPrices = { month: number; threeMonths: number; founding: number; minSeats: number; trialSeats: number; trialDays: number; gradingUnits: number; speechUnits: number; dailyCap: number };

export type TeacherPool = { classes: ClassPool[]; trialUsed: boolean; activeSeats: number; premium: boolean; premiumMinSeats: number; prices: SeatPrices };

export type LearnerAssignment = {
  id: string;
  classId: string;
  className: string;
  kind: AssignmentKind;
  title: string;
  dueAt: string;
  closed: boolean;
  itemCount: number;
  doneCount: number;
  lastAt: string | null;
  status: HomeworkStatus;
  consentCurrent: boolean;
};

/** triesLeft is 0 when the assignment is closed; lockReason says why the latest try has no full
 * AI grading (absent when graded). */
export type LearnerItem = AssignmentItem & { result: HomeworkResult | null; triesLeft: number; lockReason?: LockReason };

export type LearnerAssignmentDetail = LearnerAssignment & {
  note: string;
  teacherEmail: string;
  questionSetId: string | null;
  /** The IELTS set's topic ("" for word lists): the practice screen shows it, not the title. */
  setTopic: string;
  items: LearnerItem[];
  maxTries: number;
  consentVersion: string;
};

export type SeatGrant = {
  id: string;
  classId: string | null;
  className: string;
  teacherId: string;
  teacherEmail: string;
  seats: number;
  source: "trial" | "founding" | "manual_payment" | "grant";
  months: number;
  startsAt: string;
  endsAt: string;
  amountVnd: number | null;
  paymentRef: string;
  reason: string;
  canceledAt: string | null;
  createdAt: string;
  active: boolean;
};

export type AdminSeats = { grants: SeatGrant[]; pools: ClassPool[]; total: number; page: number; pageSize: number; prices: SeatPrices };

export type NewAssignment = { kind: AssignmentKind; questionSetId?: string; words?: string[]; title?: string; note?: string; dueAt?: string };

const cls = (id: string) => `/teacher/classes/${encodeURIComponent(id)}/assignments`;

export const homeworkApi = {
  list: (classId: string) => request<{ assignments: AssignmentSummary[]; members: number; pool: ClassPool | null }>(cls(classId)),
  get: (classId: string, id: string) => request<AssignmentDetail>(`${cls(classId)}/${encodeURIComponent(id)}`),
  create: (classId: string, body: NewAssignment) => postJSON<AssignmentDetail>(cls(classId), body),
  update: (classId: string, id: string, body: { title?: string; note?: string; dueAt?: string; closed?: boolean }) =>
    request<AssignmentDetail>(`${cls(classId)}/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify(body) }),
  remove: (classId: string, id: string) => request<void>(`${cls(classId)}/${encodeURIComponent(id)}`, { method: "DELETE" }),
  questionSets: (part: "part1" | "part23", q: string, classId: string) =>
    request<{ sets: TeacherQuestionSet[] }>(`/teacher/question-sets?part=${part}&q=${encodeURIComponent(q)}&classId=${encodeURIComponent(classId)}`),
  checkWords: (text: string) => postJSON<{ words: WordCheck[]; known: number; min: number; max: number }>("/teacher/word-lists/check", { text }),
  pool: () => request<TeacherPool>("/teacher/pool"),
};

export const learnerHomeworkApi = {
  list: () => request<{ assignments: LearnerAssignment[]; consentVersion: string }>("/assignments"),
  get: (id: string) => request<LearnerAssignmentDetail>(`/assignments/${encodeURIComponent(id)}`),
  // The consent text this page shows; the API refuses an older one (409 consent_outdated).
  reconsent: (classId: string) => postJSON<void>(`/classes/${encodeURIComponent(classId)}/consent`, { consentVersion: CLASS_CONSENT_VERSION }),
};

export const adminSeatsApi = {
  list: (q: string, page: number) => request<AdminSeats>(`/admin/seats?q=${encodeURIComponent(q)}&page=${page}&pageSize=25`),
  grant: (classId: string, body: { source: string; seats?: number; months?: number; amountVnd?: number; paymentRef?: string; reason?: string }) =>
    postJSON<SeatGrant>(`/admin/classes/${encodeURIComponent(classId)}/seats`, body),
  cancel: (id: string, reason: string) => postJSON<SeatGrant>(`/admin/seats/${encodeURIComponent(id)}/cancel`, { reason }),
};

export const myAssignmentsQuery = { queryKey: queryKeys.myAssignments(), queryFn: learnerHomeworkApi.list };
