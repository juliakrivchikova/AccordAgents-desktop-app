import { browserPermissionPage } from "./toolPermissionScope";
import type { ChatToolPermissionRequest } from "./types";

/** How much of one text of a tool's input a permission request keeps: no
 *  card, the desktop's or the phone's, has more of it to show. */
const KEPT_TEXT_CHARS = 2_000;
const CUT_MARK = "...";

/** One text of a tool's input as a permission request keeps it. */
export function keptToolInputText(text: string): string {
  return text.length > KEPT_TEXT_CHARS ? text.slice(0, KEPT_TEXT_CHARS) + CUT_MARK : text;
}

/** One thing a tool's request says. */
export interface ToolPermissionField {
  /** Absent for what it asks to do: the command, the page. */
  name?: string;
  text: string;
  /** The request keeps only this part of the text. */
  cut?: true;
}

export const TOOL_INPUT_CUT_NOTICE = "Cut here. The rest is not shown, but it is part of the request.";
const CUT_LINE = `\n[${TOOL_INPUT_CUT_NOTICE}]`;

/**
 * What a Claude Code permission asks to do, as the phone's card shows it
 * before it is allowed: the desktop's card prints the same input as JSON. The
 * command comes first and as it runs; every other field follows by its name,
 * and a text the request keeps only a part of says so. Empty for any other
 * request (a member's removal, a CLI's own approval), whose card says it in
 * its own words.
 */
export function toolPermissionFields(request: unknown): ToolPermissionField[] {
  const asked = request as Partial<ChatToolPermissionRequest> | undefined;
  if (asked?.kind !== "toolPermission" || typeof asked.toolName !== "string") return [];
  const page = browserPermissionPage(asked.toolName, asked.toolInput);
  if (page) return [{ text: page }];
  const input = asked.toolInput;
  if (!input || typeof input !== "object" || Array.isArray(input)) return input === undefined || input === null ? [] : [fieldOf(input)];
  const { command, ...rest } = input as Record<string, unknown>;
  return [
    ...(command === undefined ? [] : [fieldOf(command)]),
    ...Object.entries(rest).map(([name, value]) => ({ name, ...fieldOf(value) }))
  ];
}

/** The same in one text, for the phone app before this one. */
export function toolPermissionInputText(request: unknown): string {
  return toolPermissionFields(request)
    .map(({ name, text, cut }) => `${name === undefined ? "" : `${name}: `}${text}${cut ? CUT_LINE : ""}`)
    .join("\n");
}

function fieldOf(value: unknown): ToolPermissionField {
  if (typeof value === "string") return { text: value, ...(isCut(value) ? { cut: true as const } : {}) };
  return { text: JSON.stringify(value, (_name, item) => typeof item === "string" && isCut(item) ? item + CUT_LINE : item, 2) ?? "" };
}

function isCut(text: string): boolean {
  return text.length === KEPT_TEXT_CHARS + CUT_MARK.length && text.endsWith(CUT_MARK);
}
