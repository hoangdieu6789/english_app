import { BoltMark } from "@/components/brand";
import { IconTile, type IconName, type IconTone } from "@/components/icon";

/**
 * The one empty-state pattern (docs/design-system.md, "Empty states"): an icon (the bolt by
 * default), a short title, one friendly line that says what fills this place, and at most one
 * action. A joke may go in `eyebrow`, never in the action.
 */
export function EmptyState({
  icon,
  tone = "primary",
  eyebrow,
  title,
  body,
  action,
  compact = false,
}: {
  icon?: IconName;
  tone?: IconTone;
  eyebrow?: string;
  title: string;
  body?: string;
  action?: React.ReactNode;
  compact?: boolean;
}) {
  return (
    <div className="ds-empty" data-compact={compact || undefined}>
      {icon ? <IconTile name={icon} tone={tone} /> : <BoltMark size={compact ? 36 : 44} />}
      {eyebrow && (
        <div style={{ fontSize: "var(--text-xs)", fontWeight: 800, color: "var(--ds-bolt)" }}>{eyebrow}</div>
      )}
      <p className="ds-empty-title">{title}</p>
      {body && <p className="ds-empty-body">{body}</p>}
      {action && <div className="ds-empty-action">{action}</div>}
    </div>
  );
}
