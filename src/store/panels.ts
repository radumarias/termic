// The panels programs draw beside a task with `termic panel`
// (src-tauri/src/panels.rs), by that task. Loaded once, then kept by
// "panels://changed", which carries the whole panel.

import { create } from "zustand";
import { useShallow } from "zustand/react/shallow";
import { listen } from "@tauri-apps/api/event";
import { panelsAll, type PanelView } from "@/lib/ipc";
import { useApp } from "@/store/app";

interface PanelsState {
  byOwner: Record<string, PanelView>;
  /** The conversation open in a panel, a task id by owner. Here with the
   *  drafts, because looking at the files unmounts the tab. */
  chats: Record<string, string>;
  /** What is written to an agent and not sent yet, by task. */
  drafts: Record<string, string>;
  /** The question of an agent's that was answered last, by task. */
  answered: Record<string, { id: string; at: number }>;
}

export const usePanels = create<PanelsState>(() => ({ byOwner: {}, chats: {}, drafts: {}, answered: {} }));

const tasksOf = (v: PanelView) => v.panel.sections.flatMap(s => s.items).flatMap(i => i.tasks ?? []);

/** The entry whose conversation can be read, if the panel has one for `task`. */
export const readable = (v: PanelView, task: string) => tasksOf(v).find(t => t.task === task && !t.locked);

/** Whose panels are for this task, best first: its own, then those that list
 *  it, one with a program behind it before one left to read. */
export function panelOwners(byOwner: Record<string, PanelView>, taskId: string | undefined): string[] {
  const rank = (o: string) => o === taskId ? 0 : byOwner[o].connected ? 1 : 2;
  return Object.keys(byOwner)
    .filter(o => o === taskId || tasksOf(byOwner[o]).some(t => t.task === taskId))
    .sort((a, b) => rank(a) - rank(b));
}

/** Whose panel this task shows. An archived task's is for nobody. */
export function usePanelOwner(taskId: string | undefined): string | null {
  const owners = usePanels(useShallow(s => panelOwners(s.byOwner, taskId)));
  return useApp(s => owners.find(o => s.tasks.some(t => t.id === o && !t.archived)) ?? null);
}

export const openChat = (owner: string, task: string | null) => usePanels.setState(({ chats: { [owner]: _, ...chats } }) =>
  ({ chats: task ? { ...chats, [owner]: task } : chats }));

export const setAnswered = (task: string, last: { id: string; at: number } | null) => usePanels.setState(({ answered: { [task]: _, ...answered } }) =>
  ({ answered: last ? { ...answered, [task]: last } : answered }));

export const setDraft = (task: string, text: string) => usePanels.setState(({ drafts: { [task]: _, ...drafts } }) =>
  ({ drafts: text ? { ...drafts, [task]: text } : drafts }));

/** How many of its items wait for an answer that can be given now. */
export const panelAsks = (v: PanelView): number =>
  v.connected ? v.panel.sections.flatMap(s => s.items).filter(i => i.buttons?.length && !v.pending.includes(i.id)).length : 0;

export function initPanels(): () => void {
  // Owners heard about before the first load answered, which is older.
  const heard = new Set<string>();
  const un = listen<{ owner: string; view: PanelView | null }>("panels://changed", ({ payload: { owner, view } }) => {
    heard.add(owner);
    // Closed for good, or it would open by itself when it is listed again.
    const chat = usePanels.getState().chats[owner];
    if (chat && !(view && readable(view, chat))) openChat(owner, null);
    usePanels.setState(({ byOwner: { [owner]: _, ...byOwner } }) => ({ byOwner: view ? { ...byOwner, [owner]: view } : byOwner }));
  });
  // Only now, or a change in between would be in neither.
  void un.then(panelsAll).then(all => usePanels.setState(s => ({
    byOwner: { ...Object.fromEntries(Object.entries(all).filter(([o]) => !heard.has(o))), ...s.byOwner },
  })), () => {});
  return () => { void un.then(f => f()); };
}
