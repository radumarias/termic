// The panels a program shows through `termic panel` (src-tauri/src/panels.rs):
// whose tab a task sees, and which conversation stays open in it.
import { beforeEach, describe, expect, it, vi } from "vitest";

const handlers = vi.hoisted(() => new Map<string, (e: { payload: unknown }) => void>());
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn((topic: string, h: (e: { payload: unknown }) => void) => { handlers.set(topic, h); return Promise.resolve(() => handlers.delete(topic)); }),
}));
const ipc = vi.hoisted(() => ({ panelsAll: vi.fn() }));
vi.mock("@/lib/ipc", () => ipc);

import { initPanels, panelAsks, panelOwners, usePanels } from "./panels";
import type { PanelView } from "@/lib/ipc";

const view = (over: Partial<PanelView> = {}, version = "n1"): PanelView => ({
  connected: true, pending: [],
  panel: { title: "Coordinator", sections: [{ title: "Needs you", items: [{ id: "a1", version, text: "Go ahead?", buttons: [{ id: "yes", label: "Approve" }], tasks: [{ task: "coder", label: "Coder" }] }] }] },
  ...over,
});
const changed = (owner: string, v: PanelView | null) => handlers.get("panels://changed")!({ payload: { owner, view: v } });

beforeEach(() => {
  vi.useRealTimers();
  handlers.clear();
  usePanels.setState({ byOwner: {}, chats: {}, drafts: {}, answered: {} });
  ipc.panelsAll.mockReset().mockResolvedValue({});
});

describe("whose panel a task shows", () => {
  it("is its own, then those that list it, one with a program first", () => {
    const all = { lead: view(), coder: view() };
    expect(panelOwners({ lead: view() }, "lead")).toEqual(["lead"]);
    expect(panelOwners({ lead: view() }, "coder")).toEqual(["lead"]);
    expect(panelOwners(all, "coder"), "its own wins").toEqual(["coder", "lead"]);
    expect(panelOwners({ lead: view(), coder: view({ connected: false }) }, "coder")).toEqual(["coder", "lead"]);
    expect(panelOwners({ lead: view() }, "unrelated")).toEqual([]);
    expect(panelOwners({}, "lead")).toEqual([]);
    expect(panelOwners({ lead: view() }, undefined)).toEqual([]);
    expect(panelOwners({ old: view({ connected: false }), lead: view() }, "coder")).toEqual(["lead", "old"]);
  });
});

describe("how many answers a panel waits for", () => {
  it("counts items with buttons that were not pressed, while somebody hears it", () => {
    expect(panelAsks(view())).toBe(1);
    expect(panelAsks(view({ pending: ["a1"] }))).toBe(0);
    expect(panelAsks(view({ connected: false }))).toBe(0);
  });
});

describe("following the panels", () => {
  it("loads what is there, and an event that came first wins over it", async () => {
    let loaded!: (v: Record<string, PanelView>) => void;
    ipc.panelsAll.mockReturnValue(new Promise(r => { loaded = r; }));
    const stop = initPanels();
    expect(ipc.panelsAll, "a change in between would be in neither").not.toHaveBeenCalled();
    await vi.waitFor(() => expect(ipc.panelsAll).toHaveBeenCalled());
    changed("lead", view({}, "newer"));
    loaded({ lead: view({}, "older"), other: view() });
    await vi.waitFor(() => expect(Object.keys(usePanels.getState().byOwner).sort()).toEqual(["lead", "other"]));
    expect(usePanels.getState().byOwner.lead.panel.sections[0].items[0].version).toBe("newer");
    stop();
  });

  it("drops a panel that is gone", async () => {
    initPanels();
    changed("lead", view());
    changed("lead", null);
    expect(usePanels.getState().byOwner).toEqual({});
    // One the first load still names stays gone.
    await Promise.resolve();
    expect(usePanels.getState().byOwner).toEqual({});
  });
});

describe("two panels that list the same task", () => {
  it("stay in their order when one of them changes", () => {
    initPanels();
    changed("a", view());
    changed("b", view());
    changed("a", view({}, "n2"));
    expect(panelOwners(usePanels.getState().byOwner, "coder"), "or the tab would jump to the other").toEqual(["a", "b"]);
  });
});

describe("the conversation that is open", () => {
  it("closes for good once the program no longer lists it, or locks it", () => {
    initPanels();
    const lists = (task: object[]) => { const v = view(); v.panel.sections[0].items[0].tasks = task as never; return v; };
    for (const without of [lists([]), lists([{ task: "coder", label: "Coder", locked: true }]), null]) {
      changed("lead", view());
      usePanels.setState({ chats: { lead: "coder", other: "x" } });
      changed("lead", view({}, "n2"));
      expect(usePanels.getState().chats).toEqual({ lead: "coder", other: "x" });
      changed("lead", without);
      expect(usePanels.getState().chats, "and does not open by itself later").toEqual({ other: "x" });
    }
  });
});
