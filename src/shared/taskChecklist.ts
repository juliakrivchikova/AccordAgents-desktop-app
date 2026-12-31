/**
 * A task's checklist (the User, 2026-12-03): what must be done before the
 * task is done, as the User's skills name it ("close the Jira ticket",
 * "remove the worktree", "stop local services"). Agents pass the items when
 * they make a task and tick them as they go; the User ticks, adds, rewords
 * and removes them in the task too. Nothing adds items by itself: the app
 * only carries them. A task with open items is never moved to a done column
 * (the server refuses it, hub/taskChecklist.ts). Not the plan: the plan is
 * the agent's working steps and never holds a task back.
 */

import { markdownInlinePlainText } from "./markdownInline";
import { type AppText, appSentence } from "./i18n/appText";

/** Items a task keeps at most, and an item's length: what it shows, a
 *  markdown link `[text](url)` counted by its text (the User, 2026-12-04),
 *  and its whole text with the links' addresses (a list read in full stays
 *  a few tens of kilobytes; lists carry only the count). */
export const TASK_CHECKLIST_MAX = 50;
export const TASK_CHECKLIST_ITEM_MAX_CHARS = 200;
export const TASK_CHECKLIST_ITEM_MAX_SOURCE_CHARS = 600;

export interface TaskChecklistItem {
  /** Kept while the item lives: renames and ticks name it by this (or by its text). */
  id: string;
  text: string;
  done: boolean;
}

/** Items done and in all, as lists give it (no texts). */
export interface TaskChecklistProgress {
  done: number;
  total: number;
}

/** Where an item goes: its place counted from 1 (`at`), or next to another
 *  item (named by id or text). None given: at the end. */
export interface TaskChecklistPosition {
  at?: number;
  before?: string;
  after?: string;
}

/** A change of a task's checklist, applied to the items as they stand when
 *  it arrives (no baseVersion needed): items named by id or by their text.
 *  Applied in this order: add, rename, check, uncheck, remove, insert, move,
 *  order (a place counts the list as the steps before it left it). */
export interface TaskChecklistChange {
  /** New items, open, at the end (one already on the list is not added twice). */
  add?: string[];
  /** New items, open, each at a place (one already on the list is not added twice: move it). */
  insert?: Array<{ text: string } & TaskChecklistPosition>;
  /** Items moved to a place, the others keeping their order. */
  move?: Array<{ item: string } & TaskChecklistPosition>;
  /** The whole order: every item once, by id or text. */
  order?: string[];
  /** Items reworded: the item (id or text) and its new text. */
  rename?: Array<{ item: string; text: string }>;
  /** Items ticked, and unticked. */
  check?: string[];
  uncheck?: string[];
  /** Items taken off. */
  remove?: string[];
}

/** Items as stored, read back: anything else is left out. */
export function parsedChecklist(json: string | null | undefined): TaskChecklistItem[] {
  if (!json) return [];
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch {
    return [];
  }
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is TaskChecklistItem => typeof item?.id === "string" && typeof item?.text === "string")
    .map((item) => ({ id: item.id, text: item.text, done: item.done === true }));
}

export function checklistProgress(items: readonly TaskChecklistItem[]): TaskChecklistProgress | undefined {
  return items.length ? { done: items.filter((item) => item.done).length, total: items.length } : undefined;
}

/** Where a drag drops an item: `gap` counts the places between the rows as
 *  they stand (0 above the first, the row count below the last). The move
 *  that puts it there, named by the item it lands next to (so an item an
 *  agent added meanwhile is not lost), or undefined when it stays where it is. */
export function checklistDropMove(ids: readonly string[], id: string, gap: number): { item: string; before: string } | { item: string; after: string } | undefined {
  const index = ids.indexOf(id);
  if (index < 0 || !Number.isInteger(gap) || gap < 0 || gap > ids.length || gap === index || gap === index + 1) return undefined;
  return gap < ids.length ? { item: id, before: ids[gap] } : { item: id, after: ids[ids.length - 1] };
}

/** The ids in the order a move of `id` to `gap` leaves them (checklistDropMove's gap). */
export function checklistOrderAfterDrop(ids: readonly string[], id: string, gap: number): string[] {
  if (!checklistDropMove(ids, id, gap)) return [...ids];
  const rest = ids.filter((other) => other !== id);
  rest.splice(gap > ids.indexOf(id) ? gap - 1 : gap, 0, id);
  return rest;
}

/** Items not done yet. */
export function openChecklistCount(progress: TaskChecklistProgress | undefined): number {
  return progress ? progress.total - progress.done : 0;
}

/** A move that puts a task in a done column, by the columns' kinds: made
 *  there (no column before), or moved from one that is not done (between
 *  done columns it is done already). Only such a move waits for its items. */
export function movesIntoDone(fromKind: string | undefined, toKind: string | undefined): boolean {
  return toKind === "done" && fromKind !== "done";
}

/** Why Done cannot be picked, as the column list says it (mockup v7, 11). */
export function openChecklistLabel(open: number): AppText {
  return appSentence(open === 1 ? "1 checklist item is open" : `${open} checklist items are open`);
}

/** Why a task cannot move between columns of these kinds now, if it cannot:
 *  its open items hold it out of a done one. */
export function checklistHold(progress: TaskChecklistProgress | undefined, fromKind: string | undefined, toKind: string | undefined): AppText | undefined {
  const open = openChecklistCount(progress);
  return open > 0 && movesIntoDone(fromKind, toKind) ? openChecklistLabel(open) : undefined;
}

/** Text as an item keeps it: one line. */
export function checklistText(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

/** Why an item's text, one line already (checklistText), is refused, if it is. */
export function checklistTextRefusal(text: string): AppText | undefined {
  const shown = markdownInlinePlainText(text);
  if (!shown.trim()) return "A checklist item has text.";
  if (text.length > TASK_CHECKLIST_ITEM_MAX_SOURCE_CHARS || shown.length > TASK_CHECKLIST_ITEM_MAX_CHARS) {
    return appSentence(`A checklist item shows at most ${TASK_CHECKLIST_ITEM_MAX_CHARS} characters (a link [text](url) counts by its text) ` +
      `and is at most ${TASK_CHECKLIST_ITEM_MAX_SOURCE_CHARS} with the links' addresses.`);
  }
  return undefined;
}

/** An item named by its id, else by its text (any case, any spacing). */
export function checklistItem<T extends TaskChecklistItem>(items: readonly T[], asked: string): T | undefined {
  return items.find((item) => item.id === asked) ?? checklistItemWithText(items, asked);
}

/** The item with this text (any case, any spacing), as written or as it
 *  shows (a link by its text): one on the list already, whatever the ids are. */
export function checklistItemWithText<T extends TaskChecklistItem>(items: readonly T[], text: string): T | undefined {
  const key = checklistText(text).toLocaleLowerCase();
  if (!key) return undefined;
  const shown = checklistShownText(text).toLocaleLowerCase();
  return items.find((item) => checklistText(item.text).toLocaleLowerCase() === key)
    ?? (shown ? items.find((item) => checklistShownText(item.text).toLocaleLowerCase() === shown) : undefined);
}

/** An item's text as the task shows it: a link [text](url) by its text. */
export function checklistShownText(text: string): string {
  return checklistText(markdownInlinePlainText(checklistText(text)));
}

/** A list of items as a tool gives it (`checklist` of app_tasks_create and
 *  app_chat_delegate_task), one line each, or why it is refused (the
 *  server's own words, so a refusal reads the same before and after). */
export function askedChecklist(value: unknown): string[] | string {
  if (!Array.isArray(value) || value.some((entry) => typeof entry !== "string")) return "checklist is a list of texts.";
  if (value.length > TASK_CHECKLIST_MAX) return `A task's checklist keeps at most ${TASK_CHECKLIST_MAX} items.`;
  const items = (value as string[]).map(checklistText);
  return items.map(checklistTextRefusal).find((refusal) => refusal !== undefined) ?? items;
}

/** A member's answer when the User's server took a change but not its
 *  new places for items (a server from before them ignores insert, move and
 *  order, and answers with the list as it was). */
export const CHECKLIST_ORDER_NOT_KEPT_NOTE = "The User's server is older than moving checklist items: the places asked (insert, move, order) were not kept (the rest of the change was). It keeps them once it is updated.";

/** Whether a server that took a change left out the places it asked
 *  (insert, move, order), told by the items it answers with. Undefined items
 *  (a server from before checklists) are CHECKLIST_NOT_KEPT_NOTE's. A place
 *  asked that the list has already is no sign of it. Deliberately partial: it
 *  looks at what a server that ignores places cannot have done (an item
 *  inserted, the whole order, the last move), not at every step of a long call. */
export function checklistOrderNotKept(change: TaskChecklistChange | undefined, items: readonly TaskChecklistItem[] | undefined): boolean {
  if (!change || !items || (!change.insert?.length && !change.move?.length && !change.order?.length)) return false;
  if (change.insert?.some((entry) => typeof entry?.text === "string" && !checklistItemWithText(items, entry.text))) return true;
  if (change.order?.length) {
    const named = change.order.map((asked) => typeof asked === "string" ? checklistItem(items, asked) : undefined);
    return named.every(Boolean) && named.some((item, index) => item !== items[index]);
  }
  const last = change.move?.at(-1);
  const moved = typeof last?.item === "string" ? checklistItem(items, last.item) : undefined;
  if (!last || !moved) return false;
  const index = items.indexOf(moved);
  if (typeof last.at === "number") return index !== last.at - 1;
  const anchor = typeof last.before === "string" ? checklistItem(items, last.before) : typeof last.after === "string" ? checklistItem(items, last.after) : undefined;
  if (!anchor) return false;
  return typeof last.before === "string" ? index !== items.indexOf(anchor) - 1 : index !== items.indexOf(anchor) + 1;
}

/** A member's answer when the User's server took a change but not its
 *  checklist (a server from before checklists gives a task none). */
export const CHECKLIST_NOT_KEPT_NOTE = "The User's server is older than task checklists: the checklist was not kept (the rest of the change was). It keeps them once it is updated.";
