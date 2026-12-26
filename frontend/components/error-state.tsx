"use client";

import { useEffect, useRef } from "react";
import { Icon, IconTile } from "@/components/icon";
import { useI18n } from "@/lib/i18n";

/**
 * The one "could not load" pattern (docs/design-system.md, "Error states"): an icon, a short
 * title, one plain line that says what failed, and a "Try again" button that refetches.
 * The text is in a role=alert region (read once when it appears); the button stays outside it so
 * it is not announced as part of the alert. Never show raw backend messages here.
 *
 * Focus: while retrying the button stays mounted and focused (aria-disabled, not disabled) with a
 * spinner, so the parent must keep rendering ErrorState during the retry: use
 * queryView(q).failed / .retrying from lib/query-state.ts, not `isError`. When a retry succeeds
 * and this unmounts, focus moves to the nearest container still on the page (the new content),
 * or to <main>, instead of being lost on <body>.
 *
 *   const v = queryView(q);
 *   {v.failed && <ErrorState message={t("x.err.load")} onRetry={() => void q.refetch()} retrying={v.retrying} />}
 */
export function ErrorState({
  message,
  title,
  onRetry,
  retrying = false,
  compact = false,
  style,
}: {
  message: string;
  title?: string;
  onRetry?: () => void;
  retrying?: boolean;
  compact?: boolean;
  style?: React.CSSProperties;
}) {
  const { t } = useI18n();
  const wrapRef = useRef<HTMLDivElement>(null);
  const retried = useRef(false);

  useEffect(() => {
    // The ancestors at mount time: after a successful retry the nearest one still connected is
    // where the new content went.
    const chain: HTMLElement[] = [];
    for (let e = wrapRef.current?.parentElement; e && e !== document.body; e = e.parentElement) chain.push(e);
    return () => {
      if (!retried.current) return;
      const active = document.activeElement;
      if (active && active !== document.body) return; // the learner already moved on
      const main = document.getElementById("main");
      const target = chain.find((e) => e.isConnected && (!main || main.contains(e))) ?? main;
      if (!target) return;
      if (!target.hasAttribute("tabindex")) target.tabIndex = -1;
      target.focus({ preventScroll: true });
    };
  }, []);

  return (
    <div ref={wrapRef} className="ds-empty" data-compact={compact || undefined} style={style}>
      <IconTile name="loadFailed" tone="danger" />
      <div role="alert" style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: "var(--ds-space-2)" }}>
        <p className="ds-empty-title">{title ?? t("common.loadFailed")}</p>
        <p className="ds-empty-body">{message}</p>
      </div>
      {onRetry && (
        <div className="ds-empty-action">
          <button
            type="button"
            className="ds-btn ds-btn-outline ds-btn-sm"
            aria-disabled={retrying || undefined}
            onClick={() => {
              if (retrying) return;
              retried.current = true;
              onRetry();
            }}
          >
            <Icon name={retrying ? "loading" : "refresh"} spin={retrying} />
            <span>{retrying ? t("common.retrying") : t("common.retry")}</span>
          </button>
        </div>
      )}
    </div>
  );
}
