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

/** A change of a task's checklist, applied to the items as they stand when
 *  it arrives (no baseVersion needed): items named by id or by their text. */
export interface TaskChecklistChange {
  /** New items, open, at the end (one already on the list is not added twice). */
  add?: string[];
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
export function openChecklistLabel(open: number): string {
  return open === 1 ? "1 checklist item is open" : `${open} checklist items are open`;
}

/** Text as an item keeps it: one line. */
export function checklistText(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

/** Why an item's text, one line already (checklistText), is refused, if it is. */
export function checklistTextRefusal(text: string): string | undefined {
  const shown = markdownInlinePlainText(text);
  if (!shown.trim()) return "A checklist item has text.";
  if (text.length > TASK_CHECKLIST_ITEM_MAX_SOURCE_CHARS || shown.length > TASK_CHECKLIST_ITEM_MAX_CHARS) {
    return `A checklist item shows at most ${TASK_CHECKLIST_ITEM_MAX_CHARS} characters (a link [text](url) counts by its text) ` +
      `and is at most ${TASK_CHECKLIST_ITEM_MAX_SOURCE_CHARS} with the links' addresses.`;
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
 *  checklist (a server from before checklists gives a task none). */
export const CHECKLIST_NOT_KEPT_NOTE = "The User's server is older than task checklists: the checklist was not kept (the rest of the change was). It keeps them once it is updated.";
