import { activeRunSummaryForConversation } from "../../shared/chatActiveRuns";
import { chatParticipantHome } from "../../shared/chatParticipantHome";
import { backgroundOnTask, chatTaskWork, sameTaskLive, taskLiveFor } from "../../shared/taskLive";
import type { TaskLive, TaskPlanStep, TaskSummary, TaskSyncEntry } from "../../shared/tasks";
import type { ChatBackgroundTask, ChatBackgroundTasksEvent, ChatParticipant, Conversation, ReviewProgress } from "../../shared/types";
import type { TaskServerAccess } from "./taskTools";

/** How far back a chat is looked at for a task given in it but not read here yet. */
const RECENT_REQUESTS = 100;

/** How long changes gather before they go to the server at once. */
export const TASK_SYNC_DEBOUNCE_MS = 1_000;

interface OpenTask {
  taskId: string;
  conversationId?: string;
  assigneeId: string;
  /** Its column as the server last said it (a move clears "Background stopped"). */
  column?: string;
  live?: TaskLive;
  plan?: string;
  /** Its assignee's plans count from this one on: a plan it made before
   *  the task was given to it belongs to its earlier work. */
  planFrom: number;
  /** Closed while its assignee was at it: kept current until that turn ends. */
  closing?: boolean;
}

function busy(live: TaskLive | undefined): boolean {
  return live?.state === "running" || live?.state === "waiting" || live?.state === "background";
}

type SyncedChat = Pick<Conversation, "id" | "metadata" | "messages">;

/** A live state that had background work on its task. */
function hadBackground(live: TaskLive | undefined): live is TaskLive {
  return live?.state === "background" || (live?.state === "running" && Boolean(live.backgroundTasks));
}

function memberKey(conversationId: string, participantId: string): string {
  return `${conversationId}\u0000${participantId}`;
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
  private readonly plans = new Map<string, { steps: TaskPlanStep[]; seq: number; taskIds?: readonly string[] }>();
  private planSeq = 0;
  /** The open tasks were read once: a task seen later is a new one. */
  private loaded = false;
  /** The task each member works on now (the request its turn in progress
   *  answers), by chat: its plan goes there only (ChatTaskWork). */
  private readonly working = new Map<string, ReadonlyMap<string, readonly string[]>>();
  private readonly steps = new Map<string, string>();
  private readonly lives = new Map<string, TaskLive>();
  /** The chats read last, while they are read (noteBackground reads one
   *  again when its members' background work changes). */
  private readonly chats = new Map<string, SyncedChat>();
  /** How each member's background work last ended, by chat and member: its
   *  CLI said it ended, or its process went away with it running. Kept only
   *  in memory, as the work itself is. */
  private readonly backgroundEnds = new Map<string, "finished" | "lost">();
  /** Machines whose members' background work this computer knows (they sent
   *  their complete list since it started). */
  private readonly reportedMachines = new Set<string>();
  /** Chats read once from storage for a background state the server keeps
   *  (after a start, before anything in them changed). */
  private readonly checkedChats = new Set<string>();
  /** Tasks whose server live state was the last assignee's. */
  private readonly cleared = new Set<string>();
  private loading?: Promise<void>;
  private reload = false;
  private timer?: ReturnType<typeof setTimeout>;
  private sending?: Promise<void>;

  constructor(private readonly options: {
    access: () => TaskServerAccess | undefined;
    log: (event: string, payload: Record<string, unknown>) => void;
    /** Told after the server took a change of plan or live state. */
    onSynced?: () => void;
    /** A chat's members' live background tasks, by member id. */
    backgroundTasks?: (conversationId: string) => Readonly<Record<string, readonly ChatBackgroundTask[]>>;
    /** A chat as stored, for one whose tasks the server says had background
     *  work before anything in it changed here. */
    readChat?: (conversationId: string) => Promise<SyncedChat | undefined>;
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
      // Moved to another column: a "Background stopped" it had is over (the
      // server cleared it with the move; one waiting here goes too).
      const moved = Boolean(same?.column && same.column !== task.column);
      if (moved && this.lives.get(task.id)?.state === "background-stopped") this.lives.delete(task.id);
      // Given to another member: the last one's state is not its, here or
      // on the server (cleared until its chat says the new one's).
      if (known && !same) {
        this.lives.delete(task.id);
        this.cleared.add(task.id);
      }
      this.open.set(task.id, {
        taskId: task.id, ...(task.conversationId ? { conversationId: task.conversationId } : {}), assigneeId: task.assignee.participantId,
        column: task.column,
        // What the server has (a newer one waiting here stays in lives and
        // goes with the next send), unless it was the last assignee's.
        live: (known && !same) || this.cleared.has(task.id) ? undefined : moved ? task.live : task.live ?? same?.live,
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
    this.checkStoredBackground();
  }

  /** Tasks whose stored live state had background work, in chats nothing
   *  changed in since this computer started: their chat is read once, so work
   *  that died with a quit shows as stopped without waiting for the chat. */
  private checkStoredBackground(): void {
    const read = this.options.readChat;
    if (!read) return;
    for (const task of this.open.values()) {
      const id = task.conversationId;
      if (!id || this.chats.has(id) || this.checkedChats.has(id) || !hadBackground(this.lives.get(task.taskId) ?? task.live)) continue;
      this.checkedChats.add(id);
      void read(id).then((conversation) => {
        if (conversation && !this.chats.has(id)) this.noteChat(conversation);
      }).catch(() => undefined);
    }
  }

  /** A member's live progress (its plan when it changed, its step line). */
  noteProgress(progress: ReviewProgress): void {
    const agent = progress.agentProgress;
    if (!agent?.participantId) return;
    let changed = false;
    if (agent.plan) {
      this.planSeq += 1;
      const working = this.workingOf(agent.participantId);
      this.plans.set(agent.participantId, { steps: agent.plan, seq: this.planSeq, ...(working ? { taskIds: working } : {}) });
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

  /** A member's background work changed: how it ended, when it did, and
   *  its chat's tasks read again. */
  noteBackground(event: Pick<ChatBackgroundTasksEvent, "conversationId" | "participantId" | "tasks" | "lost">): void {
    const key = memberKey(event.conversationId, event.participantId);
    if (event.tasks.length) this.backgroundEnds.delete(key);
    else this.backgroundEnds.set(key, event.lost ? "lost" : "finished");
    const conversation = this.chats.get(event.conversationId);
    if (conversation) this.noteChat(conversation);
  }

  /** A machine sent its members' complete background work: what is not in
   *  it is not running. */
  noteMachineReported(machineId: string): void {
    this.reportedMachines.add(machineId);
    for (const conversation of [...this.chats.values()]) this.noteChat(conversation);
  }

  /** A chat as this computer has it now: its tasks' assignees' live state. */
  noteChat(conversation: SyncedChat): void {
    // Read only for a chat with a task here, or one just given in it (its
    // member's first plan is its): it goes over the whole chat.
    if (!this.tracks(conversation)) {
      this.chats.delete(conversation.id);
      return;
    }
    this.chats.set(conversation.id, conversation);
    const background = this.backgroundOf(conversation.id);
    const now = (this.options.now?.() ?? new Date()).toISOString();
    let changed = false;
    // As the side panel reads it (the runs live in the chat), for every
    // member: a plan its member makes before its task is read here is that task's.
    const work = chatTaskWork(conversation, { liveRunIds: new Set(activeRunSummaryForConversation(conversation).runIds) });
    if (work.working.size) this.working.set(conversation.id, work.working);
    else this.working.delete(conversation.id);
    for (const task of this.open.values()) {
      if (task.conversationId !== conversation.id) continue;
      const before = this.lives.get(task.taskId) ?? task.live;
      const onTask = backgroundOnTask(work, background[task.assigneeId] ?? [], task.taskId);
      const computed = taskLiveFor(conversation, work, { taskId: task.taskId, participantId: task.assigneeId }, before, this.steps.get(task.assigneeId), now, onTask);
      const live = this.stoppedOr(conversation, task.assigneeId, before, computed, now);
      if (sameTaskLive(before, live)) continue;
      this.lives.set(task.taskId, live);
      changed = true;
    }
    if (changed) this.schedule();
  }

  /**
   * Background work on a task that went away without its CLI saying it
   * ended (the User, 2026-12-02: lost work is shown, nothing wakes anyone):
   * "Background stopped", with what it was, kept until its member works on
   * the task again or the task moves. A normal end (the CLI's own report
   * cleared it before its process went away) is not; work not heard of yet
   * (a machine that has not sent its list) keeps what the server has of it,
   * as background work only: the turn beside it has ended.
   */
  private stoppedOr(conversation: SyncedChat, participantId: string, before: TaskLive | undefined, live: TaskLive, now: string): TaskLive {
    if (live.state !== "idle" || live.waitsFor?.length) return live;
    if (before?.state === "background-stopped") return before;
    if (!hadBackground(before)) return live;
    const end = this.backgroundEnds.get(memberKey(conversation.id, participantId));
    if (end === "finished") return live;
    if (end !== "lost" && !this.backgroundKnown(conversation, participantId)) {
      return before.state === "background" ? before : {
        state: "background", backgroundTasks: before.backgroundTasks,
        ...(before.backgroundLabels?.length ? { backgroundLabels: [...before.backgroundLabels] } : {}), since: now
      };
    }
    return { state: "background-stopped", ...(before.backgroundLabels?.length ? { backgroundLabels: [...before.backgroundLabels] } : {}), since: now };
  }

  /** Whether this computer knows a member's background work: it runs here,
   *  or its machine sent its complete list since this computer started. */
  private backgroundKnown(conversation: SyncedChat, participantId: string): boolean {
    const member = ((conversation.metadata.participants ?? []) as ChatParticipant[]).find((participant) => participant.id === participantId);
    if (!member) return true;
    const home = chatParticipantHome(member);
    return home.kind !== "machine" || this.reportedMachines.has(home.machineId);
  }

  private backgroundOf(conversationId: string): Readonly<Record<string, readonly ChatBackgroundTask[]>> {
    try {
      return this.options.backgroundTasks?.(conversationId) ?? {};
    } catch {
      return {};
    }
  }

  private tracks(conversation: Pick<Conversation, "id" | "messages">): boolean {
    // Read again while what was read of it last says a member is at work.
    if (this.working.has(conversation.id)) return true;
    if ([...this.open.values()].some((task) => task.conversationId === conversation.id)) return true;
    const { messages } = conversation;
    for (let index = messages.length - 1; index >= Math.max(0, messages.length - RECENT_REQUESTS); index -= 1) {
      if (messages[index].metadata?.participantRequest?.items.some((item) => item.taskId && item.status === "running")) return true;
    }
    return false;
  }

  private workingOf(participantId: string): readonly string[] | undefined {
    for (const working of this.working.values()) {
      const taskIds = working.get(participantId);
      if (taskIds) return taskIds;
    }
    return undefined;
  }

  private drop(taskId: string): void {
    this.open.delete(taskId);
    this.lives.delete(taskId);
    this.cleared.delete(taskId);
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
      const working = this.workingOf(task.assigneeId);
      const mine = noted && (noted.taskIds ? noted.taskIds.includes(task.taskId) : noted.seq > task.planFrom && (!working || working.includes(task.taskId)));
      const plan = mine ? noted.steps : undefined;
      if (plan && JSON.stringify(plan) !== task.plan) entry.plan = plan;
      const live = this.lives.get(task.taskId);
      // One the server has already (read with the open tasks) needs no send.
      if (live && sameTaskLive(live, task.live)) this.lives.delete(task.taskId);
      else if (live) entry.live = live;
      else if (this.cleared.has(task.taskId)) entry.live = null;
      // Nor is the last assignee's plan the new one's.
      if (this.cleared.has(task.taskId) && !entry.plan) entry.plan = null;
      if (entry.plan !== undefined || entry.live !== undefined) entries.push(entry);
    }
    if (!entries.length) return;
    // Whose each was: a task given to another member meanwhile keeps what
    // load() made of it (cleared), not this answer's.
    const assignees = new Map(entries.map((entry) => [entry.taskId, this.open.get(entry.taskId)?.assigneeId]));
    const result = await access.tasks<{ updated: number }>({ action: "sync", entries: entries.slice(0, 200) });
    if (!result.ok) {
      this.options.log("tasks.sync.refused", { code: result.error.code });
      return;
    }
    for (const entry of entries.slice(0, 200)) {
      const task = this.open.get(entry.taskId);
      if (!task || task.assigneeId !== assignees.get(entry.taskId)) continue;
      if (entry.plan) task.plan = JSON.stringify(entry.plan);
      if (entry.live !== undefined) this.cleared.delete(task.taskId);
      if (entry.live === null) task.live = undefined;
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

