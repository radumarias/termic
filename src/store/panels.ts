// The panels programs draw beside a task with `termic panel`
// (src-tauri/src/panels.rs), by that task. Loaded once, then kept by
// "panels://changed", which carries the whole panel.

import { create } from "zustand";
import { listen } from "@tauri-apps/api/event";
import { panelsAll, type PanelView } from "@/lib/ipc";

interface PanelsState {
  byOwner: Record<string, PanelView>;
  /** When the buttons of a panel last changed or moved, by owner. */
  movedAt: Record<string, number>;
}

export const usePanels = create<PanelsState>(() => ({ byOwner: {}, movedAt: {} }));

/** A click this soon after the list moved was aimed at what was there before. */
export const SETTLE_MS = 500;

export const settled = (owner: string) => Date.now() - (usePanels.getState().movedAt[owner] ?? 0) >= SETTLE_MS;

/** Whose panel a task shows: its own, else the first that lists it, one with a
 *  program behind it before one left to read. */
export function panelOwner(byOwner: Record<string, PanelView>, taskId: string | undefined): string | null {
  if (!taskId) return null;
  if (byOwner[taskId]) return taskId;
  const lists = (v: PanelView) => v.panel.sections.some(s => s.items.some(i => i.tasks?.some(t => t.task === taskId)));
  const owners = Object.keys(byOwner).filter(o => lists(byOwner[o]));
  return owners.find(o => byOwner[o].connected) ?? owners[0] ?? null;
}

/** How many of its items wait for an answer that can be given now. */
export const panelAsks = (v: PanelView): number =>
  v.connected ? v.panel.sections.flatMap(s => s.items).filter(i => i.buttons?.length && !v.pending.includes(i.id)).length : 0;

export const moved = (owner: string) => usePanels.setState(s => ({ movedAt: { ...s.movedAt, [owner]: Date.now() } }));

/** What decides where each button is: everything down to the last of them. */
function targets(v: PanelView | undefined): string {
  if (!v) return "";
  const items = v.panel.sections.flatMap(s => s.items);
  const last = items.findLastIndex(i => i.buttons?.length);
  return JSON.stringify([v.connected, v.panel.note, items.slice(0, last + 1).map(i => ({ ...i, tasks: i.tasks?.length }))]);
}

export function initPanels(): () => void {
  // Owners heard about before the first load answered, which is older.
  const heard = new Set<string>();
  const un = listen<{ owner: string; view: PanelView | null }>("panels://changed", ({ payload: { owner, view } }) => {
    heard.add(owner);
    usePanels.setState(s => {
      const { [owner]: before, ...byOwner } = s.byOwner;
      const { [owner]: at, ...movedAt } = s.movedAt;
      if (!view) return { byOwner, movedAt };
      const differs = targets(before) !== targets(view);
      return { byOwner: { ...s.byOwner, [owner]: view }, movedAt: { ...movedAt, [owner]: differs ? Date.now() : at ?? 0 } };
    });
  });
  // Only now, or a change in between would be in neither.
  void un.then(panelsAll).then(all => usePanels.setState(s => ({
    byOwner: { ...Object.fromEntries(Object.entries(all).filter(([o]) => !heard.has(o))), ...s.byOwner },
  })), () => {});
  return () => { void un.then(f => f()); };
}
