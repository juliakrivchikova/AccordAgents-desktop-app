import { randomBytes } from "node:crypto";
import {
  TASK_CHECKLIST_MAX, checklistItem, checklistItemWithText, checklistShownText, checklistText, checklistTextRefusal, movesIntoDone, openChecklistLabel, parsedChecklist,
  type TaskChecklistItem
} from "../shared/taskChecklist";
import type { TaskBoard, TaskError } from "../shared/tasks";
import { askedPlaces, inserted, moved, ordered } from "./taskChecklistOrder";
import type { TaskRow } from "./taskRows";

/**
 * A task's checklist on the server (shared/taskChecklist.ts, the User,
 * 2026-12-03): a create's or a change's items applied to the task's, and no
 * move to a done column while one is open, whoever asks (an agent, the User
 * from the task or the board, a program from before checklists). The app's
 * own moves never go to a done column.
 */

/** Items named in a refusal, at most. */
const NAMED_MAX = 10;

/** Who asks: a member is told which tool field ticks items. */
interface Asker {
  kind: "owner" | "member";
}

/** The row with the change's checklist applied (`checklist` of a create or
 *  an update, taskChecklist's TaskChecklistChange), the history lines it
 *  makes through `note` (none on a new task), and the change refused when it
 *  would put the task in a done column with items open. Undefined when the
 *  change stands. */
export function checklistApplied(row: TaskRow, current: TaskRow, change: { checklist?: unknown }, board: TaskBoard, asker: Asker,
  note: (text: string) => void): TaskError | undefined {
  const bad = (message: string): TaskError => ({ code: "invalid_request", message });
  let items = parsedChecklist(current.checklistJson);
  if (change.checklist !== undefined) {
    const changed = changedChecklist(items, change.checklist, current.version ? note : () => undefined);
    if (typeof changed === "string") return bad(changed);
    items = changed;
    const stored = items.length ? JSON.stringify(items) : null;
    if (stored !== (current.checklistJson ?? null)) row.checklistJson = stored;
  }
  const to = board.columns.find((column) => column.id === row.columnId);
  const from = board.columns.find((column) => column.id === current.columnId);
  const open = items.filter((item) => !item.done);
  if (!to || !movesIntoDone(current.version ? from?.kind : undefined, to.kind) || !open.length) return undefined;
  const named = open.slice(0, NAMED_MAX).map((item) => `“${checklistShownText(item.text)}”`).join(", ");
  const more = open.length > NAMED_MAX ? ` and ${open.length - NAMED_MAX} more` : "";
  const how = asker.kind === "member" ? "Do them and tick them (checklist.check of app_tasks_update)" : "Tick them once they are done";
  return bad(`${openChecklistLabel(open.length)}: ${named}${more}. ${how}, then move the task to ${to.name}.`);
}

/** The items after a change, or why it is refused. Each kind of change
 *  makes one history line. */
function changedChecklist(before: readonly TaskChecklistItem[], raw: unknown, note: (text: string) => void): TaskChecklistItem[] | string {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return "checklist is { add, insert, rename, check, uncheck, remove, move, order }.";
  const change = raw as Record<string, unknown>;
  const lists: Record<"add" | "check" | "uncheck" | "remove", string[]> = { add: [], check: [], uncheck: [], remove: [] };
  for (const key of ["add", "check", "uncheck", "remove"] as const) {
    const value = change[key];
    if (value === undefined) continue;
    if (!Array.isArray(value) || value.some((entry) => typeof entry !== "string")) return `checklist.${key} is a list of texts.`;
    if (value.length > TASK_CHECKLIST_MAX) return `checklist.${key} names at most ${TASK_CHECKLIST_MAX} items.`;
    lists[key] = value as string[];
  }
  const renames = change.rename ?? [];
  if (!Array.isArray(renames) || renames.length > TASK_CHECKLIST_MAX ||
    renames.some((entry) => typeof (entry as { item?: unknown })?.item !== "string" || typeof (entry as { text?: unknown })?.text !== "string")) {
    return `checklist.rename is a list of { item, text }, at most ${TASK_CHECKLIST_MAX}.`;
  }
  const inserts = askedPlaces<{ text: string }>("insert", change.insert, "text");
  if (typeof inserts === "string") return inserts;
  const moves = askedPlaces<{ item: string }>("move", change.move, "item");
  if (typeof moves === "string") return moves;
  const items = before.map((item) => ({ ...item }));
  const missing = (asked: string) => `The checklist has no item “${checklistText(asked).slice(0, 80)}”. Its items: ${items.map((item) => `“${checklistShownText(item.text)}” (${item.id})`).join(", ") || "none"}.`;
  const text = (value: string): string | { error: string } => {
    const flat = checklistText(value);
    const refusal = checklistTextRefusal(flat);
    return refusal ? { error: refusal } : flat;
  };
  const added: string[] = [];
  for (const asked of lists.add) {
    const flat = text(asked);
    if (typeof flat !== "string") return flat.error;
    // Already there (a retry, the same item named twice): not added again.
    if (checklistItemWithText(items, flat)) continue;
    items.push({ id: newItemId(items), text: flat, done: false });
    added.push(flat);
  }
  if (added.length) note(`Checklist: added ${quoted(added)}`);
  const renamed: string[] = [];
  const relinked: string[] = [];
  for (const { item: asked, text: wanted } of renames as Array<{ item: string; text: string }>) {
    const item = checklistItem(items, asked);
    if (!item) return missing(asked);
    const flat = text(wanted);
    if (typeof flat !== "string") return flat.error;
    if (flat === item.text) continue;
    const same = checklistItemWithText(items, flat);
    if (same && same !== item) return `The checklist has “${checklistShownText(same.text)}” already.`;
    // Only a link's address changed: the names as they show would read the same.
    if (checklistShownText(item.text) === checklistShownText(flat)) relinked.push(flat);
    else renamed.push(`${quoted([item.text])} to ${quoted([flat])}`);
    item.text = flat;
  }
  if (renamed.length) note(`Checklist: renamed ${renamed.join(", ")}`);
  if (relinked.length) note(`Checklist: new link in ${quoted(relinked)}`);
  for (const [key, done] of [["check", true], ["uncheck", false]] as const) {
    const ticked: string[] = [];
    for (const asked of lists[key]) {
      const item = checklistItem(items, asked);
      if (!item) return missing(asked);
      if (item.done === done) continue;
      item.done = done;
      ticked.push(item.text);
    }
    if (ticked.length) note(`Checklist: ${quoted(ticked)} ${done ? "done" : "open again"}`);
  }
  const removed: string[] = [];
  for (const asked of lists.remove) {
    const item = checklistItem(items, asked);
    // Taken off already (a retry, two hands at once): nothing left to take.
    if (!item) continue;
    items.splice(items.indexOf(item), 1);
    removed.push(item.text);
  }
  if (removed.length) note(`Checklist: removed ${quoted(removed)}`);
  // Places last: they count the list as the steps above left it.
  const refusal = inserted(items, inserts, (kept) => newItemId(kept), missing, note) ?? moved(items, moves, missing, note) ?? ordered(items, change.order, missing, note);
  if (refusal) return refusal;
  if (items.length > TASK_CHECKLIST_MAX) return `A task's checklist keeps at most ${TASK_CHECKLIST_MAX} items.`;
  return items;
}

function newItemId(items: readonly TaskChecklistItem[]): string {
  let id: string;
  do id = randomBytes(4).toString("hex"); while (items.some((item) => item.id === id));
  return id;
}

/** Items as the task's history names them: as they show (a link by its
 *  text), each cut at 80 characters. */
function quoted(texts: readonly string[]): string {
  return texts.map(checklistShownText).map((text) => `“${text.length > 80 ? `${text.slice(0, 79)}…` : text}”`).join(", ");
}
