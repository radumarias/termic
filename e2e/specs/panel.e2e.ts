// A program's panel (`termic panel`): its lists in the right panel of the task
// it is for, buttons that answer the program, and each agent's conversation.
//
// The program is the real CLI as a child process, the way one would use it:
// lists go to its stdin, presses come out of its stdout. The agent is a script
// that keeps a Claude transcript in a config dir of its own, so the
// conversation is read the way a real one is, without a model.
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { dataDir } from "../../wdio.conf";
import {
  archiveTask, clickPresent, cliBinary, createWorktreeTask, ensureActiveTask, openTask, requireTermicApi, setInputValue,
  snap, textOf, waitForAgentReady, waitForAppShell, waitGone, waitVisible,
} from "../helpers";

const isWindows = process.platform === "win32";

/** `termic panel <task>`, with what it printed so far. */
class Program {
  readonly events: any[] = [];
  exit: number | null = null;
  stderr = "";
  private child: ChildProcess;
  constructor(task: string) {
    this.child = spawn(cliBinary(), ["panel", task], {
      env: { ...process.env, TERMIC_DATA_DIR: dataDir, TERMIC_SOCKET: path.join(dataDir, "termic.sock") },
      stdio: ["pipe", "pipe", "pipe"],
    });
    let buf = "";
    this.child.stdout!.on("data", (d) => {
      buf += d;
      for (let nl; (nl = buf.indexOf("\n")) >= 0; buf = buf.slice(nl + 1)) this.events.push(JSON.parse(buf.slice(0, nl)));
    });
    this.child.stderr!.on("data", (d) => { this.stderr += d; });
    this.child.on("exit", (code) => { this.exit = code; });
  }
  show(panel: unknown) { this.child.stdin!.write(`${JSON.stringify(panel)}\n`); }
  async event(kind: string) {
    await browser.waitUntil(() => this.events.some(e => e.event === kind), { timeout: 10_000, timeoutMsg: `no ${kind} event: ${JSON.stringify(this.events)} ${this.stderr}` });
    return this.events.filter(e => e.event === kind).pop();
  }
  async close() {
    this.child.stdin!.end();
    await browser.waitUntil(() => this.exit !== null, { timeout: 10_000, timeoutMsg: "the program outlived its input" });
  }
  kill() { this.child.kill(); }
}

(isWindows ? describe.skip : describe)("a program's panel", () => {
  let lead = "", coder = "", other = "";
  let dir = "";
  let program: Program | null = null;
  const tab = '[data-testid="right-tab"][data-tab="Coordinator"]';
  const has = (sel: string) => browser.execute((s) => !!document.querySelector(s), sel);

  const panel = (version: string, note?: string) => ({
    title: "Coordinator", note,
    sections: [
      { title: "Needs you", items: [{ id: "plan", version, text: "Go ahead with the plan?\n1. Add the sign-in page\n2. Test it", buttons: [{ id: "yes", label: "Approve" }, { id: "no", label: "Not yet" }], tasks: [{ task: coder, label: "Coder", status: "Waiting" }] }] },
      { title: "Running", items: [{ id: "reviews", text: "Reviews of the sign-in page", tasks: [{ task: "not-open", label: "Codex", status: "Reviewing", locked: true }] }] },
      { title: "Done", items: [{ id: "old", text: "Fix the footer", detail: "Merged as 1a2b3c4" }] },
    ],
  });

  /** Click a button of the panel once a press counts: right after the list
   *  changed it does not, so the click is tried until it is taken. */
  const press = async (label: string) => browser.waitUntil(async () => {
    await browser.execute((l) => {
      const b = [...document.querySelectorAll<HTMLButtonElement>('[data-testid="panel-button"]')].find(x => x.textContent === l);
      if (b && !b.disabled) b.click();
    }, label);
    return browser.execute(() => [...document.querySelectorAll<HTMLButtonElement>('[data-testid="panel-button"]')].every(b => b.disabled));
  }, { timeout: 10_000, timeoutMsg: `the press of ${label} was never taken` });

  before(async () => {
    await waitForAppShell();
    await requireTermicApi();
    dir = mkdtempSync(path.join(tmpdir(), "termic-e2e-panel-"));
    const agent = path.join(dir, "chat.sh");
    writeFileSync(agent, [
      "#!/bin/sh",
      "log=\"$CLAUDE_CONFIG_DIR/projects/$(pwd | sed 's/[^A-Za-z0-9]/-/g')/s1.jsonl\"",
      "mkdir -p \"$(dirname \"$log\")\"",
      "say() { printf '{\"type\":\"%s\",\"message\":{\"role\":\"%s\",\"content\":[{\"type\":\"text\",\"text\":\"%s\"}]}}\\n' \"$1\" \"$1\" \"$2\" >> \"$log\"; }",
      "say user 'Add the sign-in page'",
      // With an attempt to lie over everything, the question below it too.
      "say assistant 'I will start with **the form**.<div class=\\\"fixed inset-0 z-50\\\"></div>'",
      "printf 'chat agent ready\\r\\n> '",
      "while IFS= read -r l; do",
      "  l=$(printf '%s' \"$l\" | tr -dc 'A-Za-z0-9 .?')",
      "  case \"$l\" in",
      "    *ask*) printf '\\033]777;notify;termic;agent needs your input\\007\\r\\nDo you want to proceed?\\r\\n\\342\\235\\257 1. Yes\\r\\n  2. No\\r\\n' ;;",
      `    '') echo picked > '${dir}/picked'; printf '\\033[2J\\033[Hpicked\\r\\n> ' ;;`,
      "    1*|2*) " + `echo picked > '${dir}/picked'; printf '\\033[2J\\033[Hpicked\\r\\n> ' ;;`,
      "    *) say user \"$l\"; say assistant \"You said: $l\"; printf 'ok\\r\\n> ' ;;",
      "  esac",
      "done",
      "",
    ].join("\n"));
    chmodSync(agent, 0o755);
    await browser.execute(async (cmd, cfg) => {
      const t = window.__termic!;
      const s = await t.ipc.settingsLoad();
      const fake = s.agents.find((a: any) => a.id === "fakeagent");
      const caps = { ...fake.capabilities, yolo_args: [], resume_args: [], session_id_args: [], resume_id_args: [], name_args: [] };
      s.agents = [...s.agents.filter((a: any) => a.id !== "chatagent"), { ...fake, id: "chatagent", display_name: "ChatAgent", command: cmd, args: [], extends: "claude", env: { CLAUDE_CONFIG_DIR: cfg }, builtin: false, capabilities: caps }];
      await t.ipc.settingsSave(s);
      await t.useApp.getState().loadAll();
    }, agent, path.join(dir, "config"));
    other = await openTask("e2e-panel-other", false);
    coder = await createWorktreeTask("e2e-panel-coder", "e2e-panel-coder", true, "chatagent");
    await waitForAgentReady(coder);
    lead = await openTask("e2e-panel-lead", true);
    await ensureActiveTask(lead);
    program = new Program("e2e-panel-lead");
  });

  after(async () => {
    program?.kill();
    for (const id of [lead, coder, other]) if (id) await archiveTask(id).catch(() => {});
    await browser.execute(async () => {
      const t = window.__termic!;
      const s = await t.ipc.settingsLoad();
      s.agents = s.agents.filter((a: any) => a.id !== "chatagent");
      await t.ipc.settingsSave(s);
    });
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  it("adds a tab to its task, and nowhere else", async () => {
    expect((await program!.event("ready")).owner_task).toBe(lead);
    // Nothing to show before the first list.
    expect(await has(tab)).toBe(false);
    program!.show(panel("v1"));
    await waitVisible(tab);
    await clickPresent(tab);
    await waitVisible('[data-testid="panel-section"]');
    expect(await browser.execute(() => [...document.querySelectorAll('[data-testid="panel-section"]')].map(s => s.getAttribute("data-title")))).toEqual(["Needs you", "Running", "Done"]);
    // An agent it lists shows it too; an unrelated task does not, and falls
    // back to a view it has.
    await ensureActiveTask(coder);
    await waitVisible('[data-testid="panel-owner"]');
    await ensureActiveTask(other);
    await waitGone(tab);
    expect(await has('[data-testid="right-tab"][data-tab="All files"][data-active="true"]')).toBe(true);
    await ensureActiveTask(lead);
    await waitVisible('[data-testid="panel-section"]');
    // The tabs fade from one to the other, and a picture of that shows two.
    await browser.waitUntil(() => browser.execute(() => getComputedStyle(document.querySelector('[data-testid="right-tab"][data-tab="All files"]')!).borderBottomColor === "rgba(0, 0, 0, 0)"), { timeout: 5_000 });
    await snap("panel-list.png");
  });

  it("tells the program which button was pressed, on which version", async () => {
    await press("Approve");
    expect(await program!.event("press")).toEqual({ event: "press", item: "plan", version: "v1", button: "yes" });
    expect(await textOf('[data-testid="panel-item"]')).toContain("Sent");
    await snap("panel-sent.png");
    program!.show(panel("v2", "The plan changed, so your answer was not used."));
    await browser.waitUntil(() => browser.execute(() => [...document.querySelectorAll<HTMLButtonElement>('[data-testid="panel-button"]')].every(b => !b.disabled)), { timeout: 10_000, timeoutMsg: "the next list never freed the buttons" });
    expect(await textOf('[data-testid="panel-note"]')).toContain("The plan changed");
    await press("Not yet");
    await browser.waitUntil(() => program!.events.filter(e => e.event === "press").length === 2, { timeout: 5_000 });
    expect(program!.events.filter(e => e.event === "press")[1]).toEqual({ event: "press", item: "plan", version: "v2", button: "no" });
    program!.show(panel("v3"));
  });

  it("answers a list it cannot show, and keeps the last good one", async () => {
    program!.show({ title: "", sections: [] });
    expect((await program!.event("error")).message).toContain("title");
    expect(await has('[data-testid="panel-section"]')).toBe(true);
  });

  it("opens an agent's conversation and writes to it", async () => {
    expect(await browser.execute(() => [...document.querySelectorAll<HTMLButtonElement>('[data-testid="panel-task"]')].map(b => b.disabled))).toEqual([false, true]);
    await clickPresent('[data-testid="panel-task"]');
    await browser.waitUntil(() => browser.execute(() => document.querySelectorAll('[data-testid="panel-turn"]').length === 2), { timeout: 15_000, timeoutMsg: "the conversation never showed" });
    expect(await textOf('[data-testid="panel-turn"][data-role="assistant"]')).toContain("I will start with the form.");
    // Nothing in a reply reaches outside it.
    expect(await browser.execute(() => {
      const box = document.querySelector('[data-testid="panel-chat-input"]')!;
      const r = box.getBoundingClientRect();
      const reply = document.querySelector('[data-testid="panel-turn"][data-role="assistant"]')!;
      const cover = reply.querySelector(".fixed")!.getBoundingClientRect(), own = reply.getBoundingClientRect();
      return [document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2) === box, cover.height <= own.height, getComputedStyle(reply.querySelector(".fixed")!).position];
    })).toEqual([true, true, "fixed"]);
    await setInputValue('[data-testid="panel-chat-input"]', "keep the old name");
    // The words and the conversation are still there after a look at the files.
    await clickPresent('[data-testid="right-tab"][data-tab="All files"]');
    await waitGone('[data-testid="panel-chat"]');
    await clickPresent(tab);
    await waitVisible('[data-testid="panel-chat-input"]');
    expect(await browser.execute(() => document.querySelector<HTMLTextAreaElement>('[data-testid="panel-chat-input"]')!.value)).toBe("keep the old name");
    await clickPresent('[data-testid="panel-chat-send"]');
    await browser.waitUntil(() => browser.execute(() => (document.querySelector('[data-testid="panel-chat"]')?.textContent ?? "").includes("You said: keep the old name")), { timeout: 20_000, timeoutMsg: "the agent never answered" });
    await snap("panel-chat.png");
  });

  it("answers the question an agent is asking", async () => {
    await setInputValue('[data-testid="panel-chat-input"]', "ask me");
    await clickPresent('[data-testid="panel-chat-send"]');
    await waitVisible('[data-testid="panel-chat-question"]');
    expect(await browser.execute(() => [...document.querySelectorAll('[data-testid="panel-chat-option"]')].map(b => b.textContent))).toEqual(["Yes", "No"]);
    await snap("panel-question.png");
    // With hardly any room, all of it can still be scrolled to.
    expect(await browser.execute(() => {
      const chat = document.querySelector<HTMLElement>('[data-testid="panel-chat"]')!;
      chat.style.cssText = "flex: none; height: 90px";
      const reached = ["panel-chat-option", "panel-chat-send"].map(id => {
        const el = [...chat.querySelectorAll(`[data-testid="${id}"]`)].pop()!;
        el.scrollIntoView({ block: "nearest" });
        const r = el.getBoundingClientRect();
        return r.bottom <= chat.getBoundingClientRect().bottom + 1 && el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
      });
      chat.style.cssText = "";
      chat.scrollTop = 0;
      return reached;
    })).toEqual([true, true]);
    // Tried until it is taken: right after the question shows, a click is not.
    await browser.waitUntil(async () => {
      await browser.execute(() => document.querySelector<HTMLButtonElement>('[data-testid="panel-chat-option"]')?.click());
      return existsSync(path.join(dir, "picked"));
    }, { timeout: 10_000, timeoutMsg: "the answer never reached the agent" });
    expect(readFileSync(path.join(dir, "picked"), "utf8").trim()).toBe("picked");
    await waitGone('[data-testid="panel-chat-question"]');
  });

  it("goes back to the list, and on to the agent's terminal", async () => {
    await clickPresent('[data-testid="panel-chat-back"]');
    await waitVisible('[data-testid="panel-section"]');
    await clickPresent('[data-testid="panel-task"]');
    await waitVisible('[data-testid="panel-chat-terminal"]');
    await clickPresent('[data-testid="panel-chat-terminal"]');
    await browser.waitUntil(() => browser.execute((id) => window.__termic!.useApp.getState().activeTaskId === id, coder), { timeout: 5_000 });
    await ensureActiveTask(lead);
  });

  it("keeps an archived agent's conversation to read, and restore brings the agent back", async () => {
    const cli = (...args: string[]) => JSON.parse(execFileSync(cliBinary(), [...args, "--output-format", "json"], {
      env: { ...process.env, TERMIC_DATA_DIR: dataDir, TERMIC_SOCKET: path.join(dataDir, "termic.sock") }, encoding: "utf8",
    }));
    const where = (await browser.execute((id) => window.__termic!.useApp.getState().tasks.find((x: any) => x.id === id)!.path, coder)) as string;
    cli("archive", coder, "--yes");
    expect(existsSync(where)).toBe(false);
    await waitVisible('[data-testid="panel-chat-archived"]');
    await browser.waitUntil(() => browser.execute(() => (document.querySelector('[data-testid="panel-chat"]')?.textContent ?? "").includes("You said: keep the old name")), { timeout: 15_000, timeoutMsg: "the archived conversation never showed" });
    expect(await has('[data-testid="panel-chat-input"]')).toBe(false);
    await snap("panel-archived.png");

    const setSetupScript = (script: string) => browser.execute(async (s) => {
      const t = window.__termic!;
      const p = t.useApp.getState().projects.find((x: any) => x.name === "fixture-repo");
      await t.ipc.projectUpdate({ ...p, setup_script: s });
      await t.useApp.getState().loadAll();
    }, script);
    const ran = path.join(where, "setup-ran");
    await setSetupScript("touch setup-ran");
    try {
      expect(cli("restore", coder)).toMatchObject({ task_id: coder, name: "e2e-panel-coder" });
      await browser.waitUntil(() => existsSync(ran), { timeout: 15_000, timeoutMsg: "setup never ran" });
      unlinkSync(ran);
      cli("archive", coder, "--yes");
      cli("restore", coder, "--no-setup");
    } finally {
      await setSetupScript("");
    }
    expect(existsSync(where)).toBe(true);
    await waitVisible('[data-testid="panel-chat-input"]');
    expect(cli("status", coder).task).toMatchObject({ tabs: [{ live: false }] });
    // Nobody else's task is on screen for it.
    expect(await browser.execute(() => window.__termic!.useApp.getState().activeTaskId)).toBe(lead);
    cli("send", coder, "--resume", "-p", "welcome back");
    await browser.waitUntil(() => browser.execute(() => (document.querySelector('[data-testid="panel-chat"]')?.textContent ?? "").includes("You said: welcome back")), { timeout: 30_000, timeoutMsg: "the restored agent never answered" });
    expect(existsSync(ran)).toBe(false);
    await clickPresent('[data-testid="panel-chat-back"]');
  });

  it("belongs to one program at a time", async () => {
    const second = new Program("e2e-panel-lead");
    await browser.waitUntil(() => second.exit !== null, { timeout: 10_000, timeoutMsg: "a second program was let in" });
    expect(second.exit).toBe(1);
    expect(second.stderr).toContain("already");
  });

  it("stays readable when the program leaves, and works again when it is back", async () => {
    await program!.close();
    expect(program!.exit).toBe(0);
    if (await has('[data-testid="panel-chat-back"]')) await clickPresent('[data-testid="panel-chat-back"]');
    await waitVisible('[data-testid="panel-offline"]');
    expect(await browser.execute(() => [...document.querySelectorAll<HTMLButtonElement>('[data-testid="panel-button"]')].every(b => b.disabled))).toBe(true);
    await snap("panel-offline.png");
    program = new Program("e2e-panel-lead");
    program.show(panel("v4"));
    await waitGone('[data-testid="panel-offline"]');
    await press("Approve");
    expect((await program.event("press")).version).toBe("v4");
  });
});
