import { useMemo, useRef } from "react";

import { worksOnAnother } from "../../../shared/taskLive";
import type { TaskLive, TaskLiveState, TaskSummary } from "../../../shared/tasks";
import type { ChatParticipantRosterStatus } from "../chat/chat-roster-status";

/** What the open chat says of its members, as its agent rows read it. */
export interface ChatTaskLiveInputs {
  archived: boolean;
  memberIds: ReadonlySet<string>;
  statusById: ReadonlyMap<string, ChatParticipantRosterStatus>;
  /** Members held up by the User, since when. */
  waitingSince: ReadonlyMap<string, string>;
  /** What a running member does now. */
  currentStep: (participantId: string) => string | undefined;
  /** The task a member works on now, when the chat names one (workingTaskOf). */
  workingTask?: (participantId: string) => string | undefined;
}

const RUNNING: ReadonlySet<ChatParticipantRosterStatus> = new Set(["running", "compacting", "background", "pending"]);

/** How a task's assignee is doing in the open chat: the same states the
 *  server keeps (shared/taskLive.ts, written by this computer a second
 *  later), read from what this window shows now, so the task's status and
 *  its agent's row never disagree. */
export function chatTaskLiveState(inputs: ChatTaskLiveInputs, participantId: string, taskId?: string): { state: TaskLiveState; since?: string; step?: string } {
  if (inputs.archived) return { state: "archived" };
  if (!inputs.memberIds.has(participantId)) return { state: "removed" };
  // At work on another of its tasks: not on this one.
  if (worksOnAnother(inputs.workingTask?.(participantId), taskId)) return { state: "idle" };
  const waiting = inputs.waitingSince.get(participantId);
  if (waiting !== undefined) return { state: "waiting", ...(waiting ? { since: waiting } : {}) };
  const status = inputs.statusById.get(participantId);
  if (status && RUNNING.has(status)) {
    const step = inputs.currentStep(participantId);
    return { state: "running", ...(step ? { step } : {}) };
  }
  return { state: "idle" };
}

/** The open chat's tasks' live states, by task id. A state keeps the time
 *  it began while it lasts (the server's, else when this window first saw it). */
export function useChatTaskLives(tasks: readonly TaskSummary[] | undefined, conversationId: string, inputs: ChatTaskLiveInputs): ReadonlyMap<string, TaskLive> {
  const seen = useRef(new Map<string, TaskLive>());
  return useMemo(() => {
    const next = new Map<string, TaskLive>();
    const now = new Date().toISOString();
    for (const task of tasks ?? []) {
      if (!task.assignee || task.conversationId !== conversationId) {
        if (task.live) next.set(task.id, task.live);
        continue;
      }
      const local = chatTaskLiveState(inputs, task.assignee.participantId, task.id);
      const before = seen.current.get(task.id) ?? task.live;
      const since = local.since ?? (before?.state === local.state ? before.since : now);
      next.set(task.id, { state: local.state, since, ...(local.step ? { step: local.step } : {}) });
    }
    seen.current = next;
    return next;
  }, [tasks, conversationId, inputs]);
}
