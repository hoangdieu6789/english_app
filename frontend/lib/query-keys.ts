// React Query keys in one place. Invalidation matches by prefix, so a key built here must stay
// the exact array the page used before (scripts/query-keys.test.mjs checks them). Kept free of
// imports so the node tests can load it directly.
export const queryKeys = {
  me: () => ["me"] as const,
  review: () => ["review"] as const,
  /** The header badge (GET /review/count): under the review prefix, so every place that
   * invalidates the review queue refreshes the badge too. */
  reviewCount: () => ["review", "count"] as const,
  goals: () => ["goals"] as const,
  games: () => ["games"] as const,
  /** Prefix of every progress query (summary, week and the header chips). */
  progressSummary: () => ["progress-summary"] as const,
  progressWeek: () => ["progress-summary", "week"] as const,
  progressHeader: () => ["progress-summary", "header"] as const,
  /** Prefix of every notebook query. */
  notebook: () => ["notebook"] as const,
  notebookSentences: <T>(cardId: T) => ["notebook", cardId, "sentences"] as const,
  /** Prefix of every lesson list. */
  lessons: () => ["lessons"] as const,
  lessonsBySource: <T>(source: T) => ["lessons", source] as const,
  lesson: <T>(id: T) => ["lesson", id] as const,
  attempt: <T>(id: T) => ["attempt", id] as const,
  history: <T>(type: T) => ["history", type] as const,
  /** Prefix of the IELTS set lists of every part. */
  ieltsSets: () => ["ielts-sets"] as const,
  ieltsSetsByPart: <T>(part: T) => ["ielts-sets", part] as const,
  ieltsNext: <P, R>(part: P, request: R) => ["ielts-next", part, request] as const,
  mockTestPlan: <T>(round: T) => ["mock-test-plan", round] as const,
  mockAttempt: <T>(id: T) => ["mock-attempt", id] as const,
  liveAttempt: <T>(id: T) => ["live-attempt", id] as const,
  /** Prefix of every admin console query (invalidated after each admin change). */
  admin: () => ["admin"] as const,
  adminStats: () => ["admin", "stats"] as const,
  adminUsers: <T>(filter: T) => ["admin", "users", filter] as const,
  adminUser: <T>(id: T) => ["admin", "user", id] as const,
  adminAudit: <T>(filter: T) => ["admin", "audit", filter] as const,
  adminInvites: () => ["admin", "invites"] as const,
  /** SUB-001 P2: the learner's plan and usage; the price list and orders. */
  entitlements: () => ["entitlements"] as const,
  billingPlans: () => ["billing-plans"] as const,
  /** SUB-001 P3: one order (the order page polls it); the admin order detail. */
  billingOrder: <T>(id: T) => ["billing-order", id] as const,
  adminOrder: <T>(id: T) => ["admin", "order", id] as const,
  adminOverview: () => ["admin", "overview"] as const,
  /** SUB-001 P3 review: open owner alerts (money to look at), top of Admin → Overview. */
  adminAlerts: () => ["admin", "alerts"] as const,
  adminPlans: () => ["admin", "plans"] as const,
  adminUsage: <T>(days: T) => ["admin", "usage", days] as const,
  adminOrders: <T>(filter: T) => ["admin", "orders", filter] as const,
  adminUserBilling: <T>(id: T) => ["admin", "user", id, "billing"] as const,
  /** SUB-001 P4: a teacher's classes (prefix of the class and its progress), the learner's
   * classes, the admin class list. */
  teacherClasses: () => ["teacher-classes"] as const,
  teacherClass: <T>(id: T) => ["teacher-classes", id] as const,
  teacherClassProgress: <T>(id: T) => ["teacher-classes", id, "progress"] as const,
  myClasses: () => ["my-classes"] as const,
  adminClasses: <T>(filter: T) => ["admin", "classes", filter] as const,
  /** CLS-002: a class's assignments (under the class prefix, so class changes refresh them),
   * one assignment, the teacher's pool, the bank browse; the learner's homework; admin seats. */
  teacherAssignments: <T>(classId: T) => ["teacher-classes", classId, "assignments"] as const,
  teacherAssignment: <T, U>(classId: T, id: U) => ["teacher-classes", classId, "assignments", id] as const,
  teacherPool: () => ["teacher-classes", "pool"] as const,
  teacherQuestionSets: <T>(filter: T) => ["teacher-question-sets", filter] as const,
  myAssignments: () => ["my-assignments"] as const,
  myAssignment: <T>(id: T) => ["my-assignments", id] as const,
  adminSeats: <T>(filter: T) => ["admin", "seats", filter] as const,
};
