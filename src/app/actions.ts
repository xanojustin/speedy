// App-level flows shared by the sidebar, the empty state, and the menu shortcuts.
import { ask, message, open } from "@tauri-apps/plugin-dialog";
import { claudeStop, openFoldersTake, pathsExist, ptyHasForegroundChild, worktreeClean, worktreeUnused } from "../ipc/commands";
import type { Project, UnusedWorktree } from "../ipc/types";
import { findThread, useAppStore } from "../store/appStore";
import { ensureStarted, forgetStarted } from "../store/runtime";
import { getRuntime } from "../store/threadStore";
import { disposeThreadTerminals } from "../terminal/TerminalPane";
import { focusTerminal } from "../terminal/registry";
import { terminalsOf, useTerminalTabs } from "../terminal/tabs";

/** Opens the folder picker and adds the chosen folder (R2). */
export async function addProjectViaPicker(): Promise<void> {
  const picked = await open({ directory: true, multiple: false, title: "Add Project Folder" });
  const path = Array.isArray(picked) ? picked[0] : picked;
  if (path) useAppStore.getState().addProject(path);
}

/**
 * Adds folders dropped onto the window. Only directories become projects: `paths_exist`
 * is asked about each path with a trailing slash, which POSIX stat only resolves for a directory.
 */
export async function addDroppedPaths(paths: string[]): Promise<void> {
  if (!paths.length) return;
  const isDir = await pathsExist(paths.map((p) => p.replace(/\/+$/, "") + "/"));
  for (const [i, path] of paths.entries()) {
    if (isDir[i]) useAppStore.getState().addProject(path.replace(/\/+$/, "") || "/");
  }
}

/** Adds folders opened from outside the app (`speedy .`, Dock drops). Rust only queues directories. */
export async function addOpenedFolders(): Promise<void> {
  for (const path of await openFoldersTake()) useAppStore.getState().addProject(path);
}

/** New thread in the selected thread's project, else the first project, else pick a folder. */
export function newThread(projectId?: string): void {
  const s = useAppStore.getState();
  const target = projectId ?? findThread(s, s.selectedThreadId)?.project.id ?? s.projects[0]?.id;
  if (target) s.createThread(target);
  else void addProjectViaPicker();
}

/**
 * A terminal-only thread in the project: a shell in its folder, listed in the sidebar like a
 * thread, with no conversation. Defaults like `newThread`.
 */
export function newTerminalThread(projectId?: string): void {
  const s = useAppStore.getState();
  // Chats has no folder to open a shell in.
  const current = findThread(s, s.selectedThreadId)?.project;
  const target = projectId ?? (current && !current.scratch ? current.id : s.projects.find((p) => !p.scratch)?.id);
  if (!target) return void addProjectViaPicker();
  const id = s.createThread(target, { title: "Terminal", terminal: true });
  requestAnimationFrame(() => focusTerminal(id));
}

/** True when the terminal's shell runs a foreground job (e.g. `npm run dev`). */
export async function terminalBusy(terminalId: string): Promise<boolean> {
  try {
    return await ptyHasForegroundChild(terminalId);
  } catch {
    return false; // no PTY opened for this terminal yet
  }
}

/** True when closing would kill live work: the agent is Working or any of its shells runs a foreground job. */
async function isBusy(threadId: string): Promise<boolean> {
  if (getRuntime(threadId).status === "working") return true;
  const { ids } = terminalsOf(useTerminalTabs.getState().byThread, threadId);
  return (await Promise.all(ids.map(terminalBusy))).some(Boolean);
}

/** Stops a thread's agent and shell. Sessions stay on disk. */
async function stopThread(threadId: string): Promise<void> {
  const terminalOnly = findThread(useAppStore.getState(), threadId)?.thread.terminal;
  try {
    if (!terminalOnly) await claudeStop(threadId);
  } catch (err) {
    console.warn(`claude_stop(${threadId}) failed`, err);
  }
  // A restored thread must call claude_start again to leave Stopped.
  forgetStarted(threadId);
  try {
    disposeThreadTerminals(threadId);
  } catch (err) {
    console.warn(`disposeThreadTerminals(${threadId}) failed`, err);
  }
}

/**
 * Stops the thread's `claude` and nothing else: the thread, its session and its terminals stay, and
 * the next message starts it again. Asks first when that would cut off a turn.
 */
export async function stopAgent(threadId: string): Promise<void> {
  const found = findThread(useAppStore.getState(), threadId);
  if (!found || found.thread.terminal) return;
  const { status } = getRuntime(threadId);
  if (status === "working" || status === "awaiting_user") {
    const ok = await ask(`"${found.thread.title}" is still running. Stopping it ends the current turn.`, {
      title: "Stop agent?",
      kind: "warning",
      okLabel: "Stop",
      cancelLabel: "Cancel",
    });
    if (!ok) return;
  }
  try {
    await claudeStop(threadId);
  } catch (err) {
    console.warn(`claude_stop(${threadId}) failed`, err);
  }
  forgetStarted(threadId);
}

/**
 * Restarts the thread's `claude`, resuming its session, so it reloads what it only reads at startup:
 * MCP servers and their connections, settings, CLAUDE.md. Asks first when that would cut off a turn.
 */
export async function reloadThread(threadId: string): Promise<void> {
  const found = findThread(useAppStore.getState(), threadId);
  if (!found || found.thread.terminal) return;
  const { status } = getRuntime(threadId);
  if (status === "working" || status === "awaiting_user") {
    const ok = await ask(`"${found.thread.title}" is still running. Reloading stops the current turn.`, {
      title: "Reload thread?",
      kind: "warning",
      okLabel: "Reload",
      cancelLabel: "Cancel",
    });
    if (!ok) return;
  }
  if (status !== "not_started") {
    try {
      await claudeStop(threadId);
    } catch (err) {
      console.warn(`claude_stop(${threadId}) failed`, err);
    }
  }
  forgetStarted(threadId);
  await ensureStarted(threadId).catch(() => {}); // a failed start shows on the thread as Errored
}

/**
 * Close = archive (R3). A terminal thread has nothing to keep, so closing it removes it. Asks first
 * when the thread is busy. Returns whether it was closed.
 */
export async function closeThread(threadId: string): Promise<boolean> {
  const found = findThread(useAppStore.getState(), threadId);
  if (!found || found.thread.archived) return false;
  const terminalOnly = found.thread.terminal;
  if (await isBusy(threadId)) {
    const ok = await ask(
      terminalOnly
        ? `"${found.thread.title}" is still running a process. Closing it stops that process.`
        : `"${found.thread.title}" is still running. Closing it stops the agent and the terminal's running process.`,
      {
        title: terminalOnly ? "Close terminal?" : "Close thread?",
        kind: "warning",
        okLabel: terminalOnly ? "Close Terminal" : "Close Thread",
        cancelLabel: "Cancel",
      },
    );
    if (!ok) return false;
  }
  await stopThread(threadId);
  if (terminalOnly) useAppStore.getState().deleteThread(threadId);
  else useAppStore.getState().archiveThread(threadId);
  return true;
}

/**
 * Deletes a thread for good, after asking (and saying so when it's still running). Its CLI session
 * stays on disk, so Past Conversations can still resume it. Its worktree goes too, unless another
 * thread uses it or it has uncommitted changes; its branch only when merged. Returns whether it was deleted.
 */
export async function deleteThread(threadId: string): Promise<boolean> {
  const found = findThread(useAppStore.getState(), threadId);
  if (!found) return false;
  const { project, thread } = found;
  const running = await isBusy(threadId);
  const worktree = thread.worktree ? await ownWorktree(project, threadId, thread.worktree.path) : null;
  const ok = await ask(
    [
      running ? "It's still running: deleting stops the agent and the terminal's running process." : "",
      worktree ? worktreeFate(worktree) : "",
      thread.terminal ? "" : "The conversation stays in Past Conversations.",
    ]
      .filter(Boolean)
      .join("\n\n"),
    { title: `Delete "${thread.title}"?`, kind: "warning", okLabel: "Delete Thread", cancelLabel: "Cancel" },
  );
  if (!ok) return false;
  await stopThread(threadId);
  useAppStore.getState().deleteThread(threadId);
  if (worktree && !worktree.dirty) {
    try {
      const report = await worktreeClean(project.hostKey, project.path, [worktree.path]);
      if (report.skipped.length) {
        await message(report.skipped.map((s) => `Kept ${s.path}: ${s.reason}`).join("\n\n"), { title: "The worktree was kept", kind: "warning" });
      }
    } catch (err) {
      await message(String(err), { title: "Couldn't remove the worktree", kind: "error" });
    }
  }
  return true;
}

/**
 * The Speedy worktree holding `cwd`, when no other thread (archived ones included: they can be
 * restored) works in it. Null when it's shared or can't be looked up.
 */
async function ownWorktree(project: Project, threadId: string, cwd: string): Promise<UnusedWorktree | null> {
  // Every project counts: another project can sit in the same repository.
  const keep = useAppStore
    .getState()
    .projects.flatMap((p) => p.threads)
    .flatMap((t) => (t.id !== threadId && t.worktree ? [t.worktree.path] : []));
  try {
    const unused = await worktreeUnused(project.hostKey, project.path, keep);
    return unused.find((w) => cwd === w.path || cwd.startsWith(`${w.path}/`)) ?? null;
  } catch (err) {
    console.warn("worktree_unused failed", err);
    return null;
  }
}

function worktreeFate(w: UnusedWorktree): string {
  const name = worktreeName(w);
  if (w.dirty) return `Its worktree ${name} has uncommitted changes, so it's kept.`;
  if (!w.branch) return `Its worktree ${name} is removed too.`;
  return `Its worktree ${name} is removed too, ${w.merged ? "and the branch deleted (merged)." : "but the branch is kept (unmerged commits)."}`;
}

/** Removes a project from Speedy, stopping its threads first. Its CLI sessions stay on disk. */
export async function removeProject(projectId: string): Promise<boolean> {
  const project = useAppStore.getState().projects.find((p) => p.id === projectId);
  if (!project) return false;
  const live = project.threads.filter((t) => !t.archived);
  const busy = (await Promise.all(live.map((t) => isBusy(t.id)))).some(Boolean);
  if (busy) {
    const ok = await ask(`A thread in "${project.name}" is still running. Removing the project stops its agents and terminals.`, {
      title: "Remove project?",
      kind: "warning",
      okLabel: "Remove Project",
      cancelLabel: "Cancel",
    });
    if (!ok) return false;
  }
  // stopThread never rejects; stop them concurrently.
  await Promise.all(live.map((t) => stopThread(t.id)));
  useAppStore.getState().removeProject(projectId);
  return true;
}

/**
 * Removes the project repository's Speedy worktrees that no open thread uses (archived threads'
 * and leftovers), after listing them for confirmation. Git keeps worktrees with uncommitted
 * changes; their branches go only when merged.
 */
export async function cleanUpWorktrees(projectId: string): Promise<void> {
  const project = useAppStore.getState().projects.find((p) => p.id === projectId);
  if (!project) return;
  // Every project counts: another project can sit in the same repository.
  const keep = useAppStore
    .getState()
    .projects.flatMap((p) => p.threads)
    .flatMap((t) => (!t.archived && t.worktree ? [t.worktree.path] : []));
  const failed = async (err: unknown) => void (await message(String(err), { title: "Couldn't clean up worktrees", kind: "error" }));

  let unused;
  try {
    unused = await worktreeUnused(project.hostKey, project.path, keep);
  } catch (err) {
    return failed(err);
  }
  const removable = unused.filter((w) => !w.dirty);
  const dirty = unused.filter((w) => w.dirty);
  const kept = dirty.length ? ["", "Kept because they have uncommitted changes:", ...bullets(dirty.map(worktreeName))] : [];
  if (!removable.length) {
    await message(["No worktrees to clean up.", ...kept].join("\n"), { title: "Worktrees", kind: "info" });
    return;
  }
  const ok = await ask(
    [
      ...bullets(removable.map((w) => `${worktreeName(w)} — ${!w.branch ? "detached" : w.merged ? "branch deleted (merged)" : "branch kept (unmerged commits)"}`)),
      ...kept,
    ].join("\n"),
    {
      title: `Remove ${removable.length} worktree${removable.length === 1 ? "" : "s"} from "${project.name}"?`,
      kind: "warning",
      okLabel: "Remove",
      cancelLabel: "Cancel",
    },
  );
  if (!ok) return;

  let report;
  try {
    report = await worktreeClean(project.hostKey, project.path, removable.map((w) => w.path));
  } catch (err) {
    return failed(err);
  }
  // Archived threads whose worktree is gone fall back to the project folder if restored.
  const removed = (path: string) => report.removed.some((r) => path === r || path.startsWith(`${r}/`));
  for (const t of project.threads) {
    if (t.archived && t.worktree && removed(t.worktree.path)) useAppStore.getState().updateThread(t.id, { worktree: null });
  }
  // The confirmation already said what would happen; speak up only when git refused something.
  if (report.skipped.length) {
    await message(report.skipped.map((s) => `Kept ${s.path}: ${s.reason}`).join("\n\n"), { title: "Some worktrees were kept", kind: "warning" });
  }
}

const worktreeName = (w: UnusedWorktree) => w.branch ?? w.path.split("/").pop()!;

/** A bulleted list that stays short enough for a dialog. */
function bullets(items: string[], max = 12): string[] {
  const shown = items.slice(0, max).map((s) => `• ${s}`);
  return items.length > max ? [...shown, `…and ${items.length - max} more`] : shown;
}
