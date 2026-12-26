import { cutText } from "./toolTexts";

/** What a page wrote to its console and asked the network for since it was
 *  opened, for a member to read back. */

/** What is kept of each, the last ones: a page may write for days. */
const RECORDS_MAX = 1_000;
/** And of one console message: a page may write out all it holds. */
const MESSAGE_MAX_CHARS = 10_000;

/** A message as Chromium gives it. */
export interface ConsoleMessage {
  level: string;
  message: string;
  lineNumber: number;
  sourceId: string;
}

export interface ConsoleRecord {
  level: string;
  text: string;
  source: string;
  at: number;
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
  /** The tab's own frame, not one within its page. */
  private frame?: string;
  /** The page that is there, as Chromium numbers them. */
  private page?: string;
  /** The request for a page that is on its way: it may never come, and is not one of the page that is there. */
  private coming?: RequestRecord;
  /** How many of the page's older ones are gone. */
  private lost = { console: 0, network: 0 };

  /** `at`: when it was written, of one told only later. */
  noteConsole({ level, message, lineNumber, sourceId }: ConsoleMessage, at = Date.now()): void {
    // Copied: a part cut out of a long text would keep all of it in memory.
    const text = Buffer.from(cutText(message, MESSAGE_MAX_CHARS)).toString();
    const later = this.consoleRecords.findIndex((record) => record.at > at);
    this.consoleRecords.splice(later < 0 ? this.consoleRecords.length : later, 0, { level, text, source: sourceId ? `${sourceId}:${lineNumber}` : "", at });
    if (this.consoleRecords.length <= RECORDS_MAX) return;
    this.consoleRecords.shift();
    this.lost.console += 1;
  }

  /** The tab's own frame, as Chromium names it: a request for its page is told from one for a frame within it. */
  ownFrame(id: string): void {
    this.frame = id;
  }

  /** Another page came: what the one before it wrote is gone, its last words too. */
  came(): void {
    this.consoleRecords = [];
    this.lost.console = 0;
    // Of a tab's first page Chromium may tell nothing more: it comes before the tab listens.
    if (this.page === undefined && this.coming) this.keepRequestsOf(this.coming.page);
  }

  private keepRequestsOf(page: string): void {
    const known = [...(this.coming ? [this.coming] : []), ...this.requestRecords.values()];
    this.requestRecords = new Map(known.filter((record) => record.page === page).map((record) => [record.id, record]));
    this.coming = undefined;
    this.page = page;
    this.lost.network = 0;
  }

  /** A CDP event of the page: what it asked the network for, or that another page came. */
  noteNetwork(method: string, params: Record<string, any>): void {
    if (method === "Page.frameNavigated" && !params.frame.parentId) {
      this.frame = params.frame.id;
      this.keepRequestsOf(params.frame.loaderId);
      return;
    }
    if (method === "Network.requestWillBeSent") {
      const url = String(params.request?.url ?? "");
      if (url.startsWith("data:")) return;
      const record: RequestRecord = {
        id: params.requestId, page: String(params.loaderId ?? ""), method: params.request.method, url, type: params.type ?? "Other", finished: false
      };
      if (params.type === "Document") {
        // Its first page is asked for before the tab's frame is named.
        this.frame ??= params.frameId;
        if (params.frameId === this.frame) {
          this.coming = record;
          return;
        }
      }
      this.requestRecords.set(params.requestId, record);
      const oldest = this.requestRecords.keys().next().value;
      if (this.requestRecords.size > RECORDS_MAX && oldest !== undefined) {
        this.requestRecords.delete(oldest);
        this.lost.network += 1;
      }
      return;
    }
    const known = this.coming?.id === params.requestId ? this.coming : this.requestRecords.get(params.requestId);
    if (!known) return;
    if (method === "Network.responseReceived") known.status = params.response?.status;
    if (method === "Network.loadingFinished") known.finished = true;
    if (method === "Network.loadingFailed") {
      known.finished = true;
      known.failure = params.blockedReason ?? params.errorText ?? "failed";
      // Its page does not come any more: the next one is another's.
      if (known === this.coming) this.coming = undefined;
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
