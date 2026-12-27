// The needs-you panel (GH #468): the shape the main window sends it, and
// the pure part of choosing what to list, so it is testable without a store.
import type { AgentQuestion } from "@/lib/ipc";
import type { TerminalTab } from "@/lib/types";
import { aggregateTabsState } from "@/lib/cliAgentState";

/** One task waiting on the user, as the panel lists it. `asking`: its caged
 *  agent's `termic new` waits on the Ask prompt in the main window. */
export interface WaitingTask { taskId: string; name: string; project: string; asking?: boolean }

/** The answers a button can give, with the words to put on it. Not the ones
 *  that open the agent's own text box, and none of a list to tick: a press
 *  there ticks one, and the agent goes on waiting for the rest. */
export const answers = (q: AgentQuestion | null | undefined) =>
  (q?.options.some(o => /^\[[ ✔]\]/.test(o.label)) ? [] : q?.options ?? [])
    .filter(o => !/^(type something\.?|chat about this)$/i.test(o.label.trim()))
    .map(option => ({ label: option.label.split(" · ")[0], option }));

/** The tasks waiting on the user (the sidebar's "needs you" rule, plus the
 *  callers of a pending Ask prompt), in the order given. Archived tasks never
 *  count. */
export function waitingTasks(
  tasks: Array<{ id: string; name: string; project_id: string; archived?: boolean }>,
  tabs: Record<string, Array<{ type: string }>>,
  projectName: (id: string) => string,
  asking: ReadonlySet<string> = new Set(),
): WaitingTask[] {
  return tasks
    .filter(t => !t.archived)
    .filter(t => asking.has(t.id) || aggregateTabsState((tabs[t.id] ?? []).filter((x): x is TerminalTab => x.type === "terminal")) === "waiting")
    .map(t => ({ taskId: t.id, name: t.name, project: projectName(t.project_id), ...(asking.has(t.id) ? { asking: true } : {}) }));
}

export const sameList = (a: WaitingTask[], b: WaitingTask[]) =>
  a.length === b.length && a.every((x, i) => x.taskId === b[i].taskId && x.name === b[i].name && !!x.asking === !!b[i].asking);
