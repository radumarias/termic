// The panels programs draw beside a task with `termic panel`
// (src-tauri/src/panels.rs), by that task. Loaded once, then kept by
// "panels://changed", which carries the whole panel.

import { create } from "zustand";
import { listen } from "@tauri-apps/api/event";
import { panelsAll, type PanelView } from "@/lib/ipc";

interface PanelsState {
  byOwner: Record<string, PanelView>;
  /** When what can be clicked in a panel last changed, by owner. */
  movedAt: Record<string, number>;
}

export const usePanels = create<PanelsState>(() => ({ byOwner: {}, movedAt: {} }));

/** A click this soon after the list moved was aimed at what was there before. */
export const SETTLE_MS = 500;

export const settled = (owner: string) => Date.now() - (usePanels.getState().movedAt[owner] ?? 0) >= SETTLE_MS;

/** Whose panel a task shows: its own, else the first that lists it. */
export function panelOwner(byOwner: Record<string, PanelView>, taskId: string | undefined): string | null {
  if (!taskId) return null;
  if (byOwner[taskId]) return taskId;
  const lists = (v: PanelView) => v.panel.sections.some(s => s.items.some(i => i.tasks?.some(t => t.task === taskId)));
  return Object.keys(byOwner).find(o => lists(byOwner[o])) ?? null;
}

/** How many of its items wait for an answer that can be given now. */
export const panelAsks = (v: PanelView): number =>
  v.connected ? v.panel.sections.flatMap(s => s.items).filter(i => i.buttons?.length && !v.pending.includes(i.id)).length : 0;

const targets = (v: PanelView | undefined) =>
  JSON.stringify(v?.panel.sections.map(s => s.items.map(i => [i.id, i.version, i.buttons?.map(b => b.id)])));

export function initPanels(): () => void {
  // Owners heard about before the first load answered, which is older.
  const heard = new Set<string>();
  void panelsAll().then(all => usePanels.setState(s => ({
    byOwner: { ...Object.fromEntries(Object.entries(all).filter(([o]) => !heard.has(o))), ...s.byOwner },
  })), () => {});
  const un = listen<{ owner: string; view: PanelView | null }>("panels://changed", ({ payload: { owner, view } }) => {
    heard.add(owner);
    usePanels.setState(s => {
      const { [owner]: before, ...byOwner } = s.byOwner;
      const { [owner]: at, ...movedAt } = s.movedAt;
      if (!view) return { byOwner, movedAt };
      const moved = targets(before) !== targets(view);
      return { byOwner: { ...s.byOwner, [owner]: view }, movedAt: { ...movedAt, [owner]: moved ? Date.now() : at ?? 0 } };
    });
  });
  return () => { void un.then(f => f()); };
}
