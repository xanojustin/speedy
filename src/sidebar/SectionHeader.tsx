// The title bar of a top-level sidebar section (Open Agents, No Project, Projects): icon, uppercase label, actions on the right.
import type { MouseEvent, ReactNode } from "react";

interface Props {
  /** A codicon name, without the `codicon-` prefix. */
  icon: string;
  label: string;
  title?: string;
  onContextMenu?: (e: MouseEvent) => void;
  /** Makes the header a collapse toggle. */
  onClick?: () => void;
  expanded?: boolean;
  /** A muted count after the label. */
  badge?: string;
  /** Icon buttons, shown right-aligned. */
  children?: ReactNode;
}

export function SectionHeader({ icon, label, title, onContextMenu, onClick, expanded, badge, children }: Props) {
  const toggle = onClick
    ? {
        role: "button",
        tabIndex: 0,
        "aria-expanded": expanded,
        onClick,
        onKeyDown: (e: React.KeyboardEvent) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            onClick();
          }
        },
      }
    : {};
  return (
    <div className={`sidebar-title${onClick ? " toggle" : ""}`} title={title} onContextMenu={onContextMenu} {...toggle}>
      <span className={`codicon codicon-${icon} sidebar-title-icon`} aria-hidden />
      <h2 className="sidebar-title-label">{label}</h2>
      {badge && <span className="sidebar-title-badge">{badge}</span>}
      {children && <span className="sidebar-title-actions">{children}</span>}
    </div>
  );
}
