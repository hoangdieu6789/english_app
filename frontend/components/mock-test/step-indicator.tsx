"use client";

import type { MockStep } from "@/lib/mock-test";
import type { Answers } from "@/lib/ielts-flow/mock-answers";
import { useI18n } from "@/lib/i18n";
import { PARTS, PART_SHORT } from "./shared";

/** The parts and their questions as dots: done, skipped, now, still to come. */
export function StepIndicator({ plan, idx, answers }: { plan: MockStep[]; idx: number; answers: Answers }) {
  const { t } = useI18n();
  return (
    <ol aria-label={t("mock.steps")} style={{ display: "flex", flexWrap: "wrap", gap: "8px 14px", margin: 0, padding: 0, listStyle: "none" }}>
      {PARTS.map((part) => {
        const steps = plan.map((s, i) => ({ s, i })).filter(({ s }) => s.part === part);
        const current = plan[idx]?.part === part;
        return (
          <li key={part} style={{ display: "flex", alignItems: "center", gap: 6 }}>
            <span style={{ fontSize: "var(--text-xs)", fontWeight: current ? 800 : 600, color: current ? "var(--ds-primary)" : "var(--ds-text-muted)" }}>{t(PART_SHORT[part])}</span>
            <ol style={{ display: "flex", gap: 4, margin: 0, padding: 0, listStyle: "none" }}>
              {steps.map(({ i }, n) => {
                const a = answers[i];
                const state = i === idx ? "now" : a?.status === "sent" ? "done" : a?.status === "skipped" ? "skipped" : i < idx ? "skipped" : "todo";
                const label = t("mock.stepLabel", { part: t(PART_SHORT[part]), n: n + 1, state: t(`mock.state.${state}`) });
                return (
                  <li
                    key={i}
                    aria-label={label}
                    title={label}
                    aria-current={i === idx ? "step" : undefined}
                    style={{
                      width: i === idx ? 20 : 11,
                      height: 11,
                      borderRadius: 99,
                      transition: "width .2s",
                      background:
                        state === "now" ? "var(--ds-primary)" : state === "done" ? "var(--ds-success)" : state === "skipped" ? "transparent" : "var(--ds-surface-muted)",
                      border: state === "skipped" ? "2px solid var(--ds-border-strong)" : "none",
                    }}
                  />
                );
              })}
            </ol>
          </li>
        );
      })}
    </ol>
  );
}
