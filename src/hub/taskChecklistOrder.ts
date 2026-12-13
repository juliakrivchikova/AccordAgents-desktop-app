import { TASK_CHECKLIST_MAX, checklistItem, checklistItemWithText, checklistShownText, checklistText, checklistTextRefusal, type TaskChecklistItem, type TaskChecklistPosition } from "../shared/taskChecklist";

/**
 * Places of a task's checklist items on the server (shared/taskChecklist.ts):
 * insert (a new item at a place), move (an item to a place) and order (the
 * whole order). The server owns the order: the User's drag and agents' tools
 * both send these, and each one is applied to the list as it stands when it
 * arrives, so an item added meanwhile is not lost.
 */

/** Items named in a history line, at most. */
const NAMED_MAX = 3;

type Place = TaskChecklistPosition;

/** What a list of places read from a request holds, or why it is refused. */
export function askedPlaces<T>(key: "insert" | "move", value: unknown, named: "text" | "item"): T[] | string {
  if (value === undefined) return [];
  const shape = `checklist.${key} is a list of { ${named}, at | before | after }, at most ${TASK_CHECKLIST_MAX}.`;
  if (!Array.isArray(value) || value.length > TASK_CHECKLIST_MAX) return shape;
  for (const entry of value as Array<Record<string, unknown>>) {
    if (!entry || typeof entry !== "object" || typeof entry[named] !== "string") return shape;
    if (entry.at !== undefined && !(typeof entry.at === "number" && Number.isInteger(entry.at))) return `checklist.${key}: at is a whole number, counted from 1.`;
    if (entry.before !== undefined && typeof entry.before !== "string") return shape;
    if (entry.after !== undefined && typeof entry.after !== "string") return shape;
    const given = ["at", "before", "after"].filter((field) => entry[field] !== undefined);
    if (given.length > 1) return `checklist.${key}: name one place (${given.join(", ")} were all given): at, before or after.`;
  }
  return value as T[];
}

/** Where in `rest` (the list without the item that goes) the item goes, or
 *  why it is refused. No place given: the end. */
function placeIndex(rest: readonly TaskChecklistItem[], place: Place, who: string, missing: (asked: string) => string): number | string {
  if (place.at !== undefined) {
    if (place.at < 1 || place.at > rest.length + 1) return `“${who}”: place ${place.at} is not on the list; places go from 1 to ${rest.length + 1}.`;
    return place.at - 1;
  }
  const next = place.before ?? place.after;
  if (next === undefined) return rest.length;
  const anchor = checklistItem(rest, next);
  if (!anchor) return missing(next);
  return rest.indexOf(anchor) + (place.before !== undefined ? 0 : 1);
}

/** Where an item stands, as a history line says it. */
function standing(items: readonly TaskChecklistItem[], item: TaskChecklistItem): string {
  const index = items.indexOf(item);
  if (index === 0) return "to the top";
  if (index === items.length - 1) return "to the end";
  return `after “${short(items[index - 1].text)}”`;
}

function short(text: string): string {
  const shown = checklistShownText(text);
  return shown.length > 80 ? `${shown.slice(0, 79)}…` : shown;
}

/** `items` with the new ones put at their places (one already there is not
 *  added again); a refusal otherwise. `note` gets each history line. */
export function inserted(items: TaskChecklistItem[], entries: ReadonlyArray<{ text: string } & Place>, makeId: (items: readonly TaskChecklistItem[]) => string,
  missing: (asked: string) => string, note: (text: string) => void): string | undefined {
  for (const { text: asked, ...place } of entries) {
    const text = checklistText(asked);
    const refusal = checklistTextRefusal(text);
    if (refusal) return refusal;
    if (checklistItemWithText(items, text)) continue;
    const index = placeIndex(items, place, text, missing);
    if (typeof index === "string") return index;
    const item: TaskChecklistItem = { id: makeId(items), text, done: false };
    items.splice(index, 0, item);
    note(`Checklist: added “${short(text)}” ${standing(items, item)}`);
  }
  return undefined;
}

/** `items` with the asked ones moved, in the order asked; a refusal otherwise. */
export function moved(items: TaskChecklistItem[], entries: ReadonlyArray<{ item: string } & Place>, missing: (asked: string) => string,
  note: (text: string) => void): string | undefined {
  for (const { item: asked, ...place } of entries) {
    const item = checklistItem(items, asked);
    if (!item) return missing(asked);
    const rest = items.filter((other) => other !== item);
    const anchor = place.before ?? place.after;
    if (anchor !== undefined && checklistItem(items, anchor) === item) return `“${short(item.text)}” cannot go ${place.before !== undefined ? "before" : "after"} itself.`;
    const index = placeIndex(rest, place, item.text, missing);
    if (typeof index === "string") return index;
    if (items.indexOf(item) === index) continue;
    items.splice(items.indexOf(item), 1);
    items.splice(index, 0, item);
    note(`Checklist: moved “${short(item.text)}” ${standing(items, item)}`);
  }
  return undefined;
}

/** `items` put in the order asked (every item once); a refusal otherwise. */
export function ordered(items: TaskChecklistItem[], asked: unknown, missing: (asked: string) => string, note: (text: string) => void): string | undefined {
  if (asked === undefined) return undefined;
  if (!Array.isArray(asked) || asked.some((entry) => typeof entry !== "string") || asked.length > TASK_CHECKLIST_MAX) {
    return `checklist.order is a list of the items' ids or texts, at most ${TASK_CHECKLIST_MAX}.`;
  }
  const order: TaskChecklistItem[] = [];
  for (const name of asked as string[]) {
    const item = checklistItem(items, name);
    if (!item) return missing(name);
    if (order.includes(item)) return `checklist.order names “${short(item.text)}” twice.`;
    order.push(item);
  }
  const left = items.filter((item) => !order.includes(item));
  if (left.length) {
    return `checklist.order names every item once; it leaves out ${left.map((item) => `“${short(item.text)}” (${item.id})`).join(", ")}.`;
  }
  const changed = order.filter((item, index) => items[index] !== item);
  if (!changed.length) return undefined;
  items.splice(0, items.length, ...order);
  const shown = changed.slice(0, NAMED_MAX).map((item) => `“${short(item.text)}”`).join(", ");
  note(`Checklist: new order, moved ${shown}${changed.length > NAMED_MAX ? ` and ${changed.length - NAMED_MAX} more` : ""}`);
  return undefined;
}
