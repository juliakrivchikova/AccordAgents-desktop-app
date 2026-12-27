import type { HubMemoryRequest, MemoryResult } from "../../../shared/memory";
import type { HubTasksRequest, TaskResult } from "../../../shared/tasks";
import type { HubAlertRequest, HubAlertResult } from "../../../shared/urgentAlerts";
import type { MemoryMirror } from "../memoryMirror";

/** What a step of a copy came to: done, to be tried again (with members
 *  waiting, or not: "later", a server older than the app), or refused for
 *  good on this server (a computer that is not its owner keeps no copy). */
export type CopyOutcome = "ok" | "failed" | "later" | "denied";

/** A server of hers: where it is, and what it proves (her own server). */
export interface CopyServer {
  url: string;
  hubId?: string;
  hubKey?: string;
}

/** One link to one server, as the computer's copies read and write it. */
export interface CopyLink {
  readonly server: CopyServer;
  /** A link to another server of hers, proven as that one. */
  reach(server: CopyServer): CopyLink;
  memory<T>(request: HubMemoryRequest, cancel?: AbortSignal): Promise<MemoryResult<T>>;
  tasks<T>(request: HubTasksRequest): Promise<TaskResult<T>>;
  alerts<T>(request: HubAlertRequest): Promise<HubAlertResult<T>>;
}

/** Something only the server keeps, that the computer keeps a copy of so it
 *  moves with the chats to another server (shared/serverMove.ts). */
export interface ServerCopy {
  readonly name: string;
  /** Members wait while this copy is still to be put on the server. */
  readonly holds?: boolean;
  needsMove(hubId: string): Promise<boolean>;
  /** Puts the copy on a server (once each), where it has none of it. */
  moveTo(link: CopyLink, hubId: string): Promise<CopyOutcome>;
  /** Reads what changed on the server into the copy. */
  sync(link: CopyLink, hubId: string): Promise<CopyOutcome>;
  /** The computer leaves this server for another: what must not go on there
   *  stops, and the copy is put there again if it comes back. */
  leave(link: CopyLink, hubId: string): Promise<void>;
}

/** How often the copies read the server. */
const COPY_INTERVAL_MS = 60_000;
/** How long a link that ends waits for a last read. */
const LAST_READ_MS = 5_000;

/**
 * The computer's copies of what only the server keeps: members' notes, the
 * task board, the alert settings and the search key. Each goes to a server
 * the computer links to for the first time, then follows that server about
 * every minute; one never read from a server is never put back on it.
 */
export class ServerCopies {
  private timer?: NodeJS.Timeout;
  /** The server the copies follow now, once known. */
  private hubIdValue?: string;
  /** Copies still to be put on this server (members wait for those that hold). */
  private readonly moving = new Set<string>();
  /** Copies put on this server in this link: only those are read from it. */
  private readonly moved = new Set<string>();

  constructor(
    private readonly copies: readonly ServerCopy[],
    private readonly log: (event: string, payload: Record<string, unknown>) => void
  ) {}

  get hubId(): string | undefined {
    return this.hubIdValue;
  }

  has(name: string): boolean {
    return this.copies.some((copy) => copy.name === name);
  }

  isMoving(name: string): boolean {
    return this.moving.has(name);
  }

  /** Before members use the server: which copies are still to go there. */
  async noteMoves(hubId: () => Promise<string>): Promise<void> {
    try {
      const id = await hubId();
      this.hubIdValue = id;
      for (const copy of this.copies) if (copy.holds && await copy.needsMove(id)) this.moving.add(copy.name);
    } catch (error) {
      // Not known yet: members wait until the copy's first step says.
      for (const copy of this.copies) if (copy.holds) this.moving.add(copy.name);
      this.log("server.copies.move-check-failed", { message: messageOf(error) });
    }
  }

  /** Each copy goes to the server (once), then follows it; a failure leaves
   *  the copy as it is and is tried again at the next read. */
  keep(link: CopyLink, hubId: () => Promise<string>, linked: () => boolean): void {
    this.stopFollowing();
    if (!this.copies.length) return;
    const following = new Set(this.copies);
    // Each copy on its own: a big board never holds the alert settings up.
    const runOne = async (copy: ServerCopy): Promise<void> => {
      if (!linked()) return;
      try {
        const id = this.hubIdValue ?? await hubId();
        this.hubIdValue = id;
        const moved = await copy.moveTo(link, id);
        if (!linked()) return;
        if (moved === "denied") {
          // Not this server's owner: it keeps no copy, members use the server as it is.
          this.moving.delete(copy.name);
          following.delete(copy);
          return;
        }
        if (moved === "later") this.moving.delete(copy.name);
        if (moved !== "ok") return;
        this.moving.delete(copy.name);
        this.moved.add(copy.name);
        if (await copy.sync(link, id) === "denied") following.delete(copy);
      } catch (error) {
        this.log("server.copies.error", { copy: copy.name, message: messageOf(error) });
      }
    };
    const run = async (): Promise<void> => {
      await Promise.all([...following].map(runOne));
      if (!following.size) this.stopFollowing();
    };
    let running: Promise<void> | undefined;
    const tick = () => { running ??= run().finally(() => { running = undefined; }); };
    tick();
    this.timer = setInterval(tick, COPY_INTERVAL_MS);
    this.timer.unref?.();
  }

  /** A last read before the link ends (a move to another server starts
   *  with the copies as fresh as they can be). */
  async lastRead(link: CopyLink | undefined): Promise<void> {
    const hubId = this.hubIdValue;
    if (!link || !hubId) return;
    await withinLastRead(this.copies.filter((copy) => this.moved.has(copy.name)).map((copy) => copy.sync(link, hubId).catch(() => "failed")));
  }

  /** The computer moves to another server: each copy leaves this one (a
   *  server gone away holds the move up no longer than a last read). */
  async leave(link: CopyLink | undefined): Promise<void> {
    const hubId = this.hubIdValue;
    if (!link || !hubId) return;
    await withinLastRead(this.copies.map((copy) => copy.leave(link, hubId)
      .catch((error: unknown) => this.log("server.copies.leave-failed", { copy: copy.name, message: messageOf(error) }))));
    this.log("server.copies.left", { hubId });
  }

  stop(): void {
    this.stopFollowing();
    this.hubIdValue = undefined;
    this.moving.clear();
    this.moved.clear();
  }

  private stopFollowing(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }
}

/** Members' notes (MemoryMirror) as one of the copies: members wait for it. */
export function memoryCopy(mirror: MemoryMirror): ServerCopy {
  return {
    name: "memory",
    holds: true,
    needsMove: (hubId) => mirror.needsMove(hubId),
    moveTo: (link, hubId) => mirror.moveTo(link, hubId),
    sync: (link, hubId) => mirror.sync(link, hubId),
    leave: (_link, hubId) => mirror.forgetMove(hubId)
  };
}

async function withinLastRead(work: Array<Promise<unknown>>): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  await Promise.race([
    Promise.all(work),
    new Promise((resolve) => { timer = setTimeout(resolve, LAST_READ_MS); })
  ]).finally(() => { if (timer) clearTimeout(timer); });
}

export function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
