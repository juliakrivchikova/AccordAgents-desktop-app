import type { BrowserColorScheme, BrowserTabState, BrowserViewport } from "../../../shared/browser";
import type { TabRecords } from "./tabRecords";

/** `none`: the address has no page (a download, an empty answer), so the one
 *  before it stays. `replaced`: another was asked for before this one came. */
export type OpenOutcome = "shown" | "none" | "replaced";

export interface PageBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** What a picture of a page is to be. */
export interface PictureRequest {
  /** A part of the whole page, in its own pixels; without it, what is in view. */
  clip?: PageBox;
  /** Whether that part may lie outside what is in view. */
  beyondViewport?: boolean;
  /** How large it comes out; without either, as the screen draws it. */
  width?: number;
  maxSide?: number;
  /** Of the JPEG, up to 100. */
  quality: number;
}

/** A tab as members' tools use it: one of the panel's own pages on this
 *  computer (browserTab.ts), or one of a machine's Chrome
 *  (machineBrowser/chromeTab.ts). */
export interface PageTab {
  readonly id: string;
  readonly records: TabRecords;
  /** Those, with everything the page has said until now. */
  readRecords(): Promise<TabRecords>;
  state(): BrowserTabState;
  /** The address of the page that is there now, which is whose page is read
   *  and used; `state().url` may already be the one asked for after it. */
  pageUrl(): string;
  /** Whether a link to this address leads to what the tab shows already. */
  isAt(url: string): boolean;
  /** Which page it shows: another number is another page, at the same address too. */
  pageNumber(): number;
  /** The local files the page shows in frames. */
  fileFrames(): string[];
  /** Starts its page if it is not yet: one that crashed says so. */
  start(): void;
  /** Whether its page runs (one of a chat not opened yet does not). */
  started(): boolean;
  /** Whether the page is still loading. */
  loading(): boolean;
  /** Whether a page is on its way that has not answered yet. */
  waits(): boolean;
  /** Opens an address and waits until its page loaded or failed. */
  open(url: string, signal?: AbortSignal): Promise<OpenOutcome>;
  /** Settles once the page on its way came, failed, or turned out to be none. */
  arrival(): Promise<unknown>;
  goBack(): void;
  goForward(): void;
  stop(): void;
  reload(): void;
  /** Starts the page again, in the storage the User keeps now, when it is next used. */
  restart(): void;
  setViewport(viewport: BrowserViewport | undefined): void;
  setColorScheme(colorScheme: BrowserColorScheme | undefined): void;
  /** Whether the User sees the page now. */
  onScreen(): boolean;
  /** Whether the page takes input: one never drawn does not, until pictured. */
  takesInput(): boolean;
  /** What a coordinate of the page is on the drawn, maybe smaller, view. */
  inputScale(): number;
  /** The page as it is drawn now (a base64 JPEG); undefined when nothing is. */
  capture(picture: PictureRequest): Promise<string | undefined>;
  send<T = any>(method: string, params?: Record<string, unknown>): Promise<T>;
  onCdp(listener: (method: string, params: any) => void): () => void;
  close(): void;
}

/** The size a picture comes out at, of what the screen draws at `size`. */
export function pictureSize(size: { width: number; height: number }, { width, maxSide }: PictureRequest): { width: number; height: number } {
  const shrink = width !== undefined ? width / size.width : maxSide === undefined ? 1 : Math.min(1, maxSide / Math.max(size.width, size.height));
  return { width: Math.max(1, Math.round(size.width * shrink)), height: Math.max(1, Math.round(size.height * shrink)) };
}
