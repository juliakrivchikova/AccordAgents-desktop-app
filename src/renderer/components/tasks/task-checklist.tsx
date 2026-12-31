import { useLayoutEffect, useRef, useState, type ComponentProps } from "react";
import { DotsSixVerticalIcon, PencilSimpleIcon, PlusIcon, XIcon } from "@phosphor-icons/react";

import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { t, useLocale, tMessage } from "@/renderer/lib/i18n";
import {
  TASK_CHECKLIST_ITEM_MAX_SOURCE_CHARS, TASK_CHECKLIST_MAX, checklistDropMove, checklistItemWithText, checklistOrderAfterDrop, checklistShownText, checklistText,
  checklistTextRefusal, type TaskChecklistItem
} from "../../../shared/taskChecklist";
import { MarkdownInline } from "../content/markdown-inline";
import { IconButton } from "../primitives";
import type { TaskUpdate } from "./task-fields";
import { TaskSectionHead } from "./task-sections";
import { useChecklistDrag } from "./use-checklist-drag";

/** What a change of an item shows until the server answers: its tick, its
 *  new text, or that it is gone. */
type Pending = { done?: boolean; text?: string; removed?: true };

/**
 * The task's checklist (mockup v7, 10; the User, 2026-12-03): what must be
 * done before the task is done, as agents passed it. She ticks and unticks
 * an item with its square box, rewords or removes it from the buttons that
 * show on hover, drags an item by its handle (or moves it with the arrow keys
 * on the handle) to another place, and adds one at the bottom, as agents do
 * with their tools.
 * A change shows at once and stays once the server keeps it; one it refuses
 * goes back, the task view saying why.
 */
export const TaskChecklist = (props: { items: readonly TaskChecklistItem[]; update: TaskUpdate }): JSX.Element => {
  useLocale();
  const [pending, setPending] = useState<ReadonlyMap<string, Pending>>(new Map());
  const [adding, setAdding] = useState(false);
  // The order a drag has just made, until the server answers.
  const [pendingOrder, setPendingOrder] = useState<readonly string[]>();
  const ordering = useRef(0);
  // The handle that moved its item with a key keeps the focus (the row is re-seated).
  const refocus = useRef<string>();
  // Changes of an item still waiting for the server: what it shows stays
  // until the last of them is answered (a quick tick and untick included).
  const waiting = useRef(new Map<string, number>());
  const full = props.items.length >= TASK_CHECKLIST_MAX;
  // Filled up while she was writing one: the line closes, and does not open
  // again by itself once an item goes.
  if (full && adding) setAdding(false);
  const send = (id: string, shown: Pending, change: Parameters<TaskUpdate>[0]["checklist"]): void => {
    waiting.current.set(id, (waiting.current.get(id) ?? 0) + 1);
    setPending((current) => new Map(current).set(id, { ...current.get(id), ...shown }));
    void props.update({ checklist: change }).finally(() => {
      const left = (waiting.current.get(id) ?? 1) - 1;
      if (left > 0) {
        waiting.current.set(id, left);
        return;
      }
      waiting.current.delete(id);
      setPending((current) => {
        const next = new Map(current);
        next.delete(id);
        return next;
      });
    });
  };
  const shownItems = props.items.flatMap((item) => {
    const shown = pending.get(item.id);
    return shown?.removed ? [] : [{ ...item, done: shown?.done ?? item.done, text: shown?.text ?? item.text }];
  });
  const items = pendingOrder
    ? [...shownItems].sort((a, b) => (pendingOrder.indexOf(a.id) + 1 || Infinity) - (pendingOrder.indexOf(b.id) + 1 || Infinity))
    : shownItems;
  const ids = items.map((item) => item.id);
  const move = (id: string, gap: number): void => {
    const change = checklistDropMove(ids, id, gap);
    if (!change) return;
    ordering.current += 1;
    setPendingOrder(checklistOrderAfterDrop(ids, id, gap));
    void props.update({ checklist: { move: [change] } }).finally(() => {
      ordering.current -= 1;
      if (ordering.current === 0) setPendingOrder(undefined);
    });
  };
  const dragging = useChecklistDrag(ids, move);
  useLayoutEffect(() => {
    if (!refocus.current) return;
    dragging.list.current?.querySelector<HTMLElement>(`[data-checklist-handle="${refocus.current}"]`)?.focus();
    refocus.current = undefined;
  }, [ids.join(",")]);
  const add = (
    <TaskChecklistAdd items={items} full={full} adding={adding} onAdding={setAdding}
      onAdd={(text) => props.update({ checklist: { add: [text] } })} />
  );
  return (
    <section className="task-section" data-testid="task-checklist">
      <TaskSectionHead title={t("Checklist")}>
        {items.length > 0 && <span className="task-section-count">{items.filter((item) => item.done).length}/{items.length}</span>}
      </TaskSectionHead>
      {items.length > 0 || adding ? (
        <div className="task-checklist">
          <ul className="task-checklist-list" ref={dragging.list} {...dragging.listProps}>
            {items.map((item, index) => (
              <TaskChecklistRow key={item.id} item={item} items={items}
                handle={{
                  ...dragging.handle(item.id),
                  onKeyDown: (event) => {
                    dragging.handle(item.id).onKeyDown?.(event);
                    // Only a key that moved it: the focus follows the item to its new row.
                    if (event.defaultPrevented) refocus.current = item.id;
                  }
                }}
                dragState={dragging.drag?.id === item.id ? "dragging" : dragging.line === index ? "before" : dragging.line === items.length && index === items.length - 1 ? "after" : undefined}
                onTick={(done) => send(item.id, { done }, done ? { check: [item.id] } : { uncheck: [item.id] })}
                onRename={(text) => send(item.id, { text }, { rename: [{ item: item.id, text }] })}
                onRemove={() => send(item.id, { removed: true }, { remove: [item.id] })} />
            ))}
          </ul>
          {add}
        </div>
      ) : add}
    </section>
  );
};

const TaskChecklistRow = (props: {
  item: TaskChecklistItem;
  items: readonly TaskChecklistItem[];
  onTick: (done: boolean) => void;
  onRename: (text: string) => void;
  onRemove: () => void;
  /** Pointer and key handlers of the drag handle (useChecklistDrag). */
  handle: Pick<ComponentProps<"button">, "onPointerDown" | "onKeyDown">;
  /** Dragged now, or where the dragged item would land: above this row or below it. */
  dragState?: "dragging" | "before" | "after";
}): JSX.Element => {
  useLocale();
  const [editing, setEditing] = useState(false);
  const { item } = props;
  return (
    <li className={`task-checklist-item${item.done ? " is-done" : ""}${props.dragState ? ` is-${props.dragState}` : ""}`} data-testid="task-checklist-item" data-done={item.done}
      data-item-id={item.id}>
      <Checkbox tone="neutral" checked={item.done} aria-label={checklistShownText(item.text)} onChange={(event) => props.onTick(event.target.checked)} />
      {editing ? (
        <TaskChecklistInput
          initial={item.text}
          label={t("Item")}
          taken={(text) => Boolean(checklistItemWithText(props.items.filter((other) => other.id !== item.id), text))}
          onCommit={(text) => {
            props.onRename(text);
            return Promise.resolve(undefined);
          }}
          onClose={() => setEditing(false)}
        />
      ) : (
        <>
          {/* Written as markdown: a link [text](url) shows its text (the User, 2026-12-04). */}
          <span className="task-checklist-text"><MarkdownInline text={item.text} /></span>
          <span className="task-checklist-tools">
            <IconButton icon={DotsSixVerticalIcon} size="xs" label={t("Move item")} tooltip={t("Drag to move")} aria-keyshortcuts="ArrowUp ArrowDown" className="task-checklist-handle"
              data-checklist-handle={item.id} {...props.handle} />
            <IconButton icon={PencilSimpleIcon} size="xs" label={t("Rename item")} tooltip={t("Rename")} onClick={() => setEditing(true)} />
            <IconButton icon={XIcon} size="xs" label={t("Remove item")} tooltip={t("Remove")} onClick={props.onRemove} />
          </span>
        </>
      )}
    </li>
  );
};

/** "Add item", and the line an item is written in: Enter adds it and leaves
 *  the line open for the next one, Escape or an empty line closes it. */
const TaskChecklistAdd = (props: {
  items: readonly TaskChecklistItem[];
  full: boolean;
  adding: boolean;
  onAdding: (adding: boolean) => void;
  onAdd: (text: string) => Promise<string | undefined>;
}): JSX.Element | null => {
  useLocale();
  if (props.full) return null;
  if (!props.adding) {
    return (
      <button type="button" className="task-add task-checklist-add" onClick={() => props.onAdding(true)} data-testid="task-checklist-add">
        <PlusIcon size={12} aria-hidden="true" />{t("Add item")}
      </button>
    );
  }
  return (
    <TaskChecklistInput
      initial=""
      label={t("New item")}
      keepOpen
      taken={(text) => Boolean(checklistItemWithText(props.items, text))}
      onCommit={props.onAdd}
      onClose={() => props.onAdding(false)}
    />
  );
};

/** One line of text for an item: committed on Enter or when it loses focus
 *  (a text the list has already is not: Enter says so, leaving drops it),
 *  Escape leaves it as it was. Once
 *  closed, or while its text is sent, nothing more is sent from it (the blur
 *  that follows Enter or Escape included). */
const TaskChecklistInput = (props: {
  initial: string;
  label: string;
  /** Stays open, emptied, after a commit (adding several in a row). */
  keepOpen?: boolean;
  taken: (text: string) => boolean;
  onCommit: (text: string) => Promise<string | undefined>;
  onClose: () => void;
}): JSX.Element => {
  useLocale();
  const [draft, setDraft] = useState(props.initial);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string>();
  const busy = useRef(false);
  const closed = useRef(false);
  /** The text the server just refused: leaving the field does not send it again. */
  const refusedText = useRef<string>();
  const close = (): void => {
    closed.current = true;
    props.onClose();
  };
  const commit = async (andClose: boolean): Promise<void> => {
    if (busy.current || closed.current) return;
    const text = checklistText(draft);
    if (!text || text === props.initial || (andClose && text === refusedText.current)) {
      close();
      return;
    }
    if (props.taken(text)) {
      // Left (focus gone): nothing is changed, as with Escape.
      if (andClose) close();
      else setError(t("This item is on the list already."));
      return;
    }
    // Too long: stays open with why, left or not, so what she wrote is not lost.
    const refusal = checklistTextRefusal(text);
    if (refusal) {
      setError(t(refusal));
      return;
    }
    busy.current = true;
    setSending(true);
    const refused = await props.onCommit(text);
    busy.current = false;
    setSending(false);
    if (refused) {
      refusedText.current = text;
      return;
    }
    setDraft("");
    if (andClose || !props.keepOpen) close();
  };
  return (
    <div className="task-checklist-input">
      <Input
        autoFocus
        aria-label={props.label}
        className="h-6.5 px-1.5"
        value={draft}
        maxLength={TASK_CHECKLIST_ITEM_MAX_SOURCE_CHARS}
        readOnly={sending}
        placeholder={props.keepOpen ? t("What must be done") : undefined}
        data-unsaved={(!sending && draft !== props.initial) || undefined}
        onChange={(event) => {
          setDraft(event.target.value);
          setError(undefined);
        }}
        onBlur={() => void commit(true)}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            void commit(false);
          }
          if (event.key === "Escape") {
            event.preventDefault();
            close();
          }
        }}
      />
      {error && <p className="task-error" role="alert">{tMessage(error)}</p>}
    </div>
  );
};
