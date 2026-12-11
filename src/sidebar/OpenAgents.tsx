// Open Agents: every thread with a running `claude`, across projects and hosts, like VS Code's
// Open Editors. One flat list in sidebar order; the project name follows each title, dimmed.
import { useState, type MouseEvent } from "react";
import { stopAgent } from "../app/actions";
import { isLiveStatus, LOCAL_HOST } from "../ipc/types";
import { hostLabel, hostSections, useAppStore } from "../store/appStore";
import { useThreadStore } from "../store/threadStore";
import { CHATS_LABEL } from "./ProjectRow";
import { SectionHeader } from "./SectionHeader";
import { StatusGlyph } from "./StatusGlyph";

const COLLAPSED_KEY = "speedy.openAgentsCollapsed";

interface Props {
  unread?: ReadonlySet<string>;
  onThreadMenu: (e: MouseEvent, threadId: string) => void;
}

export function OpenAgents({ unread, onThreadMenu }: Props) {
  const projects = useAppStore((s) => s.projects);
  const groups = useAppStore((s) => s.groups);
  const hosts = useAppStore((s) => s.hosts);
  const selectedThreadId = useAppStore((s) => s.selectedThreadId);
  const selectThread = useAppStore((s) => s.selectThread);
  // A string, so status changes that don't change which threads are live don't re-render.
  const liveKey = useThreadStore((s) =>
    Object.keys(s.threads)
      .filter((id) => isLiveStatus(s.threads[id].status))
      .sort()
      .join("\n"),
  );
  const [collapsed, setCollapsed] = useState(() => localStorage.getItem(COLLAPSED_KEY) === "1");

  const live = new Set(liveKey ? liveKey.split("\n") : []);
  const multiHost = hosts.length > 1;
  const rows = hostSections({ projects, groups, hosts })
    .flatMap((h) => h.sections)
    .flatMap((sec) => sec.projects)
    .flatMap((project) =>
      project.threads
        .filter((t) => !t.archived && !t.terminal && live.has(t.id))
        .map((thread) => {
          const name = project.scratch ? CHATS_LABEL : project.name;
          // Only another host is named: with one host, or on this Mac, the project says enough.
          const where = multiHost && project.hostKey !== LOCAL_HOST ? `${name} · ${hostLabel(project.hostKey)}` : name;
          return { thread, where, path: project.scratch ? CHATS_LABEL : `${project.path}${multiHost ? ` (${hostLabel(project.hostKey)})` : ""}` };
        }),
    );

  if (rows.length === 0) return null;

  const toggle = () => {
    localStorage.setItem(COLLAPSED_KEY, collapsed ? "0" : "1");
    setCollapsed(!collapsed);
  };

  return (
    <section className="open-agents" aria-label="Open Agents">
      <SectionHeader
        icon={collapsed ? "chevron-right" : "chevron-down"}
        label="Open Agents"
        expanded={!collapsed}
        onClick={toggle}
        badge={collapsed ? String(rows.length) : undefined}
      />
      {!collapsed && (
        <div className="open-agents-list" role="list">
          {rows.map(({ thread, where, path }) => (
            <OpenAgentRow
              key={thread.id}
              threadId={thread.id}
              title={thread.title}
              where={where}
              path={path}
              selected={thread.id === selectedThreadId}
              unread={unread?.has(thread.id) ?? false}
              onSelect={() => selectThread(thread.id)}
              onContextMenu={(e) => onThreadMenu(e, thread.id)}
            />
          ))}
        </div>
      )}
    </section>
  );
}

interface RowProps {
  threadId: string;
  title: string;
  where: string;
  path: string;
  selected: boolean;
  unread: boolean;
  onSelect: () => void;
  onContextMenu: (e: MouseEvent) => void;
}

function OpenAgentRow({ threadId, title, where, path, selected, unread, onSelect, onContextMenu }: RowProps) {
  const status = useThreadStore((s) => s.threads[threadId]?.status) ?? "not_started";
  const background = useThreadStore((s) => s.threads[threadId]?.backgroundTasks.length ?? 0);
  return (
    <div
      role="listitem"
      aria-current={selected || undefined}
      className="open-agent-row sidebar-row"
      data-thread-id={threadId}
      title={`${title}\n${path}`}
      onClick={onSelect}
      onContextMenu={onContextMenu}
    >
      <StatusGlyph status={status} unread={unread} background={background} />
      <span className="open-agent-title">{title}</span>
      <span className="open-agent-where">{where}</span>
      <span className="row-actions">
        <button
          type="button"
          className="icon-button"
          aria-label={`Stop ${title}`}
          title="Stop Agent (keeps the thread)"
          onClick={(e) => {
            e.stopPropagation();
            void stopAgent(threadId);
          }}
        >
          <span className="codicon codicon-close" aria-hidden />
        </button>
      </span>
    </div>
  );
}
