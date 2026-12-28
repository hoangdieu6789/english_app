"use client";

import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { AppShell } from "@/components/app-shell";
import { Sparkline } from "@/components/charts/sparkline";
import { useI18n, type MessageKey } from "@/lib/i18n";
import { progressQuery, weekCompareQuery, type ProgressSummary } from "@/lib/progress-api";
import { meQuery } from "@/lib/auth-api";
import { dailyGoalOf, goalProgress } from "@/lib/daily-goal";
import { trendLabel, weekIsEmpty, weekRows, type WeekCompare, type WeekRow } from "@/lib/week-compare";
import { reviewQuery } from "@/lib/review-api";
import { scoreColor } from "@/lib/score-color";
import { formatHalfBand } from "@/lib/band";
import { speakEnglish } from "@/lib/text-to-speech";
import { Icon, IconTile, type IconName, type IconTone } from "@/components/icon";
import { EmptyState } from "@/components/empty-state";
import { ErrorState } from "@/components/error-state";
import { queryView } from "@/lib/query-state";
import { Loading, Skeleton, SkeletonCard } from "@/components/skeleton";
import { TiltCard } from "@/components/tilt-card";
import { HomeworkCard } from "@/components/homework/learner-homework";
import { ParallaxHero } from "@/components/parallax-hero";
import { GoalRing3D } from "@/components/goal-ring-3d";

// Everything here comes from the learner's own attempts (GET /api/progress/summary and
// /api/progress/week); the daily goal comes from GET /api/auth/me (lib/daily-goal.ts).

type T = (key: MessageKey, params?: Record<string, string | number>) => string;

function greeting(hour: number): MessageKey {
  if (hour < 11) return "dashboard.greeting.morning";
  if (hour < 14) return "dashboard.greeting.noon";
  if (hour < 18) return "dashboard.greeting.afternoon";
  return "dashboard.greeting.evening";
}

function formatDuration(secs: number, t: T): string {
  const m = Math.floor(secs / 60);
  const s = secs % 60;
  return m ? t("dashboard.duration.minSec", { m, s }) : t("dashboard.duration.sec", { s });
}

// Day and month of a YYYY-MM-DD date in the UI locale (e.g. 03/11 in Vietnamese, 11/03 in US English).
function shortDate(iso: string, locale: string): string {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(y, m - 1, d).toLocaleDateString(locale, { day: "2-digit", month: "2-digit" });
}

// Monday of the current week as YYYY-MM-DD (local), to find "this week" in the summary.
function thisMonday(): string {
  const now = new Date();
  const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - ((now.getDay() + 6) % 7));
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

// A stat tile: a tilt card with an extruded icon and number in the tile's tone.
function StatTile({ icon, tone, label, value, note, href }: { icon: IconName; tone: IconTone; label: string; value: string; note: string; href?: string }) {
  return (
    <TiltCard
      href={href}
      className="dash-stat"
      style={{ ["--tone" as string]: `var(--ds-${tone})` }}
    >
      <span className="ds-tile-3d">
        <IconTile name={icon} tone={tone} />
      </span>
      <span style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column" }}>
        <span style={{ fontSize: "var(--text-sm)", color: "var(--ds-text-muted)" }}>{label}</span>
        <span className="ds-num-3d" style={{ font: "700 var(--text-xl)/1.3 var(--font-display)", color: "var(--ds-text)" }}>{value}</span>
        <span style={{ fontSize: "var(--text-xs)", color: "var(--ds-text-muted)" }}>{note}</span>
      </span>
      {href && (
        <span className="dash-stat-chev">
          <Icon name="chevronRight" style={{ color: "var(--ds-text-muted)" }} />
        </span>
      )}
    </TiltCard>
  );
}

function AccuracyTrend({ p }: { p: ProgressSummary }) {
  const { t, locale } = useI18n();
  const weeks = p.weeks; // only weeks with practice, oldest first
  const current = weeks.find((w) => w.start === thisMonday());
  const prev = [...weeks].reverse().find((w) => w.start !== thisMonday());
  const delta = current && prev ? current.accuracy - prev.accuracy : null;

  let note = t("dashboard.trend.none");
  if (weeks.length === 1) note = t("dashboard.trend.needTwo");
  if (weeks.length >= 2) {
    const first = weeks[0].accuracy;
    const last = weeks[weeks.length - 1].accuracy;
    note = last > first + 2 ? t("dashboard.trend.up") : last < first - 2 ? t("dashboard.trend.down") : t("dashboard.trend.stable");
  }

  return (
    <TiltCard as="section" className="ds-section" aria-labelledby="dash-trend-title" style={{ gap: 6 }}>
      <div className="ds-section-head">
        <h2 id="dash-trend-title" className="ds-section-title">{t("dashboard.trend.title")}</h2>
        <Link href="/progress" className="ds-tap" style={{ fontSize: "var(--text-sm)", fontWeight: 600 }}>
          {t("nav.progress")} <Icon name="chevronRight" />
        </Link>
      </div>
      {weeks.length === 0 ? (
        <EmptyState compact icon="progress" title={t("dashboard.empty.trendTitle")} body={t("dashboard.empty.trendBody")} />
      ) : (
      <>
      <div style={{ fontSize: "var(--text-sm)", color: "var(--ds-text-muted)", marginBottom: 4 }}>{note}</div>
      {weeks.length >= 2 && <Sparkline data={weeks.map((w) => w.accuracy)} />}
      <div style={{ display: "flex", gap: 20, marginTop: 8 }}>
        <div>
          <div className="ds-num-3d" style={{ font: "700 var(--text-xl)/1.3 var(--font-display)", color: current ? scoreColor(current.accuracy) : undefined }}>
            {current ? Math.round(current.accuracy) : "—"}
          </div>
          <div style={{ fontSize: "var(--text-xs)", color: "var(--ds-text-muted)" }}>{t("dashboard.trend.thisWeek")}</div>
        </div>
        {delta != null && prev && (
          <div>
            <div className="ds-num-3d" style={{ font: "700 var(--text-xl)/1.3 var(--font-display)", color: delta >= 0 ? "var(--ds-success)" : "var(--ds-danger)" }}>
              {delta >= 0 ? "+" : ""}
              {Math.round(delta)}
            </div>
            <div style={{ fontSize: "var(--text-xs)", color: "var(--ds-text-muted)" }}>{t("dashboard.trend.vsWeek", { date: shortDate(prev.start, locale) })}</div>
          </div>
        )}
      </div>
      </>
      )}
    </TiltCard>
  );
}

const WEEK_LABEL: Record<WeekRow["metric"], MessageKey> = {
  attempts: "dashboard.week.attempts",
  speaking: "dashboard.week.speaking",
  accuracy: "dashboard.week.accuracy",
  band: "dashboard.week.band",
};

const TREND_ICON: Record<WeekRow["trend"], IconName | null> = { up: "trendUp", down: "trendDown", same: "trendSame", first: null, none: null };

function weekValue(r: WeekRow, n: number | null, t: T): string {
  if (n == null) return "—";
  if (r.metric === "speaking") return formatDuration(n, t);
  if (r.metric === "band") return formatHalfBand(n);
  return String(Math.round(n));
}

// This week so far vs the same span of last week. Neutral words and colors: fewer answers is
// not "worse", the learner may have practised longer answers.
function WeekCard({ w }: { w: WeekCompare }) {
  const { t } = useI18n();
  const rows = weekRows(w);
  return (
    <TiltCard as="section" style={{ padding: "var(--ds-card-pad)" }} aria-labelledby="dash-week-title">
      <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 4 }}>
        <Icon name="week" size="md" style={{ color: "var(--ds-primary)" }} />
        <h2 id="dash-week-title" style={{ margin: 0, font: "700 var(--text-base)/1.3 var(--font-display)" }}>{t("dashboard.week.title")}</h2>
      </div>
      <div style={{ fontSize: "var(--text-sm)", color: "var(--ds-text-muted)", marginBottom: 12 }}>{t("dashboard.week.subtitle")}</div>
      {weekIsEmpty(w) ? (
        <div style={{ fontSize: "var(--text-sm)", color: "var(--ds-text-muted)", padding: "4px 0" }}>{t("dashboard.week.empty")}</div>
      ) : (
        <div className="dash-week">
          {rows.map((r) => {
            const label = trendLabel(r);
            const icon = TREND_ICON[r.trend];
            return (
              <div key={r.metric} style={{ minWidth: 0, display: "flex", flexDirection: "column", gap: 2 }}>
                <span style={{ fontSize: "var(--text-xs)", color: "var(--ds-text-muted)" }}>{t(WEEK_LABEL[r.metric])}</span>
                <span className="ds-num-3d" style={{ font: "700 var(--text-xl)/1.3 var(--font-display)", color: "var(--ds-text)" }}>{weekValue(r, r.value, t)}</span>
                <span style={{ display: "inline-flex", alignItems: "flex-start", gap: 4, fontSize: "var(--text-xs)", lineHeight: 1.5, color: "var(--ds-text-secondary)" }}>
                  {icon && <Icon name={icon} style={{ color: r.trend === "up" ? "var(--ds-primary)" : "var(--ds-text-muted)", flex: "none", marginTop: 1 }} />}
                  <span>{t(label.key as MessageKey, label.params)}</span>
                </span>
                {r.last != null && (
                  <span style={{ fontSize: "var(--text-xs)", color: "var(--ds-text-muted)" }}>{t("dashboard.week.lastValue", { value: weekValue(r, r.last, t) })}</span>
                )}
              </div>
            );
          })}
        </div>
      )}
    </TiltCard>
  );
}

/** The home page while the summary loads: the same blocks, so nothing jumps when it arrives. */
function DashboardSkeleton() {
  return (
    <Loading style={{ maxWidth: 1120, display: "flex", flexDirection: "column", gap: "var(--ds-page-gap)" }}>
      <div className="dash-hero" aria-hidden>
        <div className="dash-hero-text" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          <Skeleton w={110} h={14} />
          <Skeleton w="min(380px, 100%)" h={30} />
        </div>
        <div className="dash-hero-cta" style={{ display: "flex", flexDirection: "column", gap: 16 }}>
          <Skeleton w="min(460px, 100%)" h={16} />
          <Skeleton w={176} h={48} r="var(--ds-radius-lg)" />
        </div>
        <div className="dash-hero-ring">
          <Skeleton w="100%" h="100%" r="var(--ds-radius-full)" />
        </div>
      </div>
      <div className="dash-stats" aria-hidden>
        {[0, 1, 2].map((i) => (
          <div key={i} className="ds-card dash-stat" style={{ minHeight: 108 }}>
            <Skeleton w={44} h={44} r="var(--ds-radius-lg)" />
            <div style={{ flex: 1, display: "flex", flexDirection: "column", gap: 8 }}>
              <Skeleton w="70%" h={14} />
              <Skeleton w="45%" h={22} />
              <Skeleton w="60%" h={12} />
            </div>
          </div>
        ))}
      </div>
      <SkeletonCard lines={3} height={190} />
      <div className="dash-cards" aria-hidden>
        <SkeletonCard lines={4} height={240} />
        <SkeletonCard lines={4} height={240} />
      </div>
    </Loading>
  );
}

/**
 * The greeting panel with "Start speaking". `done` is null when the summary failed: the panel
 * still shows (practising works without it), only the count and the ring are left out.
 */
function Hero({ done, goal, userId }: { done: number | null; goal: number; userId?: string }) {
  const router = useRouter();
  const { t } = useI18n();
  const left = done === null ? null : goalProgress(done, goal).left;
  return (
    <ParallaxHero aria-label={t("dashboard.hero.today")}>
      <div className="dash-hero-text">
        <div className="ds-eyebrow" style={{ color: "var(--ds-hero-text-muted)" }}>{t(greeting(new Date().getHours()))}</div>
        <h2 className="dash-hero-title">{left === 0 ? t("dashboard.hero.goalReached") : t("dashboard.hero.ready")}</h2>
      </div>
      <div className="dash-hero-cta">
        {done !== null && left !== null && (
          <p style={{ margin: "0 0 16px", fontSize: "var(--text-sm)", color: "var(--ds-hero-text-muted)", lineHeight: 1.5 }}>
            {left === 0 ? (
              <>
                {t("dashboard.hero.doneBefore")}
                <b style={{ color: "var(--ds-hero-text)" }}>{t("dashboard.hero.doneCount", { n: done })}</b>
                {t("dashboard.hero.doneAfter")}
              </>
            ) : (
              <>
                {t("dashboard.hero.leftBefore")}
                <b style={{ color: "var(--ds-hero-text)" }}>{t("dashboard.hero.leftCount", { n: left })}</b>
                {t("dashboard.hero.leftAfter", { goal })}
              </>
            )}
          </p>
        )}
        <button onClick={() => router.push("/practice")} className="ds-btn">
          <Icon name="record" />
          <span>{t("dashboard.hero.start")}</span>
        </button>
      </div>
      {done !== null && (
        <div className="dash-hero-ring">
          <GoalRing3D done={done} goal={goal} label={t("dashboard.hero.today")} ariaLabel={t("dashboard.hero.ringLabel", { done, goal })} userId={userId} />
        </div>
      )}
    </ParallaxHero>
  );
}

export default function DashboardPage() {
  const { t } = useI18n();
  const progress = useQuery(progressQuery);
  const p = progress.data;
  const review = useQuery(reviewQuery);
  const me = useQuery(meQuery);
  const week = useQuery(weekCompareQuery);
  const goal = dailyGoalOf(me.data?.dailyGoal);
  const progressView = queryView(progress);
  const weekView = queryView(week);

  if (!p) {
    return (
      <AppShell>
        {progressView.failed ? (
          // The summary failed: keep the hero and "Start speaking", explain in place of the stats.
          // `failed` stays true while "Try again" runs, so the hero and the focused button stay.
          <div className="fade" style={{ maxWidth: 1120, display: "flex", flexDirection: "column", gap: "var(--ds-page-gap)" }}>
            <Hero done={null} goal={goal} userId={me.data?.id} />
            {/* Homework comes from its own request: it stays when the summary fails. */}
            <HomeworkCard />
            <div className="ds-card">
              <ErrorState
                message={t("dashboard.loadFailed")}
                onRetry={() => {
                  void progress.refetch();
                  // The other home cards most likely failed with it: fetch them again too.
                  if (queryView(review).failed) void review.refetch();
                  if (weekView.failed) void week.refetch();
                }}
                retrying={progressView.retrying}
              />
            </div>
          </div>
        ) : (
          <DashboardSkeleton />
        )}
      </AppShell>
    );
  }

  const done = p.attemptsToday;

  return (
    <AppShell>
      <div className="fade" style={{ maxWidth: 1120, display: "flex", flexDirection: "column", gap: "var(--ds-page-gap)" }}>
        <Hero done={done} goal={goal} userId={me.data?.id} />
        <HomeworkCard />

        <div className="dash-stats">
          <StatTile
            icon="speakTime"
            tone="primary"
            label={t("dashboard.stat.speakTime")}
            value={formatDuration(p.speakingSecondsToday, t)}
            note={t("dashboard.stat.fromRecorded", { n: done })}
          />
          <StatTile
            icon="band"
            tone="success"
            label={t("dashboard.stat.band30")}
            value={p.last30Days.banded ? formatHalfBand(p.last30Days.band) : "—"}
            note={p.last30Days.banded ? t("dashboard.stat.bandedCount", { n: p.last30Days.banded }) : t("dashboard.stat.noBand")}
          />
          <StatTile
            icon="review"
            tone="warning"
            label={t("dashboard.stat.review")}
            value={review.data ? String(review.data.dueCount) : "—"}
            note={t("dashboard.stat.reviewNote")}
            href="/review"
          />
        </div>

        {week.data ? (
          <WeekCard w={week.data} />
        ) : weekView.failed ? (
          <div className="ds-card">
            <ErrorState compact message={t("dashboard.week.loadFailed")} onRetry={() => void week.refetch()} retrying={weekView.retrying} />
          </div>
        ) : weekView.loading ? (
          <Loading><SkeletonCard lines={3} height={190} /></Loading>
        ) : null}

        <div className="dash-cards">
          <TiltCard as="section" className="ds-section" aria-labelledby="dash-weak-title" style={{ gap: 6 }}>
            <div className="ds-section-head">
              <h2 id="dash-weak-title" className="ds-section-title">{t("dashboard.weak.title")}</h2>
              <Link href="/practice" className="ds-tap" style={{ fontSize: "var(--text-sm)", fontWeight: 600 }}>
                {t("dashboard.weak.practice")} <Icon name="chevronRight" />
              </Link>
            </div>
            <div style={{ fontSize: "var(--text-sm)", color: "var(--ds-text-muted)", marginBottom: 4 }}>{t("dashboard.weak.subtitle")}</div>
            {p.weakWords.length ? (
              <div className="ds-rows">
              {p.weakWords.map((w) => (
                <div key={w.word} style={{ display: "flex", alignItems: "center", gap: 12, padding: "8px 0" }}>
                  <button
                    type="button"
                    className="ds-icon-btn"
                    onClick={() => speakEnglish(w.word)}
                    aria-label={`${t("dashboard.weak.listen")}: ${w.word}`}
                    title={t("dashboard.weak.listen")}
                  >
                    <Icon name="listen" size="md" />
                  </button>
                  <div style={{ flex: 1, minWidth: 0, fontWeight: 600, fontSize: "var(--text-sm)" }}>{w.word}</div>
                  <span style={{ fontSize: "var(--text-xs)", color: "var(--ds-text-muted)" }}>{t("dashboard.weak.times", { n: w.times })}</span>
                  <span
                    style={{
                      fontSize: "var(--text-xs)",
                      fontWeight: 600,
                      padding: "3px 10px",
                      borderRadius: 99,
                      background: "var(--ds-surface-subtle)",
                      color: scoreColor(w.score),
                      minWidth: 44,
                      textAlign: "center",
                    }}
                  >
                    {Math.round(w.score)}
                  </span>
                </div>
              ))}
              </div>
            ) : p.attempts ? (
              <EmptyState compact icon="done" tone="success" title={t("dashboard.empty.allGoodTitle")} body={t("dashboard.weak.allGood")} />
            ) : (
              <EmptyState
                compact
                title={t("dashboard.empty.weakTitle")}
                body={t("dashboard.empty.weakBody")}
                action={
                  <Link href="/practice" className="ds-btn ds-btn-outline ds-btn-sm">
                    <Icon name="record" />
                    <span>{t("dashboard.empty.start")}</span>
                  </Link>
                }
              />
            )}
          </TiltCard>

          <AccuracyTrend p={p} />
        </div>
      </div>
    </AppShell>
  );
}
