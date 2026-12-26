"use client";

import { Icon, IconTile } from "@/components/icon";
import { useI18n } from "@/lib/i18n";

/**
 * The one "could not load" pattern (docs/design-system.md, "Error states"): an icon, a short
 * title, one plain line that says what failed, and a "Try again" button that refetches.
 * The text is in a role=alert region (read once when it appears); the button stays outside it so
 * it is not announced as part of the alert. While retrying the button keeps focus (aria-disabled,
 * not disabled) and shows a spinner. Never show raw backend messages here.
 *
 * With React Query: <ErrorState message={t("x.err.load")} onRetry={() => q.refetch()} retrying={q.isFetching} />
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
  return (
    <div className="ds-empty" data-compact={compact || undefined} style={style}>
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
              if (!retrying) onRetry();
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
