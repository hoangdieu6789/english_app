"use client";

import { useQuery } from "@tanstack/react-query";
import { AppShell } from "@/components/app-shell";
import { BandGoalForm } from "@/components/band-goal-form";
import { DailyGoalPicker } from "@/components/daily-goal-picker";
import { LanguageSwitcher } from "@/components/language-switcher";
import { SampleVoicePicker } from "@/components/sample-voice-picker";
import { ThemeSwitcher } from "@/components/theme-switcher";
import { AccentPicker } from "@/components/accent-picker";
import { Loading, Skeleton } from "@/components/skeleton";
import { useI18n } from "@/lib/i18n";
import { goalsQuery } from "@/lib/review-api";
import { useSessionStore } from "@/lib/session-store";
import { useLogout } from "@/lib/use-logout";
import { Icon } from "@/components/icon";
import { UsageMeter } from "@/components/billing/usage-meter";
import { MyClasses } from "@/components/classes/my-classes";

const WIDTH = 760;

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="ds-card ds-section">
      <h2 className="ds-section-title">{title}</h2>
      {children}
    </section>
  );
}

/** An e-mail address that may wrap after the "@" on a narrow screen, not in the middle of a word. */
function Email({ email }: { email: string }) {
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

export default function SettingsPage() {
  const { t } = useI18n();
  const goals = useQuery(goalsQuery);
  const email = useSessionStore((s) => s.user?.email ?? "");
  const logout = useLogout();

  return (
    <AppShell width={WIDTH}>
      <div className="fade" style={{ maxWidth: WIDTH, display: "flex", flexDirection: "column", gap: "var(--ds-page-gap)" }}>
        <Section title={t("settings.appearance.title")}>
          <h3 className="ds-sub-title">{t("settings.mode.label")}</h3>
          <ThemeSwitcher />
          <p className="ds-hint">{t("settings.appearance.hint")}</p>
          <AccentPicker />
        </Section>

        <Section title={t("settings.language.title")}>
          <LanguageSwitcher sync showHint hideLabel />
        </Section>

        <Section title={t("settings.dailyGoal.title")}>
          <DailyGoalPicker />
        </Section>

        <Section title={t("settings.voice.title")}>
          <SampleVoicePicker />
        </Section>

        <Section title={t("settings.goal.title")}>
          {goals.data ? (
            <BandGoalForm goals={goals.data} />
          ) : (
            <Loading style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              <Skeleton w="45%" h={16} />
              <Skeleton w={160} h={48} r="var(--ds-radius-lg)" />
              <Skeleton w="90%" h={14} />
            </Loading>
          )}
        </Section>

        <Section title={t("billing.meter.title")}>
          <UsageMeter />
        </Section>

        <section id="classes" className="ds-card ds-section" aria-labelledby="settings-classes-title">
          <h2 id="settings-classes-title" className="ds-section-title">
            {t("myClasses.title")}
          </h2>
          <MyClasses />
        </section>

        <Section title={t("settings.account.title")}>
          <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
            <div style={{ minWidth: 0 }}>
              <div style={{ fontSize: "var(--text-xs)", color: "var(--ds-text-muted)" }}>{t("settings.account.email")}</div>
              <div style={{ fontSize: "var(--text-sm)", fontWeight: 700, overflowWrap: "anywhere" }}>
                <Email email={email} />
              </div>
            </div>
            <button type="button" className="ds-btn ds-btn-outline" onClick={logout}>
              <Icon name="logout" />
              <span>{t("nav.logout")}</span>
            </button>
          </div>
        </Section>
      </div>
    </AppShell>
  );
}
