import { browserPermissionPage } from "./toolPermissionScope";
import type { ChatToolPermissionRequest } from "./types";

/**
 * What a Claude Code permission asks to do, whole, as the phone's card shows
 * it before it is allowed: the desktop's card prints the same input as JSON.
 * The command comes first and as it runs; every other field follows by its
 * name, none left out, so nothing is allowed unseen. Empty for any other
 * request (a member's removal, a CLI's own approval), whose card says it in
 * its own words.
 */
export function toolPermissionInputText(request: unknown): string {
  const asked = request as Partial<ChatToolPermissionRequest> | undefined;
  if (asked?.kind !== "toolPermission" || typeof asked.toolName !== "string") return "";
  const page = browserPermissionPage(asked.toolName, asked.toolInput);
  if (page) return page;
  const input = asked.toolInput;
  if (!input || typeof input !== "object" || Array.isArray(input)) return input === undefined || input === null ? "" : valueText(input);
  const { command, ...rest } = input as Record<string, unknown>;
  return [
    ...(command === undefined ? [] : [valueText(command)]),
    ...Object.entries(rest).map(([name, value]) => `${name}: ${valueText(value)}`)
  ].join("\n");
}

function valueText(value: unknown): string {
  return typeof value === "string" ? value : JSON.stringify(value, null, 2) ?? "";
}
