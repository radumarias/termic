// The needs-you panel (GH #468): a floating window that lists the tasks
// waiting on you, each with its question and a button per answer.
//
// A fake agent asks the way a real one does: Termic's attention OSC, then a
// numbered menu the screen reader understands. Answering from the panel has
// to reach that agent, which writes a marker file, and the panel goes away
// once nothing waits.
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { archiveTask, cliRpc, openTask, requireTermicApi, sidebarBadge, snap, submitToAgent, waitForAgentReady, waitForAppShell, waitForWorkBadge } from "../helpers";

const isWindows = process.platform === "win32";

/** The fake agent under another command, so that a case decides what it asks. */
const addAgent = (id: string, name: string, command: string) => browser.execute(async (id, name, command) => {
  const t = window.__termic!;
  const s = await t.ipc.settingsLoad();
  const fake = s.agents.find((a: any) => a.id === "fakeagent");
  const caps = { ...fake.capabilities, yolo_args: [], resume_args: [], session_id_args: [], resume_id_args: [], name_args: [] };
  s.agents = [...s.agents.filter((a: any) => a.id !== id), { ...fake, id, display_name: name, command, args: [], builtin: false, capabilities: caps }];
  await t.ipc.settingsSave(s);
  await t.useApp.getState().loadAll();
}, id, name, command);

const removeAgent = (id: string) => browser.execute(async (id) => {
  const t = window.__termic!;
  const s = await t.ipc.settingsLoad();
  s.agents = s.agents.filter((a: any) => a.id !== id);
  await t.ipc.settingsSave(s);
}, id);

/** The panel's handle, found by its own page; WebDriver is left on it. */
async function panelHandle(): Promise<string | null> {
  for (const h of await browser.getWindowHandles()) {
    try {
      await browser.switchToWindow(h);
      // getUrl, not a script: a window still loading may not run one yet.
      if ((await browser.getUrl()).includes("attention.html")) return h;
    } catch { /* closing */ }
  }
  return null;
}

(isWindows ? describe.skip : describe)("the needs-you panel", () => {
  let taskId = "";
  let mainHandle = "";
  let dir = "";
  let marker = "";

  before(async () => {
    await waitForAppShell();
    await requireTermicApi();
    mainHandle = await browser.getWindowHandle();
    dir = mkdtempSync(path.join(tmpdir(), "termic-e2e-ask-"));
    marker = path.join(dir, "picked");
    const agent = path.join(dir, "ask.sh");
    writeFileSync(agent, [
      "#!/bin/sh",
      "printf 'ask agent ready\\r\\n> '",
      "while IFS= read -r l; do",
      "  case \"$l\" in",
      "    *ask*) printf '\\033]777;notify;termic;agent needs your input\\007\\r\\nDo you want to proceed?\\r\\n\\342\\235\\257 1. Yes\\r\\n  2. No\\r\\n' ;;",
      `    *) printf 'picked\\r\\n> '; echo picked > '${marker}' ;;`,
      "  esac",
      "done",
      "",
    ].join("\n"));
    chmodSync(agent, 0o755);
    await addAgent("askagent", "AskAgent", agent);
    await browser.execute(() => window.__termic!.usePrefs.getState().setAttentionPanel(true));
  });

  after(async () => {
    await browser.switchToWindow(mainHandle).catch(() => {});
    await browser.execute(() => window.__termic!.usePrefs.getState().setAttentionPanel(false));
    if (taskId) await archiveTask(taskId);
    await removeAgent("askagent");
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  it("stays away while nothing waits", async () => {
    taskId = await openTask("e2e-ask", true, "askagent");
    await waitForAgentReady(taskId);
    expect(await panelHandle()).toBeNull();
    await browser.switchToWindow(mainHandle);
  });

  /** What the main window and WebDriver see, for a failure to say why. */
  const diagnose = async () => {
    await browser.switchToWindow(mainHandle).catch(() => {});
    const app = await browser.execute((id) => {
      const s = window.__termic!;
      const tabs = (s.useApp.getState().tabs[id] ?? []).map((t: any) => ({ type: t.type, unread: t.unread?.reason ?? null, work: t.workState ?? null }));
      return { pref: s.usePrefs.getState().attentionPanel, tabs, error: (window as any).__termicAttentionError ?? null };
    }, taskId).catch((e: unknown) => String(e));
    const pages: string[] = [];
    for (const h of await browser.getWindowHandles()) {
      try { await browser.switchToWindow(h); pages.push(await browser.execute(() => location.href)); } catch { pages.push("(gone)"); }
    }
    await browser.switchToWindow(mainHandle).catch(() => {});
    return JSON.stringify({ app, pages });
  };

  // Every case starts and ends on the main window: a failure that left
  // WebDriver on the panel took the next case down with it.
  afterEach(async () => { await browser.switchToWindow(mainHandle).catch(() => {}); });

  it("shows the waiting task's question, and answers it from there", async () => {
    await submitToAgent(taskId, "ask");
    let handle: string | null = null;
    // A new webview window can take a while to come up on a loaded CI runner.
    await browser.waitUntil(async () => (handle = await panelHandle()) !== null, { timeout: 40_000 })
      .catch(async () => { throw new Error(`the panel never opened for a waiting task: ${await diagnose()}`); });
    await browser.waitUntil(
      () => browser.execute(() => document.querySelectorAll('[data-testid="attention-option"]').length === 2),
      { timeout: 10_000, timeoutMsg: "the panel never showed the question's two options" },
    );
    expect(await browser.execute((id) => !!document.querySelector(`[data-testid="attention-card-${id}"]`), taskId)).toBe(true);
    expect(await browser.execute(() => [...document.querySelectorAll('[data-testid="attention-option"]')].map(b => b.textContent))).toEqual(["Yes", "No"]);
    await snap("attention-panel.png");
    await browser.execute(() => (document.querySelector('[data-testid="attention-option"]') as HTMLElement).click());
    await browser.waitUntil(() => existsSync(marker), { timeout: 10_000, timeoutMsg: "the answer never reached the agent" });
    expect(readFileSync(marker, "utf8").trim()).toBe("picked");
    void handle;
    await browser.switchToWindow(mainHandle);
  });

  it("goes away once nothing waits", async () => {
    // The answer cleared the wait (as typing it would), so nothing waits and
    // the main window hides the panel; the handle can stay listed while
    // hidden, so a hidden page counts as gone.
    await browser.waitUntil(async () => !(await browser.execute((id) => (window.__termic!.useApp.getState().tabs[id] ?? [])
      .some((t: any) => t.unread?.reason === "attention"), taskId)), { timeout: 10_000, timeoutMsg: "the answer did not clear the wait" });
    await browser.waitUntil(async () => {
      const h = await panelHandle();
      const hidden = h === null || !(await browser.execute(() => document.visibilityState === "visible"));
      await browser.switchToWindow(mainHandle);
      return hidden;
    }, { timeout: 15_000, timeoutMsg: "the panel stayed up with nothing waiting" });
  });
});

// A menu that comes before the agent's first turn (trusting a folder) is one
// no hook reports. `termic send` used to type into it, and its Enter confirmed
// whatever was highlighted.
(isWindows ? describe.skip : describe)("a menu at an agent's start", () => {
  const NAME = "e2e-trust";
  let taskId = "";
  let dir = "";
  let marker = "";

  before(async () => {
    await waitForAppShell();
    await requireTermicApi();
    dir = mkdtempSync(path.join(tmpdir(), "termic-e2e-trust-"));
    marker = path.join(dir, "typed");
    const agent = path.join(dir, "trust.sh");
    writeFileSync(agent, [
      "#!/bin/sh",
      "printf 'Do you trust this folder?\\r\\n\\342\\235\\257 1. No, exit\\r\\n  2. Yes\\r\\n'",
      `while IFS= read -r l; do printf '%s\\n' "$l" >> '${marker}'; printf '\\033[2J\\033[Hready\\r\\n> '; done`,
      "",
    ].join("\n"));
    chmodSync(agent, 0o755);
    await addAgent("trustagent", "TrustAgent", agent);
    taskId = await openTask(NAME, true, "trustagent");
    await browser.waitUntil(async () => JSON.stringify((await cliRpc({ cmd: "logs", task: NAME })).data ?? "").includes("Yes"),
      { timeout: 20_000, timeoutMsg: "the agent never showed its menu" });
  });

  after(async () => {
    if (taskId) await archiveTask(taskId);
    await removeAgent("trustagent");
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  it("gets nothing typed into it, and shows that it needs you", async () => {
    expect(await sidebarBadge(taskId)).not.toBe("attention");
    const sent = await cliRpc({ cmd: "send", task: NAME, prompt: "add the page" });
    expect(sent.ok).toBe(false);
    expect(JSON.stringify(sent.error)).toContain("not typing");
    expect(existsSync(marker)).toBe(false);
    await waitForWorkBadge(taskId, "attention");
    await snap("attention-at-start.png");
  });

  it("is what `termic wait` reports", async () => {
    const waited = await cliRpc({ cmd: "wait", task: NAME, timeout_ms: 10_000 });
    expect(JSON.stringify(waited)).toContain("needs_input");
  });

  it("takes an answer sent on purpose, and then a prompt", async () => {
    expect((await cliRpc({ cmd: "send", task: NAME, prompt: "2" })).ok).toBe(true);
    await browser.waitUntil(() => existsSync(marker), { timeout: 10_000, timeoutMsg: "the answer never reached the agent" });
    await browser.waitUntil(async () => (await cliRpc({ cmd: "send", task: NAME, prompt: "add the page" })).ok === true,
      { timeout: 10_000, timeoutMsg: "the prompt was refused with no menu left" });
    await browser.waitUntil(() => readFileSync(marker, "utf8").includes("add the page"), { timeout: 10_000, timeoutMsg: "the prompt never reached the agent" });
  });
});
