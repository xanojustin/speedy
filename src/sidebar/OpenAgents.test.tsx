import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", async () => (await import("../app/testing/tauriMock")).coreMock);
vi.mock("@tauri-apps/api/event", async () => (await import("../app/testing/tauriMock")).eventMock);
vi.mock("@tauri-apps/api/webview", async () => (await import("../app/testing/tauriMock")).webviewMock);
vi.mock("@tauri-apps/plugin-dialog", async () => (await import("../app/testing/tauriMock")).dialogMock);

import { App } from "../app/App";
import { callsTo, dialog, project, stateWith } from "../app/testing/tauriMock";
import { resetBackend, runtime } from "../app/testing/reset";
import type { ThreadStatus } from "../ipc/types";
import { useAppStore } from "../store/appStore";
import { useThreadStore } from "../store/threadStore";

const section = () => screen.queryByRole("region", { name: "Open Agents" });
const rowTexts = () => [...section()!.querySelectorAll(".open-agent-row")].map((r) => [r.querySelector(".open-agent-title")!.textContent, r.querySelector(".open-agent-where")!.textContent]);

function seed(statuses: Record<string, ThreadStatus>) {
  useThreadStore.setState({ threads: Object.fromEntries(Object.entries(statuses).map(([id, s]) => [id, runtime(s)])) });
}

async function renderApp() {
  render(<App />);
  await screen.findByRole("navigation", { name: "Projects" });
}

beforeEach(() => {
  localStorage.clear();
  resetBackend(stateWith([project("api", [{}, {}]), project("web", [{}, { terminal: true }, { archived: true }])], null));
});
afterEach(cleanup);

describe("Open Agents", () => {
  it("lists only threads with a running agent, in sidebar order, each with its project", async () => {
    seed({ "api-t1": "stopped", "api-t2": "working", "web-t1": "idle", "web-t2": "idle", "web-t3": "idle" });
    await renderApp();
    expect(rowTexts()).toEqual([
      ["api thread 2", "api"],
      ["web thread 1", "web"],
    ]);
  });

  it("is hidden when nothing is running", async () => {
    seed({ "api-t1": "stopped", "api-t2": "not_started" });
    await renderApp();
    expect(section()).toBeNull();
  });

  it("selects the thread on click", async () => {
    seed({ "web-t1": "awaiting_user" });
    await renderApp();
    fireEvent.click(within(section()!).getByText("web thread 1"));
    expect(useAppStore.getState().selectedThreadId).toBe("web-t1");
  });

  it("stops the agent, asking first when it's mid-turn, and keeps the thread", async () => {
    seed({ "api-t1": "idle", "api-t2": "working" });
    await renderApp();
    fireEvent.click(within(section()!).getByRole("button", { name: "Stop api thread 1" }));
    await waitFor(() => expect(callsTo("claude_stop").map((c) => c.args)).toEqual([{ threadId: "api-t1" }]));
    expect(dialog.ask).not.toHaveBeenCalled();

    vi.mocked(dialog.ask).mockResolvedValueOnce(false);
    fireEvent.click(within(section()!).getByRole("button", { name: "Stop api thread 2" }));
    await waitFor(() => expect(dialog.ask).toHaveBeenCalledTimes(1));
    expect(callsTo("claude_stop")).toHaveLength(1);
    expect(useAppStore.getState().projects[0].threads.every((t) => !t.archived)).toBe(true);
  });

  it("collapses to a count, and remembers it", async () => {
    seed({ "api-t1": "idle", "web-t1": "idle" });
    await renderApp();
    const header = within(section()!).getByRole("button", { name: /Open Agents/ });
    fireEvent.click(header);
    expect(header).toHaveAttribute("aria-expanded", "false");
    expect(section()!.querySelector(".open-agent-row")).toBeNull();
    expect(within(section()!).getByText("2")).toBeInTheDocument();
    cleanup();
    await renderApp();
    expect(within(section()!).getByRole("button", { name: /Open Agents/ })).toHaveAttribute("aria-expanded", "false");
  });
});
