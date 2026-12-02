import { sameTaskLive, taskLiveFor, workingTasks } from "../../shared/taskLive";
import type { TaskLive, TaskPlanStep, TaskSummary, TaskSyncEntry } from "../../shared/tasks";
import type { Conversation, ReviewProgress } from "../../shared/types";
import type { TaskServerAccess } from "./taskTools";

/** How long changes gather before they go to the server at once. */
export const TASK_SYNC_DEBOUNCE_MS = 1_000;

interface OpenTask {
  taskId: string;
  conversationId?: string;
  assigneeId: string;
  live?: TaskLive;
  plan?: string;
  /** Its assignee's plans count from this one on: a plan it made before
   *  the task was given to it belongs to its earlier work. */
  planFrom: number;
  /** Closed while its assignee was at it: kept current until that turn ends. */
  closing?: boolean;
}

function busy(live: TaskLive | undefined): boolean {
  return live?.state === "running" || live?.state === "waiting";
}

/**
 * The computer keeps its chats' tasks current on the User's server: each
 * open task's assignee's plan (from the member's live progress, here or on a
 * cloud machine) and live state (from the chat as this computer has it).
 * Last write wins; nothing here is a copy of the tasks.
 */
export class TaskSync {
  private readonly open = new Map<string, OpenTask>();
  /** Each member's latest plan, numbered in the order they came, with the
   *  task it worked on when it made it, when the chat named one. */
  private readonly plans = new Map<string, { steps: TaskPlanStep[]; seq: number; taskId?: string }>();
  private planSeq = 0;
  /** The open tasks were read once: a task seen later is a new one. */
  private loaded = false;
  /** The task a member works on now (its running request's), when known:
   *  its plan goes there only, not to its other open tasks. */
  private readonly working = new Map<string, string>();
  private readonly steps = new Map<string, string>();
  private readonly lives = new Map<string, TaskLive>();
  private loading?: Promise<void>;
  private reload = false;
  private timer?: ReturnType<typeof setTimeout>;
  private sending?: Promise<void>;

  constructor(private readonly options: {
    access: () => TaskServerAccess | undefined;
    log: (event: string, payload: Record<string, unknown>) => void;
    /** Told after the server took a change of plan or live state. */
    onSynced?: () => void;
    debounceMs?: number;
    now?: () => Date;
  }) {}

  /** The open tasks are read again (something changed on the server). */
  refresh(): Promise<void> {
    if (this.loading) {
      this.reload = true;
      return this.loading;
    }
    this.loading = this.load().finally(() => {
      this.loading = undefined;
      if (this.reload) {
        this.reload = false;
        void this.refresh();
      }
    });
    return this.loading;
  }

  private async load(): Promise<void> {
    const access = this.options.access();
    if (!access) return;
    const result = await access.tasks<{ tasks: TaskSummary[] }>({ action: "open-assigned" });
    if (!result.ok) return;
    const seen = new Set<string>();
    for (const task of result.value.tasks) {
      if (!task.assignee) continue;
      seen.add(task.id);
      const known = this.open.get(task.id);
      const same = known?.assigneeId === task.assignee.participantId ? known : undefined;
      this.open.set(task.id, {
        taskId: task.id, ...(task.conversationId ? { conversationId: task.conversationId } : {}), assigneeId: task.assignee.participantId,
        // What the server has: a newer one waiting here stays in lives and
        // goes with the next send.
        live: task.live ?? same?.live,
        plan: same?.plan,
        planFrom: same ? same.planFrom : this.loaded ? this.planSeq : 0
      });
    }
    this.loaded = true;
    for (const [id, task] of [...this.open]) {
      if (seen.has(id)) continue;
      // Closed while its assignee is still at it (it moved its own task to
      // Done and goes on): its plan ends as the CLI's does (QA 2026-12-02).
      if (busy(this.lives.get(id) ?? task.live)) task.closing = true;
      else this.drop(id);
    }
    // A task just given may have a plan waiting for it already.
    this.schedule();
  }

  /** A member's live progress (its plan when it changed, its step line). */
  noteProgress(progress: ReviewProgress): void {
    const agent = progress.agentProgress;
    if (!agent?.participantId) return;
    let changed = false;
    if (agent.plan) {
      this.planSeq += 1;
      const working = this.working.get(agent.participantId);
      this.plans.set(agent.participantId, { steps: agent.plan, seq: this.planSeq, ...(working ? { taskId: working } : {}) });
      changed = true;
    }
    const step = agent.state === "running" ? agent.activity?.trim() : undefined;
    if (step && step !== this.steps.get(agent.participantId)) {
      this.steps.set(agent.participantId, step);
      // Its running tasks show the new step without waiting for the chat's
      // next save.
      for (const task of this.open.values()) {
        if (task.assigneeId !== agent.participantId) continue;
        const live = this.lives.get(task.taskId) ?? task.live;
        if (live?.state !== "running" || live.step === step) continue;
        this.lives.set(task.taskId, { ...live, step });
        changed = true;
      }
    }
    if (agent.state === "finished") this.steps.delete(agent.participantId);
    if (changed) this.schedule();
  }

  /** A chat as this computer has it now: its tasks' assignees' live state. */
  noteChat(conversation: Pick<Conversation, "id" | "metadata" | "messages">): void {
    const now = (this.options.now?.() ?? new Date()).toISOString();
    let changed = false;
    // Every member's, not only those with a task read here yet: a plan its
    // first task's member makes before the board is read again is that task's.
    const working = workingTasks(conversation.messages);
    for (const participant of (conversation.metadata.participants ?? []) as Array<{ id?: unknown }>) {
      if (typeof participant?.id !== "string") continue;
      const taskId = working.get(participant.id);
      if (taskId) this.working.set(participant.id, taskId);
      else this.working.delete(participant.id);
    }
    for (const task of this.open.values()) {
      if (task.conversationId !== conversation.id) continue;
      const before = this.lives.get(task.taskId) ?? task.live;
      const live = taskLiveFor(conversation, task.assigneeId, before, this.steps.get(task.assigneeId), now, { taskId: task.taskId, working: working.get(task.assigneeId) });
      if (sameTaskLive(before, live)) continue;
      this.lives.set(task.taskId, live);
      changed = true;
    }
    if (changed) this.schedule();
  }

  private drop(taskId: string): void {
    this.open.delete(taskId);
    this.lives.delete(taskId);
  }

  private schedule(): void {
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.send();
    }, this.options.debounceMs ?? TASK_SYNC_DEBOUNCE_MS);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
  }

  /** Waits for what is gathered to be sent (tests, quit). */
  async settle(): Promise<void> {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = undefined;
      await this.send();
    }
    await this.sending;
  }

  private send(): Promise<void> {
    const previous = this.sending ?? Promise.resolve();
    const run = previous.then(() => this.sendOnce()).catch((error: unknown) => {
      this.options.log("tasks.sync.failed", { message: error instanceof Error ? error.message.slice(0, 200) : String(error) });
    });
    this.sending = run;
    return run;
  }

  private async sendOnce(): Promise<void> {
    const access = this.options.access();
    if (!access) return;
    const entries: TaskSyncEntry[] = [];
    for (const task of this.open.values()) {
      const entry: TaskSyncEntry = { taskId: task.taskId };
      // A plan made at work on a task is that task's, even once the work
      // ended; one made with no task named goes to the member's open tasks
      // given before it, unless it works on another now.
      const noted = this.plans.get(task.assigneeId);
      const working = this.working.get(task.assigneeId);
      const mine = noted && (noted.taskId ? noted.taskId === task.taskId : noted.seq > task.planFrom && (!working || working === task.taskId));
      const plan = mine ? noted.steps : undefined;
      if (plan && JSON.stringify(plan) !== task.plan) entry.plan = plan;
      const live = this.lives.get(task.taskId);
      // One the server has already (read with the open tasks) needs no send.
      if (live && sameTaskLive(live, task.live)) this.lives.delete(task.taskId);
      else if (live) entry.live = live;
      if (entry.plan || entry.live) entries.push(entry);
    }
    if (!entries.length) return;
    const result = await access.tasks<{ updated: number }>({ action: "sync", entries: entries.slice(0, 200) });
    if (!result.ok) {
      this.options.log("tasks.sync.refused", { code: result.error.code });
      return;
    }
    for (const entry of entries.slice(0, 200)) {
      const task = this.open.get(entry.taskId);
      if (!task) continue;
      if (entry.plan) task.plan = JSON.stringify(entry.plan);
      if (entry.live) {
        task.live = entry.live;
        if (this.lives.get(task.taskId) === entry.live) this.lives.delete(task.taskId);
      }
    }
    for (const task of [...this.open.values()]) if (task.closing && !busy(this.lives.get(task.taskId) ?? task.live)) this.drop(task.taskId);
    if (result.value.updated > 0) {
      try {
        this.options.onSynced?.();
      } catch {
        // An observer never stops the sync.
      }
    }
  }
}

