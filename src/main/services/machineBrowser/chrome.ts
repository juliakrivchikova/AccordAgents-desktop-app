import { spawn, type ChildProcess } from "node:child_process";
import { MACHINE_BROWSER_EXIT, type MachineBrowserProfile } from "../machineBrowserScripts";
import { MACHINE_ROOT_HELPER_PATH, machineRootArguments, type MachineRootAction } from "../machineRootHelper";

/** A page that does not answer a command in this time never will. */
const COMMAND_TIMEOUT_MS = 30_000;
const START_TIMEOUT_MS = 60_000;
/** What the helper said last, to tell why no browser came. */
const SAID_MAX = 2_000;

export interface ChromeEvent {
  method: string;
  params: any;
  sessionId?: string;
}

export interface ChromeStart {
  profile: MachineBrowserProfile;
  timeZone: string;
  /** Comma-separated, the first one preferred. */
  languages: string;
}

/** The machine has no Chrome yet. */
export class ChromeMissing extends Error {}

/** What a page answered instead of a result. */
export class ChromeCommandError extends Error {}

interface Waiting {
  sessionId?: string;
  resolve(result: any): void;
  reject(error: Error): void;
}

/** Starts the helper with a pipe of this program's own. */
export type ChromeLaunch = (start: ChromeStart) => ChildProcess;

/** libuv makes both pipes of a child here, which is how the helper knows
 *  that this program asks (machineBrowserScripts.ts). */
function startHelper(request: MachineRootAction): ChildProcess {
  return spawn("sudo", ["-n", MACHINE_ROOT_HELPER_PATH, ...machineRootArguments(request)], { stdio: ["pipe", "pipe", "pipe"], cwd: "/" });
}

const launchWithHelper: ChromeLaunch = (start) => startHelper({ action: "browser", ...start });

/** What the helper does for the browser while it is closed. */
export async function askBrowserHelper(action: "browser-setup" | "browser-clear"): Promise<void> {
  const child = startHelper({ action });
  let said = "";
  child.stderr!.setEncoding("utf8").on("data", (text: string) => { said = `${said}${text}`.slice(-SAID_MAX); });
  child.stdout!.resume();
  const code = await new Promise<number | null>((resolve, reject) => {
    child.once("error", reject);
    child.once("close", resolve);
  });
  if (code !== 0) throw new Error(lastLine(said) ?? `The machine's helper ended with ${code}.`);
}

/** Not of what Chrome only notes in its log. */
function lastLine(text: string): string | undefined {
  return text.split("\n").filter((line) => line.trim() && !/^\[[\d:/.]+:(INFO|WARNING|ERROR|VERBOSE\d*):/.test(line)).pop()?.trim().slice(0, 300);
}

/**
 * The machine's Chrome, driven over the private pipe it was started with.
 * Nothing of what goes through here is written down anywhere: it carries
 * pages' pictures and what the User types.
 */
export class Chrome {
  /** Settles once it is gone, however it went. */
  readonly gone: Promise<void>;
  private readonly waiting = new Map<number, Waiting>();
  private readonly sessions = new Map<string, (event: ChromeEvent) => void>();
  private readonly listeners = new Set<(event: ChromeEvent) => void>();
  private nextId = 1;
  private said = "";
  private ended = false;

  private constructor(private readonly child: ChildProcess) {
    child.stderr!.setEncoding("utf8").on("data", (text: string) => { this.said = `${this.said}${text}`.slice(-SAID_MAX); });
    this.gone = new Promise((resolve) => {
      const end = (): void => {
        if (this.ended) return;
        this.ended = true;
        const error = new Error("The browser closed.");
        for (const { reject } of this.waiting.values()) reject(error);
        this.waiting.clear();
        resolve();
      };
      child.once("exit", end);
      child.once("error", end);
      // Writing to one that just ended is told by its exit.
      child.stdin!.on("error", () => undefined);
    });
    this.read();
  }

  static async start(start: ChromeStart, launch: ChromeLaunch = launchWithHelper): Promise<Chrome> {
    const child = launch(start);
    const chrome = new Chrome(child);
    let timer: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        chrome.send("Browser.getVersion"),
        new Promise((_resolve, reject) => { timer = setTimeout(() => reject(new Error("The browser did not start in time.")), START_TIMEOUT_MS); })
      ]);
      return chrome;
    } catch (error) {
      chrome.kill();
      await chrome.gone;
      if (child.exitCode === MACHINE_BROWSER_EXIT.notInstalled) throw new ChromeMissing("No browser is installed on this machine.");
      throw new Error(`The machine's browser did not start: ${lastLine(chrome.said) ?? (error as Error).message}`);
    } finally {
      clearTimeout(timer);
    }
  }

  isGone(): boolean {
    return this.ended;
  }

  /** `timeoutMs`: 0 waits as long as it takes (a click that opens a dialog
   *  answers only once the dialog is answered). */
  send<T = any>(method: string, params: Record<string, unknown> = {}, sessionId?: string, timeoutMs = COMMAND_TIMEOUT_MS): Promise<T> {
    if (this.ended) return Promise.reject(new Error("The browser closed."));
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      const timer = timeoutMs > 0 ? setTimeout(() => {
        this.waiting.delete(id);
        reject(new Error(`The page did not answer within ${timeoutMs / 1000} seconds.`));
      }, timeoutMs) : undefined;
      this.waiting.set(id, {
        sessionId,
        resolve: (result) => { clearTimeout(timer); resolve(result); },
        reject: (error) => { clearTimeout(timer); reject(error); }
      });
      this.child.stdin!.write(`${JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) })}\0`);
    });
  }

  /** Events of one page's session; the last one to ask gets them. */
  onSession(sessionId: string, listener: (event: ChromeEvent) => void): () => void {
    this.sessions.set(sessionId, listener);
    return () => { if (this.sessions.get(sessionId) === listener) this.sessions.delete(sessionId); };
  }

  /** Events of the browser itself: tabs that open and close, downloads. */
  onEvent(listener: (event: ChromeEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Lets it write down its sign-ins, then ends it. */
  async close(): Promise<void> {
    if (this.ended) return;
    void this.send("Browser.close").catch(() => undefined);
    const timer = setTimeout(() => this.kill(), 5_000);
    await this.gone;
    clearTimeout(timer);
  }

  /** Its pipe closes, and Chrome ends with it (it is another user's: no
   *  signal of this program reaches it). */
  kill(): void {
    this.child.stdin?.destroy();
    this.child.stdout?.destroy();
  }

  /** Its page is gone: it answers nothing more. */
  private endSession(sessionId: string): void {
    this.sessions.delete(sessionId);
    for (const [id, waiting] of this.waiting) {
      if (waiting.sessionId !== sessionId) continue;
      this.waiting.delete(id);
      waiting.reject(new Error("The page was closed."));
    }
  }

  /** Messages end with a zero byte; a picture comes in many pieces. */
  private read(): void {
    let pieces: Buffer[] = [];
    this.child.stdout!.on("data", (chunk: Buffer) => {
      let from = 0;
      for (let end = chunk.indexOf(0); end >= 0; end = chunk.indexOf(0, from)) {
        pieces.push(chunk.subarray(from, end));
        const text = pieces.length === 1 ? pieces[0]!.toString("utf8") : Buffer.concat(pieces).toString("utf8");
        pieces = [];
        from = end + 1;
        this.take(text);
      }
      if (from < chunk.length) pieces.push(chunk.subarray(from));
    });
  }

  private take(text: string): void {
    const message = JSON.parse(text) as { id?: number; result?: unknown; error?: { message: string }; method?: string; params?: unknown; sessionId?: string };
    if (message.id !== undefined) {
      const waiting = this.waiting.get(message.id);
      if (!waiting) return;
      this.waiting.delete(message.id);
      if (message.error) waiting.reject(new ChromeCommandError(message.error.message));
      else waiting.resolve(message.result);
      return;
    }
    if (!message.method) return;
    if (message.method === "Target.detachedFromTarget") this.endSession((message.params as { sessionId: string }).sessionId);
    const event: ChromeEvent = { method: message.method, params: message.params, ...(message.sessionId ? { sessionId: message.sessionId } : {}) };
    if (event.sessionId) this.sessions.get(event.sessionId)?.(event);
    else for (const listener of this.listeners) listener(event);
  }
}
