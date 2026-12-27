"use client";

import Link from "next/link";
import { AppShell } from "@/components/app-shell";
import { ChunkedText } from "@/components/chunked-text";
import { useI18n, type MessageKey } from "@/lib/i18n";
import { Icon } from "@/components/icon";

const WIDTH = 820;

// Hand-made thought groups (English content, the same in every interface language).
const EXAMPLES: string[][] = [
  ["I usually go to work by bus", "because it's cheaper than driving."],
  ["To be honest,", "I don't really like cooking,", "but my parents love it."],
  ["The town where I grew up", "is quite small", "but very friendly."],
  ["When I was a child,", "I used to spend most of my free time", "playing football", "in the park near my house."],
  ["In my opinion,", "people should spend more time", "with their families."],
  ["Well,", "let me think,", "I'd say my favourite season", "is autumn."],
];

// The same sentence paused in the wrong and the right places.
const WRONG_RIGHT: { wrong: string; right: string[] }[] = [
  { wrong: "I'd like a / cup of tea / with / milk.", right: ["I'd like a cup of tea", "with milk."] },
  { wrong: "I want to / go to the / beach this / weekend.", right: ["I want to go to the beach", "this weekend."] },
];

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="ds-card" style={{ padding: "var(--ds-card-pad)", display: "flex", flexDirection: "column", gap: 12 }}>
      <h2 style={{ margin: 0, font: "700 var(--text-lg)/1.3 var(--font-display)" }}>{title}</h2>
      {children}
    </section>
  );
}

function Points({ keys }: { keys: MessageKey[] }) {
  const { t } = useI18n();
  return (
    <ul style={{ margin: 0, paddingLeft: 22, display: "flex", flexDirection: "column", gap: 6, lineHeight: 1.7, listStyle: "disc" }}>
      {keys.map((k) => (
        <li key={k}>{t(k)}</li>
      ))}
    </ul>
  );
}

export default function ChunkingGuidePage() {
  const { t } = useI18n();
  return (
    <AppShell width={WIDTH}>
      <div className="fade" style={{ maxWidth: WIDTH, margin: "0 auto", display: "flex", flexDirection: "column", gap: 18 }}>
        <Section title={t("chunk.guide.whatTitle")}>
          <p style={{ margin: 0, lineHeight: 1.7 }}>{t("chunk.guide.what")}</p>
          <p style={{ margin: 0, lineHeight: 1.7, fontSize: "var(--text-sm)", color: "var(--ds-text-secondary)" }}>{t("chunk.guide.ielts")}</p>
          <ChunkedText text={EXAMPLES[0].join(" ")} groups={EXAMPLES[0]} />
        </Section>

        <Section title={t("chunk.guide.whereTitle")}>
          <Points keys={["chunk.guide.where1", "chunk.guide.where2", "chunk.guide.where3", "chunk.guide.where4"]} />
        </Section>

        <Section title={t("chunk.guide.whereNotTitle")}>
          <Points keys={["chunk.guide.whereNot1", "chunk.guide.whereNot2", "chunk.guide.whereNot3", "chunk.guide.whereNot4"]} />
          <div style={{ display: "flex", flexDirection: "column", gap: 12, marginTop: 4 }}>
            {WRONG_RIGHT.map((ex) => (
              <div key={ex.wrong} style={{ display: "flex", flexDirection: "column", gap: 6, padding: "12px 14px", borderRadius: "var(--ds-radius-md)", background: "var(--ds-surface-subtle)" }}>
                <div style={{ display: "flex", gap: 8, alignItems: "baseline", flexWrap: "wrap" }}>
                  <b style={{ fontSize: "var(--text-sm)", color: "var(--ds-danger)", minWidth: 60 }}>{t("chunk.guide.wrong")}</b>
                  <span style={{ textDecoration: "line-through", color: "var(--ds-text-secondary)" }}>{ex.wrong}</span>
                </div>
                <div style={{ display: "flex", gap: 8, alignItems: "baseline", flexWrap: "wrap" }}>
                  <b style={{ fontSize: "var(--text-sm)", color: "var(--ds-success)", minWidth: 60 }}>{t("chunk.guide.right")}</b>
                  <ChunkedText text={ex.right.join(" ")} groups={ex.right} controls={false} />
                </div>
              </div>
            ))}
          </div>
        </Section>

        <Section title={t("chunk.guide.stressTitle")}>
          <Points keys={["chunk.guide.stress1", "chunk.guide.stress2", "chunk.guide.stress3"]} />
        </Section>

        <Section title={t("chunk.guide.practiceTitle")}>
          <Points keys={["chunk.guide.practice1", "chunk.guide.practice2", "chunk.guide.practice3"]} />
        </Section>

        <Section title={t("chunk.guide.examplesTitle")}>
          <div style={{ display: "flex", flexDirection: "column", gap: 18 }}>
            {EXAMPLES.slice(1).map((g) => (
              <div key={g.join(" ")} style={{ paddingBottom: 14, borderBottom: "1px solid var(--ds-border-subtle)" }}>
                <ChunkedText text={g.join(" ")} groups={g} />
              </div>
            ))}
          </div>
          <div>
            <Link href="/practice" className="ds-btn">
              <Icon name="practice" />
              <span>{t("chunk.guide.toPractice")}</span>
            </Link>
          </div>
        </Section>
      </div>
    </AppShell>
  );
}
