import type { WebContents } from "electron";

/** What a page wrote to its console and asked the network for since it was
 *  opened, for a member to read back. */

const RECORDS_MAX = 1_000;

export interface ConsoleRecord {
  level: string;
  text: string;
  source: string;
}

export interface RequestRecord {
  id: string;
  method: string;
  url: string;
  type: string;
  status?: number;
  failure?: string;
  finished: boolean;
}

function pushBounded<T>(list: T[], item: T): void {
  list.push(item);
  if (list.length > RECORDS_MAX) list.shift();
}

export class TabRecords {
  private consoleRecords: ConsoleRecord[] = [];
  private requestRecords = new Map<string, RequestRecord>();

  watchConsole(contents: WebContents): void {
    contents.on("console-message", ({ level, message, lineNumber, sourceId }) => {
      pushBounded(this.consoleRecords, { level, text: message, source: sourceId ? `${sourceId}:${lineNumber}` : "" });
    });
  }

  /** A CDP event of the page's Network domain. */
  noteNetwork(method: string, params: Record<string, any>): void {
    if (method === "Network.requestWillBeSent") {
      const url = String(params.request?.url ?? "");
      if (url.startsWith("data:")) return;
      this.requestRecords.set(params.requestId, {
        id: params.requestId, method: params.request.method, url, type: params.type ?? "Other", finished: false
      });
      const oldest = this.requestRecords.keys().next().value;
      if (this.requestRecords.size > RECORDS_MAX && oldest !== undefined) this.requestRecords.delete(oldest);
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

  /** A new page: what the one before it said is not this page's. */
  clear(): void {
    this.consoleRecords = [];
    this.requestRecords = new Map();
  }

  console(): readonly ConsoleRecord[] {
    return this.consoleRecords;
  }

  requests(): RequestRecord[] {
    return [...this.requestRecords.values()];
  }
}
