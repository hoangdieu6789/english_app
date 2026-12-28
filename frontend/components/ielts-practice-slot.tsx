"use client";

import { useEffect, useState, type ComponentType } from "react";
import type { IeltsPart } from "@/lib/ielts-api";
import type { HomeworkMode } from "@/components/ielts-practice";
import { useI18n } from "@/lib/i18n";
import { Loading, SkeletonCard } from "@/components/skeleton";
import { Icon } from "@/components/icon";

// The IELTS tabs on Practice (question cards, rubric, live examiner) are a separate chunk: they
// load when a Part tab is opened (or hovered / focused, so it is usually ready), not with the
// Shadowing tab, which is what most visits use.
// Loaded by hand, not with next/dynamic: a failed dynamic() import throws into React and replaces
// the whole page (it would lose the shadowing result). Here a failure only shows a message.
// Turbopack keeps a failed chunk load for the life of the page, so the message asks for a reload;
// `loading` is still cleared, so a bundler that does retry would work on the next tab change.
type Props = { part: IeltsPart; homework?: HomeworkMode };
let loaded: ComponentType<Props> | null = null;
let loading: Promise<ComponentType<Props>> | null = null;

export function loadIeltsPractice(): Promise<ComponentType<Props>> {
  if (loaded) return Promise.resolve(loaded);
  loading ??= import("@/components/ielts-practice").then(
    (m) => (loaded = m.IeltsPractice),
    (err) => {
      loading = null;
      throw err;
    },
  );
  return loading;
}

/** Start loading the IELTS chunk early (tab hover / focus); errors show when the tab opens. */
export function prefetchIeltsPractice() {
  void loadIeltsPractice().catch(() => {});
}

export function IeltsPracticeSlot({ part, homework }: Props) {
  const { t } = useI18n();
  const [View, setView] = useState<ComponentType<Props> | null>(() => loaded);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (View) return;
    let gone = false;
    loadIeltsPractice().then(
      (c) => !gone && setView(() => c),
      () => !gone && setFailed(true),
    );
    return () => {
      gone = true;
    };
  }, [View]);

  if (failed) {
    return (
      <div className="ds-card ds-section" role="alert">
        <p style={{ margin: 0, fontSize: "var(--text-base)", color: "var(--ds-text)" }}>{t("practice.ieltsLoadFailed")}</p>
        <div>
          <button type="button" className="ds-btn ds-btn-outline" onClick={() => window.location.reload()}>
            <Icon name="refresh" />
            <span>{t("practice.reloadPage")}</span>
          </button>
        </div>
      </div>
    );
  }
  if (!View) {
    return (
      <Loading label={t("practice.ieltsLoading")}>
        <SkeletonCard lines={4} height={260} />
      </Loading>
    );
  }
  return <View part={part} homework={homework} />;
}
