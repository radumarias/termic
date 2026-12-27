# Panels (`termic panel`)

A program can draw a list with buttons beside a task: its own tab in the right
panel, next to All files and Git. A program that coordinates agents is what it
was made for (what needs the person, what runs, what is done, and a way into
each agent's conversation), but Termic knows nothing about what a panel is for.

## For a program

Keep `termic panel <TASK>` running. It speaks JSON, one object a line:

- **stdin**: the WHOLE panel, each time something changes. There are no
  partial updates.
- **stdout**: what happens in it.

```json
{"title": "Coordinator", "sections": [
  {"title": "Needs you", "items": [
    {"id": "plan-1", "version": "a7", "text": "Go ahead with the plan?",
     "buttons": [{"id": "yes", "label": "Approve"}, {"id": "no", "label": "Not yet"}],
     "tasks": [{"task": "<termic task id>", "label": "Coder", "status": "Waiting"}]}]}]}
```

(on one line when you send it). `title` names the tab. A panel may carry a
`note`, shown above the list, and an item a `detail`, shown under its text.
`termic help panel` has every field and the exit codes, and `check_panel` in
`termic-proto/src/lib.rs` the limits. A whole panel is at most 1 MB.

| Event | When |
|---|---|
| `{"event":"ready","owner_task":"…"}` | once, first: the panel is yours |
| `{"event":"press","item":"…","version":"…","button":"…"}` | the person pressed a button |
| `{"event":"error","message":"…"}` | a list could not be shown; the last good one stays |

Skip events you do not know.

- **`version` is yours.** It comes back with a press, so you know which wording
  of the item was answered. Change it whenever the question changes.
- **A press needs an answer.** The item reads "Sent" and its buttons are off
  until your next panel, even when that panel is the same as before.
- **`tasks[].task` is a Termic task id.** A click opens that task's
  conversation in the panel, and the row shows Termic's own badge for what its
  agent is doing. Leave it out for something that is not a Termic task (yet).
  `locked` keeps the badge and closes the conversation. It is a hint about
  the program's rules, not protection: the task is still in the sidebar.
- **One program a task.** A second one is refused (exit 1).
- **When you leave, the list stays** to read, marked as not connected, with its
  buttons off. Send empty `sections` first to take it away.

## What the window does

The tab shows on the task the panel is drawn beside, and on every task it
lists (with a link back to the first), because those are the tasks someone is
on when a question comes. A count on the tab says how many items wait for an
answer. Nothing opens or takes focus by itself.

- A click within `SETTLE_MS` of the list moving is dropped: it was aimed at
  what stood there before. Everything above the last button counts, a note
  too, because it moves the buttons (`src/store/panels.ts`).
- A press names the version the window showed. Rust refuses it as stale when
  the panel has moved on since, and the panel says so.

The conversation view (`PanelChat.tsx`) is the one a phone has
([remote.md](remote.md)): turns read from the agent's own transcript
(`task_chat`), the question on its screen (`attention_question` /
`attention_answer`), and a box to write in. It reads every 1.5 s, and only
while it is on screen (not in windowless mode). A message goes in the way `termic send` does, so it
queues behind a turn that runs. While the agent asks something the box refuses
to send, because words typed at a menu would pick something from it. An agent
whose transcript Termic cannot read has no turns here, only its question and
the box. A list to tick has no buttons
here, only the terminal can send one. A diagram in a reply stays its source,
and only markdown's own classes are kept: with the app's, a reply could draw
over the question below it. Pictures are left out: loading one would tell its server
whatever an agent was talked into putting in the address.

## Who may do what

**Only the person presses.** `panel_press` is a Tauri command, with no CLI
verb and no MCP tool, so an agent can put a question on screen but never answer
one. Keep it that way: a program may merge code on a press. That holds against
the CLI and MCP, not against a program with full access to the machine, which
can write to the coordinator's files as well.

- Drawing needs the CLI token, like every other verb, so a sandboxed agent
  cannot do it (`cli_policy.rs`).
- A paired computer and a phone cannot draw or press. They see no panels.
- A panel is plain text. No HTML or markdown in it is read.
- Panels live in memory (`src-tauri/src/panels.rs`) and are gone when Termic
  quits. A program sends its panel again when it is back.

## Where it is

| | |
|---|---|
| Wire types, limits | `termic-proto/src/lib.rs`, `Command::Panel` (v38) |
| The command | `termic-cli/src/panel.rs` |
| The connection | `open_panel` / `run_panel_session` in `src-tauri/src/cli_server.rs` |
| Who has which panel, presses | `src-tauri/src/panels.rs` |
| Window | `src/store/panels.ts`, `PanelTab.tsx`, `PanelChat.tsx` |
| Whole flow, with the real CLI | `e2e/specs/panel.e2e.ts` |
