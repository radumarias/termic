// @vitest-environment happy-dom
// An agent's conversation in the panel: what was said, the question it is
// asking, and a box to write to it.
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn().mockResolvedValue(() => {}), emitTo: vi.fn().mockResolvedValue(undefined) }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn().mockResolvedValue(undefined) }));
const ipc = vi.hoisted(() => ({
  taskChat: vi.fn(), attentionQuestion: vi.fn(), attentionAnswer: vi.fn(), openPath: vi.fn(),
  taskSetTabs: vi.fn(), detectClis: vi.fn(),
}));
vi.mock("@/lib/ipc", () => ipc);
vi.mock("@/lib/tabFocus", () => ({ focusTerminalTab: vi.fn(), focusMainTab: vi.fn(), focusPaneTab: vi.fn() }));
const rpc = vi.hoisted(() => ({ sendPromptHandler: vi.fn() }));
vi.mock("@/lib/cliRpc", () => rpc);

import { i18n } from "@/lib/i18n";
import { useApp } from "@/store/app";
import { usePanels } from "@/store/panels";
import { useUI } from "@/store/ui";
import { makeTask, makeTerminalTab, resetAppStore, seedTab } from "@/test-utils/store";
import type { ChatTurn } from "@/lib/ipc";
import { SETTLE_MS } from "@/hooks/useSettled";
import { fakeLayout } from "@/test-utils/layout";
import PanelChat, { ANSWERED_MS, CHAT_REFRESH_MS } from "./PanelChat";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root;
let host: HTMLDivElement;
let onBack: () => void;
const q = <T extends HTMLElement = HTMLElement>(id: string) => Array.from(host.querySelectorAll<T>(`[data-testid="${id}"]`));
const tick = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const TURNS: ChatTurn[] = [
  { role: "user", text: "Add the page" },
  { role: "tool", text: "npm test", tool: "Bash", detail: "3 passed" },
  { role: "tool", text: "src/app.ts", tool: "Edit", pending: true },
  { role: "assistant", text: "Done. See **the page** at [docs](https://example.com/docs)." },
];
const QUESTION = { id: "q1", kind: "menu", title: "Run this command?", body: "rm -r build", options: [
  { label: "Yes", keys: "MQ==", selected: true }, { label: "No", keys: "Mg==", selected: false }, { label: "Type something.", keys: "Mw==", selected: false },
] };

const mount = async () => {
  await act(async () => root.render(createElement(PanelChat, { taskId: "coder", label: "Coder", onBack })));
  await tick(SETTLE_MS);
};
const write = async (text: string) => {
  const box = q<HTMLTextAreaElement>("panel-chat-input")[0];
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(box, text);
    box.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => q("panel-chat-send")[0].click());
  await tick();
};

beforeEach(async () => {
  vi.restoreAllMocks();
  vi.resetAllMocks();
  vi.useFakeTimers();
  await i18n.changeLanguage("en");
  ipc.taskChat.mockResolvedValue(TURNS);
  ipc.attentionQuestion.mockResolvedValue(null);
  ipc.attentionAnswer.mockResolvedValue(undefined);
  rpc.sendPromptHandler.mockResolvedValue({ mode: "delivered", capable: true, tabId: "t1" });
  resetAppStore();
  usePanels.setState({ drafts: {}, answered: {} });
  fakeLayout();
  useApp.setState({ tasks: [makeTask({ id: "coder", name: "coder-1" })] });
  seedTab("coder", makeTerminalTab({ id: "t1", is_default: true }));
  onBack = vi.fn();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
});

describe("an agent's conversation", () => {
  it("shows who said what, with tool calls folded", async () => {
    await mount();
    expect(q("panel-turn").map(t => t.dataset.role)).toEqual(["user", "tool", "tool", "assistant"]);
    expect(host.querySelector("strong")?.textContent).toBe("the page");
    const [ran, running] = Array.from(host.querySelectorAll("details"));
    expect(ran.open).toBe(false);
    expect(ran.textContent).toContain("3 passed");
    expect(running.textContent).toContain("Running");
  });

  it("is there to read once the task is archived, with nobody to write to", async () => {
    useApp.setState({ tasks: [makeTask({ id: "coder", name: "coder-1", archived: true })] });
    await mount();
    expect(q("panel-turn")).toHaveLength(4);
    expect(q("panel-chat-archived")[0].textContent).toContain("archived");
    for (const gone of ["panel-chat-input", "panel-chat-send", "panel-chat-terminal"]) expect(q(gone), gone).toHaveLength(0);
    // What was said does not change any more, and its screen asks nothing.
    const reads = ipc.taskChat.mock.calls.length;
    await tick(CHAT_REFRESH_MS * 5);
    expect(ipc.taskChat).toHaveBeenCalledTimes(reads);
    expect(ipc.attentionQuestion).not.toHaveBeenCalled();
  });

  it("shows what the person typed and the agent has not read yet as theirs", async () => {
    ipc.taskChat.mockResolvedValue([...TURNS, { role: "queued", text: "use the **old** API" }]);
    await mount();
    const last = q("panel-turn")[4];
    expect(last.dataset.role).toBe("queued");
    expect(last.textContent).toContain("use the **old** API");
    expect(last.textContent).toContain("Not read yet");
  });

  it("follows the agent while on screen, and stops when it leaves", async () => {
    await mount();
    ipc.taskChat.mockResolvedValue([...TURNS, { role: "assistant", text: "One more thing" }]);
    await tick(CHAT_REFRESH_MS);
    expect(q("panel-turn")).toHaveLength(5);
    // Closed to the menu bar, there is nobody to read it.
    useUI.setState({ windowless: true });
    await tick(CHAT_REFRESH_MS);
    const before = ipc.taskChat.mock.calls.length;
    await tick(CHAT_REFRESH_MS * 5);
    expect(ipc.taskChat).toHaveBeenCalledTimes(before);
    useUI.setState({ windowless: false });
    await tick(CHAT_REFRESH_MS);
    expect(ipc.taskChat).toHaveBeenCalledTimes(before + 1);
    await act(async () => root.render(null));
    const asked = ipc.taskChat.mock.calls.length;
    await tick(CHAT_REFRESH_MS * 5);
    expect(ipc.taskChat).toHaveBeenCalledTimes(asked);
  });

  it("keeps what is on screen in place when the oldest turn falls off", async () => {
    const turns: ChatTurn[] = ["a", "b", "c"].map((text, n) => ({ role: "assistant", text, ts: `2026-01-01T00:00:0${n}Z` }));
    ipc.taskChat.mockResolvedValue(turns);
    await mount();
    const kept = q("panel-turn")[1];
    ipc.taskChat.mockResolvedValue([...turns.slice(1), { role: "assistant", text: "d", ts: "2026-01-01T00:00:09Z" }]);
    await tick(CHAT_REFRESH_MS);
    expect(q("panel-turn").map(t => t.textContent?.trim())).toEqual(["b", "c", "d"]);
    expect(q("panel-turn")[0]).toBe(kept);
  });

  it("shows a diagram as its source", async () => {
    ipc.taskChat.mockResolvedValue([{ role: "assistant", text: "```mermaid\ngraph TD; A-->B\n```\n\n<div class=\"mermaid-block\" data-mermaid=\"%\"></div>" }]);
    await mount();
    expect(host.querySelector("pre")?.textContent).toContain("graph TD; A-->B");
  });

  it("keeps a reply inside its own box", async () => {
    // What that is worth is for the real window to say (e2e/specs/panel.e2e.ts).
    await mount();
    expect(q("panel-turn")[3].className).toContain("[contain:layout_paint]");
  });

  it("keeps the dollar signs of what only looks like math", async () => {
    ipc.taskChat.mockResolvedValue([{ role: "assistant", text: "Copy it to $SRC/$FILE, where $x^2$ is.\n\n$$\na < b\n$$" }]);
    await mount();
    expect(q("panel-turn")[0].textContent).toContain("Copy it to $SRC/$FILE, where $x^2$ is.");
    expect(q("panel-turn")[0].textContent).toContain("$$\na < b\n$$");
  });

  it("never fetches a picture an agent's reply names", async () => {
    ipc.taskChat.mockResolvedValue([{ role: "assistant", text: '![chart](https://example.com/x.png?d=secret) <img src="https://example.com/y.png">' }]);
    await mount();
    expect(host.querySelectorAll("img")).toHaveLength(0);
    expect(host.textContent).toContain("chart");
  });

  it("opens a web link outside the window, and only a web link", async () => {
    ipc.taskChat.mockResolvedValue([{ role: "assistant", text: "[a](https://example.com/docs) [b](src/app.ts)" }]);
    await mount();
    const click = (a: Element) => { const e = new MouseEvent("click", { bubbles: true, cancelable: true }); act(() => { a.dispatchEvent(e); }); return e.defaultPrevented; };
    const [web, file] = Array.from(host.querySelectorAll('[data-testid="panel-turn"] a'));
    expect(click(web)).toBe(true);
    expect(ipc.openPath).toHaveBeenCalledExactlyOnceWith("https://example.com/docs");
    const middle = new MouseEvent("auxclick", { bubbles: true, cancelable: true, button: 1 });
    act(() => { file.dispatchEvent(middle); });
    expect(middle.defaultPrevented).toBe(true);
    expect(click(file), "the window itself never navigates").toBe(true);
    expect(ipc.openPath).toHaveBeenCalledTimes(1);
  });

  it("says why there is nothing to read", async () => {
    ipc.taskChat.mockRejectedValue("no claude session transcript found for this task (has the agent replied yet?)");
    await mount();
    expect(q("panel-chat-problem")[0].textContent).toContain("has the agent replied yet?");
  });

  it("says so when it can no longer be read", async () => {
    await mount();
    const scroller = q("panel-turn")[0].parentElement!;
    Object.defineProperty(scroller, "scrollHeight", { value: 900 });
    ipc.taskChat.mockRejectedValue("the server is offline");
    await tick(CHAT_REFRESH_MS);
    expect(scroller.scrollTop, "in view, under the last turn").toBe(900);
    expect(q("panel-turn")).toHaveLength(4);
    expect(q("panel-chat-problem")[0].textContent).toContain("the server is offline");
    ipc.taskChat.mockResolvedValue(TURNS);
    await tick(CHAT_REFRESH_MS);
    expect(q("panel-chat-problem")).toHaveLength(0);
  });
});

describe("answering the question it asks", () => {
  it("shows the options and sends the one chosen", async () => {
    ipc.attentionQuestion.mockResolvedValue(QUESTION);
    await mount();
    expect(q("panel-chat-question")[0].textContent).toContain("rm -r build");
    expect(q("panel-chat-option").map(b => b.textContent), "the free-text option is not a button").toEqual(["Yes", "No"]);
    ipc.attentionQuestion.mockResolvedValue(null);
    await act(async () => q("panel-chat-option")[1].click());
    await tick();
    expect(ipc.attentionAnswer).toHaveBeenCalledExactlyOnceWith("coder", QUESTION, QUESTION.options[1]);
    expect(q("panel-chat-question")).toHaveLength(0);
  });

  it("takes one answer, though the agent is slow to clear its question", async () => {
    ipc.attentionQuestion.mockResolvedValue(QUESTION);
    await mount();
    await act(async () => q("panel-chat-option")[0].click());
    await tick(CHAT_REFRESH_MS);
    expect(q("panel-chat-option").every(b => (b as HTMLButtonElement).disabled)).toBe(true);
    expect(q("panel-chat-question")[0].textContent).toContain("Sent");
    // Not even after a look at the files.
    await act(async () => root.render(null));
    await mount();
    expect(q("panel-chat-option").every(b => (b as HTMLButtonElement).disabled)).toBe(true);
    // It never took the keys, or asks the same again.
    await tick(ANSWERED_MS);
    await tick(CHAT_REFRESH_MS);
    expect(q("panel-chat-option").every(b => !(b as HTMLButtonElement).disabled)).toBe(true);
    // Once it is gone, the same one asked again is a new one.
    await act(async () => q("panel-chat-option")[0].click());
    ipc.attentionQuestion.mockResolvedValue(null);
    await tick(CHAT_REFRESH_MS);
    ipc.attentionQuestion.mockResolvedValue(QUESTION);
    await tick(CHAT_REFRESH_MS);
    expect(q("panel-chat-option").every(b => !(b as HTMLButtonElement).disabled)).toBe(true);
  });

  it("ignores a click aimed at the question before this one", async () => {
    ipc.attentionQuestion.mockResolvedValue({ ...QUESTION, id: "q0", title: "Read this file?" });
    await mount();
    ipc.attentionQuestion.mockResolvedValue(QUESTION);
    await tick(CHAT_REFRESH_MS - SETTLE_MS);
    expect(q("panel-chat-question")[0].textContent).toContain("Run this command?");
    await act(async () => q("panel-chat-option")[0].click());
    expect(ipc.attentionAnswer).not.toHaveBeenCalled();
    await tick(SETTLE_MS);
    await act(async () => q("panel-chat-option")[0].click());
    expect(ipc.attentionAnswer).toHaveBeenCalledTimes(1);
  });

  it("shows and answers a question though the conversation is slow to read", async () => {
    ipc.taskChat.mockReturnValue(new Promise(() => {}));
    await mount();
    await write("carry on");
    expect(q<HTMLButtonElement>("panel-chat-send")[0].disabled).toBe(false);
    ipc.attentionQuestion.mockResolvedValue(QUESTION);
    await tick(CHAT_REFRESH_MS);
    await tick(SETTLE_MS);
    await act(async () => q("panel-chat-option")[0].click());
    expect(ipc.attentionAnswer).toHaveBeenCalledTimes(1);
  });

  it("a question answered elsewhere says it changed", async () => {
    ipc.attentionQuestion.mockResolvedValue(QUESTION);
    ipc.attentionAnswer.mockRejectedValue("stale");
    await mount();
    await act(async () => q("panel-chat-option")[0].click());
    await tick();
    expect(q("panel-chat-note")[0].textContent).toContain("changed");
  });

  it("does not type a message into a menu", async () => {
    await mount();
    // It started asking after the last look at its screen.
    ipc.attentionQuestion.mockResolvedValue(QUESTION);
    await write("carry on");
    expect(rpc.sendPromptHandler).not.toHaveBeenCalled();
    expect(q("panel-chat-question")).toHaveLength(1);
    expect(q<HTMLTextAreaElement>("panel-chat-input")[0].value, "the words are kept").toBe("carry on");
  });
});

describe("writing to it", () => {
  it("sends, empties the box, and says when it will be read later", async () => {
    await mount();
    await write("  use the old name  ");
    expect(rpc.sendPromptHandler).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ taskId: "coder", prompt: "use the old name", promptId: expect.any(String) }));
    expect(q<HTMLTextAreaElement>("panel-chat-input")[0].value).toBe("");
    expect(q("panel-chat-note")).toHaveLength(0);
    rpc.sendPromptHandler.mockResolvedValue({ mode: "queued", capable: true, tabId: "t1" });
    await write("and one more");
    expect(q("panel-chat-note")[0].textContent).toContain("finishes");
  });

  it("keeps only what was typed while it was being sent", async () => {
    await mount();
    let sent!: (v: object) => void;
    rpc.sendPromptHandler.mockReturnValue(new Promise(r => { sent = r; }));
    await write("use the old API");
    await act(async () => usePanels.setState({ drafts: { coder: "use the old API and add tests" } }));
    await act(async () => sent({ mode: "delivered" }));
    expect(q<HTMLTextAreaElement>("panel-chat-input")[0].value).toBe(" and add tests");
  });

  it("sends on Enter, but not on the one that picks a word from an input method", async () => {
    await mount();
    const box = q<HTMLTextAreaElement>("panel-chat-input")[0];
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(box, "hello");
      box.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const enter = (init: KeyboardEventInit) => act(async () => { box.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true, ...init })); });
    await enter({ keyCode: 229 });
    await enter({ isComposing: true });
    await enter({ shiftKey: true });
    expect(rpc.sendPromptHandler).not.toHaveBeenCalled();
    await enter({ keyCode: 13 });
    await tick();
    expect(rpc.sendPromptHandler).toHaveBeenCalledTimes(1);
  });

  it("keeps the words while something else is looked at", async () => {
    await mount();
    ipc.attentionQuestion.mockResolvedValue(QUESTION);
    await write("half a thought");
    await act(async () => root.render(null));
    await mount();
    expect(q<HTMLTextAreaElement>("panel-chat-input")[0].value).toBe("half a thought");
  });

  it("sends nothing for an empty box", async () => {
    await mount();
    await write("   ");
    expect(rpc.sendPromptHandler).not.toHaveBeenCalled();
  });

  it("keeps the words when they could not be sent, and says why", async () => {
    await mount();
    rpc.sendPromptHandler.mockRejectedValue(new Error("cli_send:no_agent: no agent is running in this task. Rerun with --resume ..."));
    await write("hello");
    expect(q("panel-chat-note")[0].textContent).toContain("isn't running");
    expect(q("panel-chat-note")[0].textContent).not.toContain("--resume");
    expect(q<HTMLTextAreaElement>("panel-chat-input")[0].value).toBe("hello");
    rpc.sendPromptHandler.mockRejectedValue(new Error("cli_send:ambiguous: more than one agent is running"));
    await write("hello");
    expect(q("panel-chat-note")[0].textContent).toContain("more than one agent is running");
    expect(q("panel-chat-note")[0].textContent).not.toContain("cli_send");
  });

  it("goes back, and to the agent's terminal", async () => {
    await mount();
    await act(async () => q("panel-chat-back")[0].click());
    expect(onBack).toHaveBeenCalled();
    const setActiveTask = vi.fn();
    useApp.setState({ setActiveTask } as never);
    await act(async () => q("panel-chat-terminal")[0].click());
    expect(setActiveTask).toHaveBeenCalledWith("coder");
  });
});
