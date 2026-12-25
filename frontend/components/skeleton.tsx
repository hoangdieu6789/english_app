"use client";

import { useI18n } from "@/lib/i18n";

/**
 * Loading placeholders in the shape of the content (docs/design-system.md, "Loading").
 * Use them instead of a "Loading..." line, so nothing jumps when the data arrives.
 * They fade in after 150ms (fast loads show nothing) and pulse; reduced motion: still.
 */
export function Skeleton({ w = "100%", h = 16, r = "var(--ds-radius-sm)", style }: { w?: number | string; h?: number | string; r?: string; style?: React.CSSProperties }) {
  return <span className="ds-skeleton" aria-hidden style={{ width: w, height: h, borderRadius: r, ...style }} />;
}

/** Wraps placeholders: screen readers hear "Loading" once (role=status), not the shapes. */
export function Loading({ label, children, style, className }: { label?: string; children: React.ReactNode; style?: React.CSSProperties; className?: string }) {
  const { t } = useI18n();
  return (
    <div role="status" aria-busy="true" className={className} style={style}>
      <span className="ds-sr-only">{label ?? t("common.loading")}</span>
      {children}
    </div>
  );
}

/** A card-shaped placeholder: a title bar and a few text lines. */
export function SkeletonCard({ lines = 3, height, title = true }: { lines?: number; height?: number | string; title?: boolean }) {
  return (
    <div className="ds-card ds-skeleton-card" style={{ minHeight: height }} aria-hidden>
      {title && <Skeleton w="40%" h={20} />}
      {Array.from({ length: lines }, (_, i) => (
        <Skeleton key={i} w={i === lines - 1 ? "65%" : "100%"} h={14} />
      ))}
    </div>
  );
}

/** List rows (history, notebook): a short meta line, a title and a score on the right. */
export function SkeletonRows({ rows = 3 }: { rows?: number }) {
  return (
    <div className="ds-rows" aria-hidden>
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} style={{ display: "flex", alignItems: "center", gap: 16, padding: "14px 0" }}>
          <div style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", gap: 8 }}>
            <Skeleton w={160} h={14} />
            <Skeleton w="80%" h={16} />
            <Skeleton w="55%" h={14} />
          </div>
          <Skeleton w={48} h={24} />
        </div>
      ))}
    </div>
  );
}
