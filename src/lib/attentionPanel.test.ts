import { describe, expect, it } from "vitest";
import { answers, sameList, waitingTasks } from "./attentionPanel";

describe("the answers a button can give", () => {
  const ask = (...labels: string[]) => answers({ id: "q", kind: "menu", title: "", body: "", options: labels.map(label => ({ label, keys: "", selected: false })) }).map(a => a.label);

  it("are the ones that need no typing, without their explanation", () => {
    expect(ask("Yes", "No · and tell it why", "Type something.", "Chat about this")).toEqual(["Yes", "No"]);
    expect(answers(null)).toEqual([]);
  });

  it("are none for a list to tick, which one press does not answer", () => {
    expect(ask("[✔] Pizza", "[ ] Tacos", "[ ] Type something")).toEqual([]);
  });
});

describe("the needs-you panel's list", () => {
  const term = (extra: Record<string, unknown> = {}) => ({ type: "terminal", id: "x", ...extra });
  const tasks = [
    { id: "a", name: "fix-login", project_id: "p1" },
    { id: "b", name: "busy", project_id: "p1" },
    { id: "c", name: "gone", project_id: "p2", archived: true },
    { id: "d", name: "asking-mid-turn", project_id: "p2" },
  ];
  const tabs = {
    a: [term({ unread: { reason: "attention" } })],
    b: [term({ workState: "working" })],
    c: [term({ unread: { reason: "attention" } })],
    // Asking mid-turn is still waiting on the user (attention outranks working).
    d: [term({ workState: "working", unread: { reason: "attention" } })],
  };
  const name = (id: string) => ({ p1: "web", p2: "api" })[id] ?? "";

  it("lists the tasks waiting on the user, never an archived one", () => {
    expect(waitingTasks(tasks, tabs, name)).toEqual([
      { taskId: "a", name: "fix-login", project: "web" },
      { taskId: "d", name: "asking-mid-turn", project: "api" },
    ]);
  });

  it("only tells the panel when the list really changed", () => {
    const l = waitingTasks(tasks, tabs, name);
    expect(sameList(l, waitingTasks(tasks, tabs, name))).toBe(true);
    expect(sameList(l, l.slice(0, 1))).toBe(false);
  });

  it("lists a task whose caged agent waits on an Ask prompt, marked as asking", () => {
    const asking = new Set(["b", "c"]);
    expect(waitingTasks(tasks, tabs, name, asking)).toEqual([
      { taskId: "a", name: "fix-login", project: "web" },
      { taskId: "b", name: "busy", project: "web", asking: true },
      { taskId: "d", name: "asking-mid-turn", project: "api" },
    ]);
    // the prompt answered: the list changed, so the panel is told
    expect(sameList(waitingTasks(tasks, tabs, name, asking), waitingTasks(tasks, tabs, name))).toBe(false);
  });
});
