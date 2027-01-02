// A task's conversation inside a panel: the turns a phone shows, the question
// its agent is asking, and a box to write to it. Read only while on screen.
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ArrowLeft, SquareTerminal } from "lucide-react";
import {
  attentionAnswer, attentionQuestion, openPath, taskChat,
  type AgentQuestion, type AgentQuestionOption, type ChatTurn,
} from "@/lib/ipc";
import { answers } from "@/lib/attentionPanel";
import { claim, renderSanitized } from "@/lib/markdown/engine";
import { sendPromptHandler } from "@/lib/cliRpc";
import { sameJson } from "@/lib/structuralShare";
import { useSettled } from "@/hooks/useSettled";
import { useApp } from "@/store/app";
import { setAnswered, setDraft, usePanels } from "@/store/panels";
import { useUI } from "@/store/ui";
import { Button } from "@/components/ui/Button";

/** How often the conversation is read again while it is on screen. */
export const CHAT_REFRESH_MS = 1500;

/** Do `read` now, and again a while after each time it is done, or just once
 *  when nothing can change any more. */
function usePolled(read: () => Promise<unknown>, once: boolean) {
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    let left = false;
    const loop = async () => {
      // Closed to the menu bar, there is nobody to read it.
      if (!useUI.getState().windowless) await read();
      if (!left && !once) timer = setTimeout(loop, CHAT_REFRESH_MS);
    };
    void loop();
    return () => { left = true; clearTimeout(timer); };
  }, [read, once]);
}

/** How long an answered question may stay on the agent's screen before it can
 *  be answered again: until then a second click would type into what is next. */
export const ANSWERED_MS = 5000;

/** Close enough to the end to follow new turns. */
const NEAR_END_PX = 40;

/** A key for each turn that lasts when older ones fall off the front of the
 *  list, so that a new turn does not draw them all again. */
function keyed(turns: ChatTurn[]): [string, ChatTurn][] {
  const seen = new Map<string, number>();
  return turns.map(x => {
    const at = `${x.ts ?? ""} ${x.role}`;
    const n = seen.get(at) ?? 0;
    seen.set(at, n + 1);
    return [`${at} ${n}`, x];
  });
}

export default function PanelChat({ taskId, label, onBack }: { taskId: string; label: string; onBack: () => void }) {
  const { t } = useTranslation("task");
  const [turns, setTurns] = useState<ChatTurn[] | null>(null);
  const [problem, setProblem] = useState("");
  const [question, setQuestion] = useState<AgentQuestion | null>(null);
  const [note, setNote] = useState("");
  const sent = usePanels(s => !!question && s.answered[taskId]?.id === question.id);
  const draft = usePanels(s => s.drafts[taskId] ?? "");
  const [busy, setBusy] = useState(false);
  const scroller = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  const archived = useApp(s => !!s.tasks.find(x => x.id === taskId)?.archived);

  /** What its screen asks right now. */
  const look = useCallback(async () => {
    if (archived) return setQuestion(null), null;
    const q = await attentionQuestion(taskId).catch(() => null);
    setQuestion(old => sameJson(old, q) ? old : q);
    const last = usePanels.getState().answered[taskId];
    if (last && (last.id !== q?.id || Date.now() - last.at >= ANSWERED_MS)) setAnswered(taskId, null);
    return q;
  }, [taskId, archived]);

  const readTurns = useCallback(() => taskChat(taskId).then(
    next => { setTurns(old => sameJson(old, next) ? old : next); setProblem(""); },
    e => setProblem(String(e)),
  ), [taskId]);

  // Apart: the turns of an agent on a slow server can take long to come, and
  // its question must not wait for them.
  usePolled(readTurns, archived);
  usePolled(look, archived);

  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && following.current) el.scrollTop = el.scrollHeight;
  }, [turns, problem, question, sent, note]);

  const act = async (what: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setNote("");
    try { await what(); } finally { setBusy(false); }
  };

  const { ref, settled } = useSettled(question?.id ?? "");
  const answer = (q: AgentQuestion, o: AgentQuestionOption) => settled() && void act(async () => {
    try {
      await attentionAnswer(taskId, q, o);
      setAnswered(taskId, { id: q.id, at: Date.now() });
    } catch (e) {
      setNote(e === "stale" ? t("panel.questionChanged") : String(e));
    }
    await look();
  });

  const send = () => act(async () => {
    const prompt = draft.trim();
    if (!prompt) return;
    // Words typed at a menu would pick something from it.
    if (await look()) return setNote(t("panel.asksFirst", { agent: label }));
    try {
      const { mode } = await sendPromptHandler({ taskId, prompt, promptId: crypto.randomUUID() });
      // Not what was typed after it in the meantime.
      const now = usePanels.getState().drafts[taskId] ?? "";
      if (now.startsWith(draft)) setDraft(taskId, now.slice(draft.length));
      following.current = true;
      if (mode === "queued") setNote(t("panel.queued", { agent: label }));
    } catch (e) {
      const [, code, why] = /^cli_send:(\w+): (.*)$/s.exec((e as Error).message) ?? [];
      setNote(code === "no_agent" ? t("panel.notRunning", { agent: label }) : why ?? String(e));
    }
  });

  const options = answers(question);
  return (
    <div ref={ref} data-testid="panel-chat" className="flex min-h-0 flex-1 flex-col overflow-y-auto text-[13px] text-[var(--color-fg)]">
      <div className="flex h-9 shrink-0 items-center gap-1.5 border-b border-[var(--color-border-soft)] px-2">
        <Button size="icon" variant="ghost" data-testid="panel-chat-back" title={t("panel.back")} aria-label={t("panel.back")} onClick={onBack}>
          <ArrowLeft className="h-4 w-4" />
        </Button>
        <span className="min-w-0 truncate font-medium">{label}</span>
        {!archived && <Button size="sm" variant="ghost" data-testid="panel-chat-terminal" className="ml-auto text-[12.5px]"
          onClick={() => useApp.getState().setActiveTask(taskId)}>
          <SquareTerminal className="h-4 w-4" /> {t("panel.terminal")}
        </Button>}
      </div>
      <div ref={scroller} data-selectable className="min-h-0 flex-1 overflow-auto px-3 py-3"
        onScroll={e => {
          const el = e.currentTarget;
          following.current = el.scrollHeight - el.scrollTop - el.clientHeight < NEAR_END_PX;
        }}>
        {turns && keyed(turns).map(([key, x]) => <Turn key={key} turn={x} />)}
        {problem
          ? <div data-testid="panel-chat-problem" role="status" className="py-3 text-center text-[var(--color-fg-dim)]">{problem}</div>
          : turns?.length === 0 && <div data-testid="panel-chat-empty" className="py-6 text-center text-[var(--color-fg-dim)]">{t("panel.noChat")}</div>}
      </div>
      {archived
        ? <div data-testid="panel-chat-archived" className="shrink-0 border-t border-[var(--color-border-soft)] px-3 py-2 text-[12.5px] text-[var(--color-fg-dim)]">{t("panel.archived")}</div>
        : <div className="shrink-0 border-t border-[var(--color-border-soft)] p-2">
        {question && (
          <div data-testid="panel-chat-question" className="mb-2 rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-2)] p-2.5">
            <div>{question.title}</div>
            {question.body && <pre className="mt-1.5 max-h-40 overflow-auto whitespace-pre-wrap rounded bg-[var(--color-bg-1)] p-1.5 font-mono text-[11.5px]">{question.body}</pre>}
            <div className="mt-2 flex flex-col gap-1">
              {options.map(({ label: text, option }) => (
                <button key={option.keys} type="button" data-testid="panel-chat-option" data-answers disabled={busy || sent} onClick={() => answer(question, option)}
                  className="rounded-md border border-[var(--color-border-soft)] px-2 py-1 text-left hover:bg-[var(--color-hover)] disabled:opacity-50">
                  {text}
                </button>
              ))}
              {sent && <span className="text-[12px] text-[var(--color-fg-dim)]">{t("panel.sent")}</span>}
              {options.length === 0 && <span className="text-[var(--color-fg-dim)]">{t("panel.answerThere")}</span>}
            </div>
          </div>
        )}
        {note && <div data-testid="panel-chat-note" role="status" className="mb-1.5 px-1 text-[12.5px] text-[var(--color-fg-dim)]">{note}</div>}
        <div className="flex items-end gap-1.5">
          <textarea data-testid="panel-chat-input" rows={2} value={draft} onChange={e => setDraft(taskId, e.target.value)}
            placeholder={t("panel.write", { agent: label })} aria-label={t("panel.write", { agent: label })}
            onKeyDown={e => {
              // Not the Enter that picks a word from an input method.
              if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing || e.keyCode === 229) return;
              e.preventDefault();
              void send();
            }}
            className="min-w-0 flex-1 resize-none rounded-md border border-[var(--color-border)] bg-[var(--color-bg)] px-2 py-1.5 outline-none focus:border-[var(--color-accent-soft)]" />
          <Button size="sm" variant="primary" data-testid="panel-chat-send" disabled={busy} onClick={() => void send()}>{t("panel.send")}</Button>
        </div>
      </div>}
    </div>
  );
}

/** Compared by content: a read that found a new turn brings new objects for
 *  the others too. */
const Turn = memo(function Turn({ turn }: { turn: ChatTurn }) {
  const { t } = useTranslation("task");
  if (turn.role === "tool") {
    return (
      <details data-testid="panel-turn" data-role="tool" className="mb-2 text-[12.5px] text-[var(--color-fg-dim)]">
        <summary className="cursor-pointer truncate">
          {turn.tool && <span className="font-medium">{turn.tool} </span>}{turn.text}
          {turn.pending && <span className="ml-1.5 text-[var(--color-fg-faint)]">{t("panel.running")}</span>}
        </summary>
        {turn.detail && <pre className="mt-1 max-h-60 overflow-auto whitespace-pre-wrap rounded bg-[var(--color-bg-2)] p-2 font-mono text-[11.5px]">{turn.detail}</pre>}
      </details>
    );
  }
  if (turn.role === "user" || turn.role === "queued") {
    return (
      <div data-testid="panel-turn" data-role={turn.role} className="mb-3 ml-6 whitespace-pre-wrap break-words rounded-lg bg-[var(--color-bg-2)] px-2.5 py-1.5">
        {turn.text}
        {turn.role === "queued" && <div className="mt-0.5 text-[12px] text-[var(--color-fg-faint)]">{t("panel.unread")}</div>}
      </div>
    );
  }
  return <Reply text={turn.text} />;
}, (a, b) => sameJson(a.turn, b.turn));

function Reply({ text }: { text: string }) {
  const html = useMemo(() => replyHtml(text), [text]);
  const follow = (e: React.MouseEvent) => {
    const link = (e.target as Element).closest("a");
    if (!link) return;
    // This window never goes anywhere itself.
    e.preventDefault();
    const href = link.getAttribute("href") ?? "";
    if (/^(https?|mailto):/i.test(href)) void openPath(href);
  };
  // Contained: an agent can write any of the app's classes, and with those of
  // a dialog it could draw over the question it asks below.
  return (
    <div data-testid="panel-turn" data-role="assistant" className="markdown-body mb-3 [contain:layout_paint]"
      style={{ "--md-size": "13px", "--md-leading": 1.5, padding: 0 } as React.CSSProperties}
      onClick={follow}
      onAuxClick={e => { if (e.button === 1) follow(e); }}
      dangerouslySetInnerHTML={{ __html: html }} />
  );
}

/** An agent's reply, sanitized as the markdown preview does it. Without its
 *  pictures: fetching one tells its server what the address says, and an
 *  agent that read something hostile could be made to write that address.
 *  Diagrams and formulas stay their source: only the preview draws those, and
 *  a formula is as often two shell variables. */
function replyHtml(text: string): string {
  // Inert, so nothing loads before the pictures are out.
  const doc = document.createElement("template");
  doc.innerHTML = renderSanitized(text);
  claim(doc.content);
  for (const img of Array.from(doc.content.querySelectorAll("img"))) img.replaceWith(img.alt);
  for (const el of Array.from(doc.content.querySelectorAll(".math-inline"))) el.replaceWith(`$${el.textContent}$`);
  const source = (el: Element, text: string) => {
    const pre = document.createElement("pre");
    pre.textContent = text;
    el.replaceWith(pre);
  };
  for (const el of Array.from(doc.content.querySelectorAll(".math-block"))) source(el, `$$\n${el.textContent}\n$$`);
  for (const el of Array.from(doc.content.querySelectorAll<HTMLElement>("[data-mermaid]"))) {
    let text = "";
    try { text = decodeURIComponent(el.dataset.mermaid ?? ""); } catch { /* not ours */ }
    source(el, text);
  }
  return doc.innerHTML;
}
