import { browserSite } from "../../../shared/browser";
import type { PageElsewhere } from "./chatBrowser";
import type { TabRecords } from "./tabRecords";

/** What the browser tools answer, in words. */

const TEXT_MAX_CHARS = 50_000;

export function cutText(text: string, max = TEXT_MAX_CHARS): string {
  return text.length > max ? `${text.slice(0, max)}\n(cut: ${text.length - max} more characters)` : text;
}

/** Lines of a log, the last ones when they are too many: what went wrong is there. */
export function lastLines(lines: string[], count: number): string {
  const shown = lines.slice(-count);
  const text = shown.join("\n");
  const cut = text.length > TEXT_MAX_CHARS ? `(cut: ${text.length - TEXT_MAX_CHARS} earlier characters)\n${text.slice(-TEXT_MAX_CHARS)}` : text;
  return lines.length > shown.length ? `(${lines.length - shown.length} earlier not shown)\n${cut}` : cut;
}

/** What of a page's log is not there any more: an empty answer does not mean it said nothing. */
export function goneText(records: TabRecords, kind: "console" | "network"): string {
  const count = records.gone(kind);
  const kept = kind === "console" ? records.console() : records.requests();
  return count > 0 ? `(only its last ${kept.length} are kept: ${count} earlier ones are gone)\n` : "";
}

/** A script's value as the console shows one. */
export function scriptValueText(value: unknown): string {
  return typeof value === "string" ? value : JSON.stringify(value, null, 2) ?? "undefined";
}

/** A page the member was not let at is named only by its site. */
export function siteName(url: string, device = "this computer"): string {
  return browserSite(url) ?? device;
}

type LineOfTab = Pick<PageElsewhere, "id" | "url" | "title" | "front"> & { known: boolean };

function pageOf({ url, title, known }: LineOfTab, device?: string): string {
  return !url ? "empty" : known ? `${url}${title ? ` ${JSON.stringify(title)}` : ""}` : `a page of ${siteName(url, device)}`;
}

export function tabLine(tab: LineOfTab & { opener: string }): string {
  return `- ${tab.id}: ${pageOf(tab)} (opened by ${tab.opener}${tab.front ? ", in front" : ""})`;
}

function deviceName({ device, connected }: Pick<PageElsewhere, "device" | "connected">): string {
  return `${device}${connected ? "" : ", which is not connected now"}`;
}

export function elsewhereText(pages: ReadonlyArray<PageElsewhere & { known: boolean }>): string {
  const lines = pages.map((page) => `- ${page.id}: ${pageOf(page, page.device)} (on ${deviceName(page)}; opened by a member there${page.front ? ", in front" : ""})`);
  return ["User also sees these tabs in this chat's browser. They are open on another device, so you cannot use them from here:", ...lines].join("\n");
}

export function tabElsewhere(page: PageElsewhere): string {
  return `Tab ${page.id} is open on ${deviceName(page)}. User sees it in this chat's browser, but you cannot use it from here.`;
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
