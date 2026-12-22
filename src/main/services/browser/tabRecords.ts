import type { WebContents } from "electron";
import { cutText } from "./toolTexts";

/** What a page wrote to its console and asked the network for since it was
 *  opened, for a member to read back. */

/** What is kept of each, the last ones: a page may write for days. */
const RECORDS_MAX = 1_000;
/** And of one console message: a page may write out all it holds. */
const MESSAGE_MAX_CHARS = 10_000;

interface PageRecord {
  /** Which load it came with: the page's own, or one on its way. */
  load: number;
}

export interface ConsoleRecord extends PageRecord {
  level: string;
  text: string;
  source: string;
}

export interface RequestRecord extends PageRecord {
  id: string;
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
  private load = 0;
  /** How many of the page's older ones are gone. */
  private lost = { console: 0, network: 0 };

  watchConsole(contents: WebContents): void {
    contents.on("console-message", ({ level, message, lineNumber, sourceId }) => {
      this.consoleRecords.push({ load: this.load, level, text: cutText(message, MESSAGE_MAX_CHARS), source: sourceId ? `${sourceId}:${lineNumber}` : "" });
      if (this.consoleRecords.length <= RECORDS_MAX) return;
      this.consoleRecords.shift();
      this.lost.console += 1;
    });
  }

  /** A CDP event of the page's Network domain. */
  noteNetwork(method: string, params: Record<string, any>): void {
    if (method === "Network.requestWillBeSent") {
      const url = String(params.request?.url ?? "");
      if (url.startsWith("data:")) return;
      this.requestRecords.set(params.requestId, {
        load: this.load, id: params.requestId, method: params.request.method, url, type: params.type ?? "Other", finished: false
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

  /** A page is on its way: until it comes, the one that is there keeps its records. */
  begin(): void {
    this.load += 1;
  }

  /** It came: what the page before it said is not its own. */
  arrived(): void {
    this.consoleRecords = this.consoleRecords.filter(({ load }) => load === this.load);
    this.requestRecords = new Map([...this.requestRecords].filter(([, { load }]) => load === this.load));
    this.lost = { console: 0, network: 0 };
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
