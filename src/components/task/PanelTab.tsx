// The tab a program fills through `termic panel` (docs/panels.md): its lists,
// the buttons that answer it, and the way into each task's conversation.
import { lazy, Suspense, useState } from "react";
import { useTranslation } from "react-i18next";
import { ChevronRight, CornerLeftUp, Lock } from "lucide-react";
import { panelPress, type Panel, type PanelItem, type PanelTask } from "@/lib/ipc";
import { openChat, readable, usePanels } from "@/store/panels";
import { useApp } from "@/store/app";
import { usePrefs } from "@/store/prefs";
import { useSettled } from "@/hooks/useSettled";
import { useTaskLabel } from "@/lib/taskLabel";
import { selectStatusRowBadge, selectStatusRowDelegated } from "@/store/sidebarTabs";
import { TaskWorkBadge } from "@/components/TaskWorkBadge";
import { Button } from "@/components/ui/Button";

// It brings the markdown pipeline, which stays out of the first load.
const PanelChat = lazy(() => import("./PanelChat"));

export function PanelTab({ owner, taskId }: {
  /** The task the panel is drawn beside. */
  owner: string;
  /** The task on screen: the owner, or one the panel lists. */
  taskId: string;
}) {
  const { t } = useTranslation("task");
  const view = usePanels(s => s.byOwner[owner]);
  const ownerName = useTaskLabel(useApp(s => s.tasks.find(x => x.id === owner)));
  const chat = usePanels(s => s.chats[owner]);
  // The panel a click came too late for; the next one clears it.
  const [missed, setMissed] = useState<Panel | null>(null);
  const { ref, settled } = useSettled(JSON.stringify(view?.panel.sections.flatMap(s => s.items)
    .filter(i => i.buttons?.length).map(i => [i.id, i.version, i.text, i.detail, i.buttons])));
  if (!view) return null;
  const { panel, connected, pending } = view;

  // Only while the program lists it: it may close a conversation, too.
  const open = chat && readable(view, chat);
  if (open) {
    return (
      <Suspense fallback={null}>
        <PanelChat key={chat} taskId={chat} label={open.label} onBack={() => openChat(owner, null)} />
      </Suspense>
    );
  }

  const press = (item: PanelItem, button: string) => {
    if (!settled()) return;
    setMissed(null);
    panelPress(owner, item.id, item.version ?? "", button)
      .catch(() => setMissed(usePanels.getState().byOwner[owner]?.panel ?? null));
  };
  const sections = panel.sections.filter(s => s.items.length > 0);
  return (
    <div ref={ref} data-testid="panel" data-selectable className="min-h-0 flex-1 overflow-auto px-3 py-3 text-[13px] text-[var(--color-fg)]">
      {owner !== taskId && ownerName && (
        <button type="button" data-testid="panel-owner" title={t("panel.ownerTip")}
          onClick={() => useApp.getState().setActiveTask(owner)}
          className="mb-2 flex max-w-full items-center gap-1.5 rounded px-1 py-0.5 text-[12px] text-[var(--color-fg-dim)] hover:bg-[var(--color-hover)] hover:text-[var(--color-fg)]">
          <CornerLeftUp className="h-3.5 w-3.5 shrink-0" />
          <span className="truncate">{ownerName}</span>
        </button>
      )}
      {!connected && <Notice id="panel-offline">{t("panel.offline", { title: panel.title })}</Notice>}
      {panel.note && <Notice id="panel-note">{panel.note}</Notice>}
      {missed === panel && <Notice id="panel-stale">{t("panel.stale")}</Notice>}
      {sections.length === 0 && <div className="py-6 text-center text-[var(--color-fg-dim)]">{t("panel.empty")}</div>}
      {sections.map((s, n) => (
        <section key={n} data-testid="panel-section" data-title={s.title} className="mb-4">
          <h3 className="mb-1.5 text-[12px] font-medium text-[var(--color-fg-dim)]">{s.title}</h3>
          {s.items.map(i => (
            <Item key={i.id} item={i} sent={pending.includes(i.id)} connected={connected}
              onPress={b => press(i, b)} onOpen={task => openChat(owner, task)} />
          ))}
        </section>
      ))}
    </div>
  );
}

function Notice({ id, children }: { id: string; children: React.ReactNode }) {
  return (
    <div data-testid={id} role="status" className="mb-3 whitespace-pre-wrap break-words rounded-md bg-[var(--color-bg-2)] px-2.5 py-2 text-[12.5px] text-[var(--color-fg-dim)]">
      {children}
    </div>
  );
}

function Item({ item, sent, connected, onPress, onOpen }: {
  item: PanelItem; sent: boolean; connected: boolean;
  onPress: (button: string) => void; onOpen: (task: string) => void;
}) {
  const { t } = useTranslation("task");
  const buttons = item.buttons ?? [];
  return (
    <div data-testid="panel-item" className="mb-1.5 rounded-lg border border-[var(--color-border-soft)] bg-[var(--color-bg-2)] p-2.5">
      <div className="whitespace-pre-wrap break-words">{item.text}</div>
      {item.detail && <div className="mt-0.5 whitespace-pre-wrap break-words text-[12.5px] text-[var(--color-fg-dim)]">{item.detail}</div>}
      {buttons.length > 0 && (
        <div className="mt-2 flex flex-wrap items-center gap-1.5">
          {buttons.map((b, n) => (
            <Button key={b.id} size="sm" variant={n === 0 ? "primary" : "secondary"} data-testid="panel-button" data-answers
              disabled={sent || !connected} onClick={() => onPress(b.id)}>
              {b.label}
            </Button>
          ))}
          {sent && <span className="text-[12px] text-[var(--color-fg-dim)]">{t("panel.sent")}</span>}
        </div>
      )}
      {!!item.tasks?.length && (
        <div className="mt-2 flex flex-col border-t border-[var(--color-border-soft)] pt-1">
          {item.tasks.map((x, n) => <TaskRow key={n} entry={x} onOpen={onOpen} />)}
        </div>
      )}
    </div>
  );
}

/** One of the tasks behind an item: what the program says of it, and Termic's
 *  own mark for what its agent is doing. */
function TaskRow({ entry, onOpen }: { entry: PanelTask; onOpen: (task: string) => void }) {
  const { t } = useTranslation("task");
  const id = entry.task ?? "";
  const task = useApp(s => id ? s.tasks.find(x => x.id === id) : undefined);
  // An archived one can still be read.
  const known = !!task;
  const live = known && !task.archived;
  const settledHighlight = usePrefs(s => s.settledHighlight);
  const workingIndicator = usePrefs(s => s.workingIndicator);
  const attentionIndicator = usePrefs(s => s.attentionIndicator);
  const prefs = { settledHighlight, workingIndicator, attentionIndicator };
  const badge = useApp(selectStatusRowBadge(live ? id : "", prefs));
  const delegated = useApp(selectStatusRowDelegated(live ? id : "", prefs));
  const tip = entry.locked ? t("panel.locked") : known ? t("panel.openChat") : t("panel.noTask");
  return (
    <button type="button" data-testid="panel-task" disabled={!known || entry.locked} title={tip} onClick={() => onOpen(id)}
      className="-mx-1 flex items-center gap-2 rounded px-1 py-1 text-left text-[12.5px] enabled:hover:bg-[var(--color-hover)]">
      <span className="min-w-0 truncate">{entry.label}</span>
      {badge && <TaskWorkBadge reason={badge} delegated={delegated} testId="panel-task-badge" />}
      <span className="ml-auto shrink-0 text-[var(--color-fg-dim)]">{entry.status}</span>
      {entry.locked
        ? <Lock className="h-3.5 w-3.5 shrink-0 text-[var(--color-fg-faint)]" />
        : known && <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--color-fg-dim)]" />}
    </button>
  );
}
