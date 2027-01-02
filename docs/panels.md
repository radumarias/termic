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
on when a question comes. A panel whose own task is archived shows nowhere. A
count on the tab says how many items wait for an answer. Nothing opens or
takes focus by itself.

- A click within `SETTLE_MS` of a button moving, or of what it answers
  changing, is dropped: it was aimed at what stood there before. The places
  are measured (`src/hooks/useSettled.ts`), because anything above a button
  moves it. The person's own scrolling is no move. The options in the
  conversation view obey it too.
- A press names the version the window showed. Rust refuses it as stale when
  the panel has moved on since, and the panel says so.

The conversation view (`PanelChat.tsx`) is the one a phone has
([remote.md](remote.md)): turns read from the agent's own transcript
(`task_chat`), the question on its screen (`attention_question` /
`attention_answer`), and a box to write in. It reads every 1.5 s, and only
while it is on screen (not in windowless mode). Which conversation is open and
what is written but not sent live in the store, because looking at the files
unmounts the tab. A message goes in the way `termic send` does, so it queues
behind a turn that runs. While the agent asks something the box refuses
to send, because words typed at a menu would pick something from it. An agent
whose transcript Termic cannot read has no turns here, only its question and
the box. The conversation of an archived task can be read too, once, with no
box: nobody is there to write to, and `termic restore` brings the task back. A
list to tick has no buttons
here, only the terminal can send one. An answered question keeps its buttons
off until the agent's screen moves on, for at most `ANSWERED_MS`: a second
click would type into whatever comes next. The question is polled apart from
the turns, which an agent on a slow server can take long to send.

An agent's reply is hostile input. It is sanitized as the markdown preview
does it, and its box is `contain: layout paint`, so that the app's own classes
(`fixed inset-0`) in it cannot draw over the question below. Pictures are left
out: loading one would tell its server whatever an agent was talked into
putting in the address. Diagrams and formulas stay their source.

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
| Window | `src/store/panels.ts`, `src/hooks/useSettled.ts`, `PanelTab.tsx`, `PanelChat.tsx` |
| Whole flow, with the real CLI | `e2e/specs/panel.e2e.ts` |
