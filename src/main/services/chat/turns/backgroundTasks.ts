import type { ChatBackgroundTask, ChatBackgroundTasksEvent } from "../../../../shared/types";
import type { CliAgentBackgroundTask } from "../../cliAgents";
import type { ChatDependencies } from "../dependencies";
import type { ChatModules } from "../modules";

/** Background work members left running, by chat. */
export class BackgroundTasks {
  /** Live background work of each member, by chat. Only as long as the CLI
   *  process that runs it: kept in memory and never stored, so it cannot
   *  outlive a restart or drift between copies of the chat. `source` is
   *  "local" for this host's members, or the machine that reported them. */
  readonly memberBackgroundTasks = new Map<string, Map<string, MemberBackgroundTasks>>();
  private readonly backgroundTaskListeners = new Set<(event: ChatBackgroundTasksEvent) => void>();

  constructor(private readonly chat: Pick<ChatModules, "workingMembers">, private readonly deps: Pick<ChatDependencies, "debugLogs">) {}

  /** Called with every change of a member's live background tasks. */
  onBackgroundTasksChanged(listener: (event: ChatBackgroundTasksEvent) => void): () => void {
    this.backgroundTaskListeners.add(listener);
    return () => {
      this.backgroundTaskListeners.delete(listener);
    };
  }

  /** The members of a chat whose background tasks keep their process on the
   *  environment variables it started with (ChatBackgroundTasksEvent). */
  environmentPendingForConversation(conversationId: string): string[] {
    return Array.from(this.memberBackgroundTasks.get(conversationId)?.entries() ?? [])
      .filter(([, entry]) => entry.environmentPending)
      .map(([participantId]) => participantId);
  }

  /** The live background tasks of a chat's members, by member id. */
  backgroundTasksForConversation(conversationId: string): Record<string, ChatBackgroundTask[]> {
    return Object.fromEntries(Array.from(this.memberBackgroundTasks.get(conversationId)?.entries() ?? [])
      .map(([participantId, entry]) => [participantId, entry.tasks.map((task) => ({ ...task }))]));
  }

  /** Every chat with live background work, here or on a machine: the members
   *  that run it, by chat id (the chat list marks these chats as working). */
  backgroundTaskMembersByConversation(): Record<string, string[]> {
    return Object.fromEntries(Array.from(this.memberBackgroundTasks, ([conversationId, members]) => [conversationId, Array.from(members.keys())]));
  }

  /** Every member with live background work here (a machine reports these to
   *  the desktop on reconnect). */
  localBackgroundTasks(): ChatBackgroundTasksEvent[] {
    const events: ChatBackgroundTasksEvent[] = [];
    for (const [conversationId, members] of this.memberBackgroundTasks) {
      for (const [participantId, entry] of members) {
        if (entry.source === "local") {
          events.push(backgroundEvent(conversationId, participantId, entry.tasks, entry.environmentPending));
        }
      }
    }
    return events;
  }

  /** A machine reported the live background tasks of a member it hosts. */
  applyMachineBackgroundTasks(machineId: string, event: ChatBackgroundTasksEvent): void {
    this.setMemberBackgroundTasks(event.conversationId, event.participantId, event.tasks, `machine:${machineId}`, event.environmentPending === true, event.lost === true);
  }

  /** A machine's complete list (sent with its hello or on request): replaces
   *  everything it reported before, so work that ended while the link was
   *  down, or that died with a restarted machine, does not linger. */
  replaceMachineBackgroundTasks(machineId: string, events: ChatBackgroundTasksEvent[]): void {
    const kept = new Set(events.filter((event) => event.tasks.length > 0).map((event) => `${event.conversationId}\u0000${event.participantId}`));
    for (const [conversationId, members] of Array.from(this.memberBackgroundTasks)) {
      for (const [participantId, entry] of Array.from(members)) {
        if (entry.source === `machine:${machineId}` && !kept.has(`${conversationId}\u0000${participantId}`)) {
          // Gone without a word of their end: most often with a restarted
          // machine runtime (its processes died with it).
          this.setMemberBackgroundTasks(conversationId, participantId, [], entry.source, false, true);
        }
      }
    }
    for (const event of events) {
      this.applyMachineBackgroundTasks(machineId, event);
    }
  }

  handleBackgroundTasksChanged(conversationId: string, participantId: string, tasks: CliAgentBackgroundTask[], environmentPending = false, lost = false): void {
    this.setMemberBackgroundTasks(conversationId, participantId, tasks.map((task) => ({
      label: task.label, startedAt: task.startedAt, ...(task.origin?.messageId ? { messageId: task.origin.messageId } : {})
    })), "local", environmentPending, lost);
  }

  private setMemberBackgroundTasks(conversationId: string, participantId: string, tasks: ChatBackgroundTask[], source: string, environmentPending = false, lost = false): void {
    const pending = environmentPending && tasks.length > 0;
    const members = this.memberBackgroundTasks.get(conversationId) ?? new Map<string, MemberBackgroundTasks>();
    const current = members.get(participantId);
    if (tasks.length === 0) {
      if (!current || current.source !== source) {
        return;
      }
      members.delete(participantId);
    } else {
      if (current && current.source === source && sameTasks(current.tasks, tasks) && current.environmentPending === pending) {
        return;
      }
      members.set(participantId, { source, tasks: tasks.map((task) => ({ ...task })), environmentPending: pending });
    }
    if (members.size > 0) {
      this.memberBackgroundTasks.set(conversationId, members);
    } else {
      this.memberBackgroundTasks.delete(conversationId);
    }
    if (source === "local") this.chat.workingMembers.changed();
    const event = { ...backgroundEvent(conversationId, participantId, tasks, pending), ...(lost && tasks.length === 0 ? { lost: true } : {}) };
    for (const listener of this.backgroundTaskListeners) {
      try {
        listener(event);
      } catch (error) {
        void this.deps.debugLogs.write("chat.background-tasks.listener-error", {
          conversationId,
          message: error instanceof Error ? error.message : String(error)
        });
      }
    }
  }
}

interface MemberBackgroundTasks {
  source: string;
  tasks: ChatBackgroundTask[];
  environmentPending: boolean;
}

function backgroundEvent(conversationId: string, participantId: string, tasks: readonly ChatBackgroundTask[], environmentPending: boolean): ChatBackgroundTasksEvent {
  return { conversationId, participantId, tasks: tasks.map((task) => ({ ...task })), ...(environmentPending ? { environmentPending: true } : {}) };
}

function sameTasks(left: readonly ChatBackgroundTask[], right: readonly ChatBackgroundTask[]): boolean {
  return left.length === right.length
    && left.every((task, index) => task.label === right[index]!.label && task.startedAt === right[index]!.startedAt && task.messageId === right[index]!.messageId);
}
