import type { WebContentsConsoleMessageEventParams } from "electron";
import { cutText } from "./toolTexts";

/** What a page wrote to its console and asked the network for since it was
 *  opened, for a member to read back. */

/** What is kept of each, the last ones: a page may write for days. */
const RECORDS_MAX = 1_000;
/** And of one console message: a page may write out all it holds. */
const MESSAGE_MAX_CHARS = 10_000;

export interface ConsoleRecord {
  level: string;
  text: string;
  source: string;
}

export interface RequestRecord {
  id: string;
  /** The page it was made for, as Chromium numbers them. */
  page: string;
  method: string;
  url: string;
  type: string;
  status?: number;
  failure?: string;
  finished: boolean;
}

export class TabRecords {
  private consoleRecords: ConsoleRecord[] = [];
  private requestRecords = new Map<string, RequestRecord>();
  /** How many of the page's older ones are gone. */
  private lost = { console: 0, network: 0 };

  noteConsole({ level, message, lineNumber, sourceId }: Pick<WebContentsConsoleMessageEventParams, "level" | "message" | "lineNumber" | "sourceId">): void {
    // Copied: a part cut out of a long text would keep all of it in memory.
    const text = Buffer.from(cutText(message, MESSAGE_MAX_CHARS)).toString();
    this.consoleRecords.push({ level, text, source: sourceId ? `${sourceId}:${lineNumber}` : "" });
    if (this.consoleRecords.length <= RECORDS_MAX) return;
    this.consoleRecords.shift();
    this.lost.console += 1;
  }

  /** Another page came: what the one before it wrote is gone, its last words too. */
  clearConsole(): void {
    this.consoleRecords = [];
    this.lost.console = 0;
  }

  /** A CDP event of the page: what it asked the network for, or that another page came. */
  noteNetwork(method: string, params: Record<string, any>): void {
    if (method === "Page.frameNavigated" && !params.frame.parentId) {
      // Its own address was asked for before it came.
      this.requestRecords = new Map([...this.requestRecords].filter(([, { page }]) => page === params.frame.loaderId));
      this.lost.network = 0;
      return;
    }
    if (method === "Network.requestWillBeSent") {
      const url = String(params.request?.url ?? "");
      if (url.startsWith("data:")) return;
      this.requestRecords.set(params.requestId, {
        id: params.requestId, page: String(params.loaderId ?? ""), method: params.request.method, url, type: params.type ?? "Other", finished: false
      });
      const oldest = this.requestRecords.keys().next().value;
      if (this.requestRecords.size > RECORDS_MAX && oldest !== undefined) {
        this.requestRecords.delete(oldest);
        this.lost.network += 1;
      }
      return;
    }
    const known = this.requestRecords.get(params.requestId);
    if (!known) return;
    if (method === "Network.responseReceived") known.status = params.response?.status;
    if (method === "Network.loadingFinished") known.finished = true;
    if (method === "Network.loadingFailed") {
      known.finished = true;
      known.failure = params.blockedReason ?? params.errorText ?? "failed";
    }
  }

  gone(kind: "console" | "network"): number {
    return this.lost[kind];
  }

  console(): readonly ConsoleRecord[] {
    return this.consoleRecords;
  }

  request(id: string): RequestRecord | undefined {
    return this.requestRecords.get(id);
  }

  requests(): RequestRecord[] {
    return [...this.requestRecords.values()];
  }
}
