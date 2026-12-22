import { browserSite } from "../../../shared/browser";
import type { TabRecords } from "./tabRecords";

/** What the browser tools answer, in words. */

const TEXT_MAX_CHARS = 50_000;

export function cutText(text: string, max = TEXT_MAX_CHARS): string {
  return text.length > max ? `${text.slice(0, max)}\n(cut: ${text.length - max} more characters)` : text;
}

/** A script's value as the console shows one. */
export function scriptValueText(value: unknown): string {
  return typeof value === "string" ? value : JSON.stringify(value, null, 2) ?? "undefined";
}

export function tabLine(tab: { id: string; url: string; title: string; known: boolean; front: boolean; opener: string }): string {
  const page = !tab.url ? "empty" : tab.known ? `${tab.url}${tab.title ? ` ${JSON.stringify(tab.title)}` : ""}` : `a page of ${browserSite(tab.url) ?? "this computer"}`;
  return `- ${tab.id}: ${page} (opened by ${tab.opener}${tab.front ? ", in front" : ""})`;
}

interface LogFilter {
  onlyErrors: boolean;
  search?: string;
}

function matching(lines: string[], { search }: LogFilter): string[] {
  const wanted = search?.toLowerCase();
  return wanted ? lines.filter((line) => line.toLowerCase().includes(wanted)) : lines;
}

export function consoleLines(records: TabRecords, filter: LogFilter): string[] {
  return matching(records.console()
    .filter(({ level }) => !filter.onlyErrors || level === "error")
    .map(({ level, text, source }) => `[${level}] ${text}${source ? ` (${source})` : ""}`), filter);
}

export function requestLines(records: TabRecords, filter: LogFilter): string[] {
  return matching(records.requests()
    .filter(({ status, failure }) => !filter.onlyErrors || failure !== undefined || (status ?? 0) >= 400)
    .map(({ id, method, url, type, status, failure, finished }) =>
      `${id} ${method} ${url} ${type} ${failure ? `failed: ${failure}` : status ?? (finished ? "done" : "waiting")}`), filter);
}
