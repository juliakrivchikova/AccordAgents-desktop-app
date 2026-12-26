import { isTaskChangeAction, type HubTasksRequest, type TaskChangesValue, type TaskHeadValue, type TaskResult, type TasksUpdatedEvent } from "../../shared/tasks";
import type { TaskServerAccess } from "./taskTools";

/** How often the server is asked whether tasks changed: often while a task
 *  list or the board is open, seldom otherwise (members on a cloud machine
 *  change tasks without this computer). */
export const TASK_POLL_WATCHED_MS = 10_000;
export const TASK_POLL_IDLE_MS = 60_000;

export interface DesktopTasksOptions {
  access: () => TaskServerAccess | undefined;
  broadcast: (event: TasksUpdatedEvent) => void;
  log: (event: string, payload: Record<string, unknown>) => void;
  /** Told of every change the server reports after a place (the main
   *  session's wake), each once: the place it has read to is kept. */
  onChanges?: (changes: TaskChangesValue, after: number) => Promise<void> | void;
  /** Where the changes were read to, kept across restarts (per server). */
  cursor?: { read(): Promise<number | undefined>; write(place: number): Promise<void> };
  /** Told when the server's head moved (the open tasks are read again). */
  onHeadChanged?: () => void;
  watchedMs?: number;
  idleMs?: number;
}

/**
 * The computer's side of tasks: the User's own requests (her windows), the
 * windows told when tasks change, and a light poll of the server for changes
 * made elsewhere. Nothing is kept here; the server is the one copy.
 */
export class DesktopTasks {
  private readonly watchers = new Set<number>();
  private timer?: ReturnType<typeof setTimeout>;
  private stopped = true;
  private head?: number;
  private waiting?: number;
  /** Where the changes were read to (when no store keeps it). */
  private cursor?: number;
  private polling?: Promise<void>;

  constructor(private readonly options: DesktopTasksOptions) {}

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    this.schedule(0);
  }

  /** The link starts over (maybe to another server): what was known goes. */
  restart(): void {
    this.stop();
    this.head = undefined;
    this.waiting = undefined;
    this.cursor = undefined;
    this.start();
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
  }

  /** One request of the User's (the owner's): never for a member. */
  async request<T>(raw: HubTasksRequest): Promise<TaskResult<T>> {
    const access = this.options.access();
    if (!access) return { ok: false, error: { code: "server_unavailable", message: "This computer is not linked to your server yet, so tasks were not read or changed." } };
    // The windows speak for the User only: a member's name is never taken from them.
    const { conversationId: _conversationId, participantId: _participantId, ...request } = raw as HubTasksRequest & { conversationId?: unknown; participantId?: unknown };
    const result = await access.tasks<T>(request as HubTasksRequest);
    if (result.ok && isTaskChangeAction(request.action)) this.changed();
    return result;
  }

  /** A window shows tasks (or stopped showing them): the poll quickens. */
  watch(windowId: number, watching: boolean): void {
    const before = this.watchers.size;
    if (watching) this.watchers.add(windowId);
    else this.watchers.delete(windowId);
    if (!before && this.watchers.size) this.schedule(0);
  }

  /** Something changed through this computer: the windows are told at once. */
  changed(): void {
    this.options.broadcast({});
    this.schedule(0);
  }

  /** Something may have changed on the server: it is asked now, not at the next poll. */
  refresh(): void {
    this.schedule(0);
  }

  /** The latest waiting count known (the sidebar asks when it mounts). */
  current(): TasksUpdatedEvent {
    return { ...(this.head !== undefined ? { head: this.head } : {}), ...(this.waiting !== undefined ? { waiting: this.waiting } : {}) };
  }

  private schedule(delayMs: number): void {
    if (this.stopped) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.poll();
    }, delayMs);
    this.timer.unref?.();
  }

  private poll(): Promise<void> {
    this.polling ??= this.pollOnce().finally(() => {
      this.polling = undefined;
      // Nothing heard yet (the app just started, its link not up): asked again soon, not in a minute.
      this.schedule(this.watchers.size || this.head === undefined ? this.options.watchedMs ?? TASK_POLL_WATCHED_MS : this.options.idleMs ?? TASK_POLL_IDLE_MS);
    });
    return this.polling;
  }

  private async pollOnce(): Promise<void> {
    const access = this.options.access();
    if (!access) return;
    try {
      const result = await access.tasks<TaskHeadValue>({ action: "head" });
      if (!result.ok) return;
      const { head, waiting } = result.value;
      if (this.options.onChanges) await this.readChanges(access, head);
      if (head === this.head && waiting === this.waiting) return;
      const moved = head !== this.head;
      this.head = head;
      this.waiting = waiting;
      this.options.broadcast({ head, waiting });
      if (moved) this.options.onHeadChanged?.();
    } catch (error) {
      this.options.log("tasks.poll.failed", { message: error instanceof Error ? error.message.slice(0, 200) : String(error) });
    }
  }

  /** The changes after the place read to, up to the head; the first time
   *  (or on a server started anew) only the place is taken. */
  private async readChanges(access: TaskServerAccess, head: number): Promise<void> {
    const kept = await this.options.cursor?.read().catch(() => undefined);
    const start = kept ?? this.cursor;
    if (start === undefined || start > head) {
      await this.keep(head);
      return;
    }
    let place: number = start;
    for (let page = 0; page < 50 && place < head; page += 1) {
      const result: TaskResult<TaskChangesValue> = await access.tasks<TaskChangesValue>({ action: "changes", after: place });
      if (!result.ok) return;
      await this.options.onChanges?.(result.value, place);
      place = result.value.next ?? result.value.head;
      await this.keep(place);
    }
  }

  private async keep(place: number): Promise<void> {
    this.cursor = place;
    await this.options.cursor?.write(place).catch(() => undefined);
  }
}
