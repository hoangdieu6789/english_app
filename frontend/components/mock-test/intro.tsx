"use client";

import { Icon } from "@/components/icon";
import { HeadphonesHint, HoldTip, Toggle } from "@/components/live-turn";
import { bigBtn } from "@/components/examiner-ui";
import { PART_INFO } from "@/lib/ielts-api";
import { MAX_ANSWER_SECONDS } from "@/lib/use-recorder";
import type { MockPart, MockStep } from "@/lib/mock-test";
import { scoringsPerTest } from "@/lib/ielts-flow/mock-answers";
import { useI18n } from "@/lib/i18n";
import { FREE_SCORINGS_PER_DAY, chip } from "./shared";

/** Before the test: what the three parts hold, the options and the rules. */
export function Intro(props: {
  plan: MockStep[];
  autoNext: boolean;
  autoRecord: boolean;
  live: boolean;
  followups: boolean;
  setAutoNext: (v: boolean) => void;
  setAutoRecord: (v: boolean) => void;
  setLive: (v: boolean) => void;
  setFollowups: (v: boolean) => void;
  onStart: () => void;
}) {
  const { t } = useI18n();
  const { plan } = props;
  const card = plan.find((s) => s.part === "part2");
  const rows: { part: MockPart; text: string }[] = [
    { part: "part1", text: t("mock.intro.part1", { n: plan.filter((s) => s.part === "part1").length, topics: [...new Set(plan.filter((s) => s.part === "part1").map((s) => s.topic))].join(", ") }) },
    { part: "part2", text: t("mock.intro.part2", { topic: card?.topic ?? "" }) },
    { part: "part3", text: t("mock.intro.part3", { n: plan.filter((s) => s.part === "part3").length }) },
  ];
  return (
    <div className="ds-card" style={{ padding: "clamp(16px, 4vw, 26px)", display: "flex", flexDirection: "column", gap: 18 }}>
      <div>
        <h2 style={{ margin: 0, font: "700 var(--text-xl)/1.3 var(--font-display)", color: "var(--ds-text)" }}>{t("mock.intro.title")}</h2>
        <p style={{ margin: "6px 0 0", fontSize: "var(--text-sm)", color: "var(--ds-text-secondary)", lineHeight: 1.6 }}>{t("mock.intro.lead")}</p>
      </div>
      <ol style={{ margin: 0, padding: 0, listStyle: "none", display: "flex", flexDirection: "column", gap: 10 }}>
        {rows.map((r) => (
          <li key={r.part} style={{ display: "flex", gap: 12, alignItems: "baseline", flexWrap: "wrap" }}>
            <span style={{ ...chip, background: "var(--ds-info-bg)", color: "var(--ds-info)" }}>{t(PART_INFO[r.part].title)}</span>
            <span style={{ fontSize: "var(--text-sm)", color: "var(--ds-text)", flex: "1 1 220px" }}>{r.text}</span>
          </li>
        ))}
      </ol>
      <fieldset style={{ border: "1px solid var(--ds-border-subtle)", borderRadius: "var(--ds-radius-md)", padding: "10px 14px", margin: 0, display: "flex", flexDirection: "column", gap: 4 }}>
        <legend style={{ fontSize: "var(--text-sm)", fontWeight: 700, color: "var(--ds-text-secondary)", padding: "0 6px" }}>{t("mock.options")}</legend>
        <Toggle checked={props.live} onChange={props.setLive} label={t("live.mode")} hint={t("live.modeHint")} />
        {props.live && <Toggle checked={props.followups} onChange={props.setFollowups} label={t("live.followups")} hint={t("live.followupsMockHint")} />}
        <Toggle checked={props.autoNext || props.live} disabled={props.live} onChange={props.setAutoNext} label={t("mock.autoNext")} hint={t("mock.autoNextHint")} />
        <Toggle checked={props.autoRecord || props.live} disabled={props.live} onChange={props.setAutoRecord} label={t("mock.autoRecord")} hint={t("mock.autoRecordHint")} />
        {props.live && <div style={{ fontSize: "var(--text-sm)", color: "var(--ds-text-secondary)" }}>{t("live.modeOn")}</div>}
      </fieldset>
      {props.live && <HeadphonesHint />}
      {props.live && <HoldTip />}
      <ul style={{ margin: 0, paddingLeft: 20, fontSize: "var(--text-sm)", color: "var(--ds-text-secondary)", lineHeight: 1.6, listStyle: "disc", display: "flex", flexDirection: "column", gap: 6 }}>
        <li>{t("mock.intro.noteRecord", { s: MAX_ANSWER_SECONDS })}</li>
        <li>{t("mock.intro.noteHistory")}</li>
        <li>{t("mock.intro.noteQuota", { n: scoringsPerTest(plan, props.live && props.followups, MAX_ANSWER_SECONDS), limit: FREE_SCORINGS_PER_DAY })}</li>
      </ul>
      {/* The one rule that loses a test: a warning right above the Start button, not a grey bullet. */}
      <div
        role="note"
        style={{ display: "flex", gap: 10, alignItems: "flex-start", padding: "10px 14px", borderRadius: "var(--ds-radius-md)", background: "var(--ds-warning-bg)", color: "var(--ds-text)", fontSize: "var(--text-sm)", fontWeight: 600 }}
      >
        <Icon name="refresh" style={{ flex: "none", marginTop: 2, color: "var(--ds-warning)" }} />
        <span>{t("mock.intro.reloadWarning")}</span>
      </div>
      <div style={{ display: "flex", justifyContent: "center" }}>
        <button onClick={props.onStart} className="ds-btn ds-btn-lg" style={bigBtn}>
          <Icon name="play" size="lg" />
          <span>{t("mock.start")}</span>
        </button>
      </div>
    </div>
  );
}
