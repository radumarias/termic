// @vitest-environment happy-dom
// The tab a program fills through `termic panel`: its lists, the buttons that
// answer it, and the way into each agent's conversation.
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn().mockResolvedValue(() => {}) }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn().mockResolvedValue(undefined) }));
const ipc = vi.hoisted(() => ({
  panelsAll: vi.fn(), panelPress: vi.fn(), taskChat: vi.fn(), attentionQuestion: vi.fn(),
  taskSetTabs: vi.fn(), detectClis: vi.fn(),
}));
vi.mock("@/lib/ipc", () => ipc);
vi.mock("@/lib/tabFocus", () => ({ focusTerminalTab: vi.fn(), focusMainTab: vi.fn(), focusPaneTab: vi.fn() }));
vi.mock("./PanelChat", () => ({ default: ({ taskId, onBack }: { taskId: string; onBack: () => void }) => createElement("button", { "data-testid": "chat", onClick: onBack }, taskId) }));

import { i18n } from "@/lib/i18n";
import { useApp } from "@/store/app";
import { usePanelOwner, usePanels } from "@/store/panels";
import { usePrefs } from "@/store/prefs";
import { makeTask, resetAppStore } from "@/test-utils/store";
import type { PanelView } from "@/lib/ipc";
import { SETTLE_MS } from "@/hooks/useSettled";
import { fakeLayout } from "@/test-utils/layout";
import { PanelTab } from "./PanelTab";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root;
let host: HTMLDivElement;
let now = 10_000;
const q = (id: string) => Array.from(host.querySelectorAll<HTMLButtonElement>(`[data-testid="${id}"]`));

const view = (over: Partial<PanelView> = {}): PanelView => ({
  connected: true, pending: [],
  panel: {
    title: "Coordinator", note: "Checks passed",
    sections: [
      { title: "Needs you", items: [{ id: "a1", version: "n1", text: "Go ahead?\n1. Add the page", detail: "Small change", buttons: [{ id: "yes", label: "Approve" }, { id: "no", label: "Not yet" }], tasks: [{ task: "coder", label: "Coder", status: "Waiting" }] }] },
      { title: "Running", items: [{ id: "r1", version: "", text: "Reviews", tasks: [{ task: "rev", label: "Codex", locked: true }, { label: "Claude", status: "In" }] }] },
      { title: "Done", items: [] },
    ],
  },
  ...over,
});
/** Show it, and let it stand long enough for a click to count. */
const show = async (v: PanelView, active = "lead", wait = SETTLE_MS) => {
  await act(async () => root.render(createElement(PanelTab, { owner: "lead", taskId: active })));
  await act(async () => usePanels.setState({ byOwner: { lead: v } }));
  now += wait;
};

beforeEach(async () => {
  vi.restoreAllMocks();
  vi.resetAllMocks();
  ipc.panelPress.mockResolvedValue(undefined);
  await i18n.changeLanguage("en");
  resetAppStore();
  usePanels.setState({ byOwner: {}, chats: {}, drafts: {}, answered: {} });
  vi.spyOn(Date, "now").mockImplementation(() => now);
  fakeLayout();
  useApp.setState({ tasks: [makeTask({ id: "lead", name: "Lead", branch: "lead-branch" }), makeTask({ id: "coder", name: "coder-1" }), makeTask({ id: "rev", name: "rev-1" })] });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

describe("the panel tab", () => {
  it("shows the note and every section that has something in it", async () => {
    await show(view());
    expect(q("panel-note")[0].textContent).toBe("Checks passed");
    expect(q("panel-section").map(s => s.dataset.title)).toEqual(["Needs you", "Running"]);
    expect(host.textContent).toContain("Go ahead?\n1. Add the page");
    expect(host.textContent).toContain("Small change");
    expect(q("panel-task")[0].textContent).toContain("Waiting");
  });

  it("shows a program's words as text, never as markup", async () => {
    const v = view();
    v.panel.sections[0].items[0].text = "<img src=x onerror=alert(1)> **bold**";
    await show(v);
    expect(host.querySelector("img")).toBeNull();
    expect(host.textContent).toContain("<img src=x onerror=alert(1)> **bold**");
  });

  it("sends the button with the version of the item that was on screen", async () => {
    await show(view());
    await act(async () => q("panel-button")[1].click());
    expect(ipc.panelPress).toHaveBeenCalledExactlyOnceWith("lead", "a1", "n1", "no");
  });

  it("ignores a click that lands right as the list moves", async () => {
    const ignored = async (why: string) => {
      await act(async () => q("panel-button")[0].click());
      expect(ipc.panelPress, why).not.toHaveBeenCalled();
    };
    await show(view());
    const reworded = view();
    reworded.panel.sections[0].items[0].text = "Go ahead?\n1. Drop the page";
    await show(reworded, "lead", 0);
    await ignored("it asks something else");
    await show(view());
    const split = view();
    split.panel.sections.unshift({ title: "Soon", items: [{ id: "s", version: "", text: "x" }] });
    await show(split, "lead", 0);
    await ignored("pushed down");
    await show(view());
    await show(view(), "coder", 0);
    await ignored("the way back to the lead is above it now");
    await show(view());
    // What stands under the buttons moves none of them.
    const below = view();
    below.panel.sections[1].items[0].text = "Reviews, 2 of 3";
    await show(below, "lead", 0);
    await act(async () => q("panel-button")[0].click());
    expect(ipc.panelPress).toHaveBeenCalledTimes(1);
  });

  it("holds the item's buttons until the program answers", async () => {
    await show(view({ pending: ["a1"] }));
    expect(q("panel-button").every(b => b.disabled)).toBe(true);
    expect(q("panel-item")[0].textContent).toContain("Sent");
    await show(view());
    expect(q("panel-button").every(b => !b.disabled)).toBe(true);
  });

  it("says so when the click came too late", async () => {
    // As it goes: the next list is here before the answer to the click.
    ipc.panelPress.mockImplementation(async () => {
      const next = view();
      next.panel.sections[0].items[0].version = "n2";
      usePanels.setState({ byOwner: { lead: next } });
      throw "stale";
    });
    await show(view());
    await act(async () => q("panel-button")[0].click());
    expect(q("panel-stale")).toHaveLength(1);
    // It pushed the buttons down.
    ipc.panelPress.mockClear();
    await act(async () => q("panel-button")[0].click());
    expect(ipc.panelPress).not.toHaveBeenCalled();
    await show(view(), "lead", 0);
    expect(q("panel-stale"), "gone with the next list").toHaveLength(0);
    // Which moved them up again.
    await act(async () => q("panel-button")[0].click());
    expect(ipc.panelPress).not.toHaveBeenCalled();
  });

  it("keeps the last list readable, with nothing to press, once the program is gone", async () => {
    await show(view({ connected: false }));
    expect(q("panel-offline")[0].textContent).toContain("Coordinator");
    expect(q("panel-button").every(b => b.disabled)).toBe(true);
    expect(q("panel-task")[0].disabled, "the conversation can still be read").toBe(false);
  });

  it("opens an agent's conversation and comes back; a locked one stays shut", async () => {
    await show(view());
    expect(q("panel-task")[1].disabled).toBe(true);
    expect(q("panel-task")[2].disabled, "nobody Termic has a task for").toBe(true);
    expect(q("panel-task")[2].textContent).toContain("In");
    await act(async () => q("panel-task")[0].click());
    await vi.waitFor(() => expect(q("chat")).toHaveLength(1));
    expect(q("chat")[0].textContent).toBe("coder");
    await act(async () => q("chat")[0].click());
    expect(q("panel-section")).toHaveLength(2);
  });

  it("opens the conversation of a task that is archived, which has no mark", async () => {
    useApp.setState(s => ({ tasks: s.tasks.map(x => x.id === "coder" ? { ...x, archived: true } : x) }));
    await show(view());
    expect(q("panel-task")[0].disabled).toBe(false);
    expect(q("panel-task-badge")).toHaveLength(0);
    await act(async () => q("panel-task")[0].click());
    await vi.waitFor(() => expect(q("chat")).toHaveLength(1));
  });

  it("closes a conversation the program locks", async () => {
    await show(view());
    await act(async () => q("panel-task")[0].click());
    await vi.waitFor(() => expect(q("chat")).toHaveLength(1));
    const locked = view();
    locked.panel.sections[0].items[0].tasks![0].locked = true;
    await show(locked);
    expect(q("chat")).toHaveLength(0);
    expect(q("panel-section")).toHaveLength(2);
  });

  it("keeps the conversation open while another tab of the right panel is looked at", async () => {
    await show(view());
    await act(async () => q("panel-task")[0].click());
    await vi.waitFor(() => expect(q("chat")).toHaveLength(1));
    await act(async () => root.render(null));
    await show(view());
    await vi.waitFor(() => expect(q("chat")).toHaveLength(1));
  });

  it("from an agent's task, leads back to the one that owns the panel", async () => {
    await show(view());
    expect(q("panel-owner")).toHaveLength(0);
    const setActiveTask = vi.fn();
    useApp.setState({ setActiveTask } as never);
    await show(view(), "coder");
    expect(q("panel-owner")[0].textContent).toContain("Lead");
    // Named as the sidebar names it.
    await act(async () => usePrefs.setState({ useBranchAsTaskName: true }));
    expect(q("panel-owner")[0].textContent).toContain("lead-branch");
    await act(async () => usePrefs.setState({ useBranchAsTaskName: false }));
    await act(async () => q("panel-owner")[0].click());
    expect(setActiveTask).toHaveBeenCalledWith("lead");
  });

  it("is not shown once the task that owns it is archived", async () => {
    const Probe = () => usePanelOwner("coder") ?? "nobody";
    usePanels.setState({ byOwner: { lead: view() } });
    await act(async () => root.render(createElement(Probe)));
    expect(host.textContent).toBe("lead");
    await act(async () => useApp.setState(s => ({ tasks: s.tasks.map(x => x.id === "lead" ? { ...x, archived: true } : x) })));
    expect(host.textContent).toBe("nobody");
  });

  it("an empty panel says there is nothing yet", async () => {
    await show(view({ panel: { title: "Coordinator", sections: [] } }));
    expect(host.textContent).toContain("Nothing here yet");
  });
});
