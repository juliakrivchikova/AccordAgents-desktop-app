import { useMemo, useRef } from "react";

import { backgroundLive, backgroundOnTask, memberLiveKey, teamTaskLive, waitingOnTask, waitsForOnTask, turnOnTask, partAtWork, taskAtWork, type ChatTaskWork } from "../../../shared/taskLive";
import type { TaskLive, TaskSummary } from "../../../shared/tasks";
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
  /** Which of its tasks each member's turn and cards belong to. */
  work?: ChatTaskWork;
  /** Each member's background tasks running now (its agent row's). */
  backgroundTasks?: (participantId: string) => ReadonlyArray<{ label: string; messageId?: string }>;
}

/** A turn of the member runs (its background tasks alone are not one). */
const TURN: ReadonlySet<ChatParticipantRosterStatus> = new Set(["running", "compacting", "pending"]);

type LocalLive = Pick<TaskLive, "state" | "step" | "backgroundTasks" | "backgroundLabels" | "waitsFor"> & { since?: string };

/** How a task's assignee is doing in the open chat: the same states the
 *  server keeps (shared/taskLive.ts, written by this computer a second
 *  later), read from what this window shows now, so the task's status and
 *  its agent's row never disagree. */
export function chatTaskLiveState(inputs: ChatTaskLiveInputs, participantId: string, taskId?: string, atWork = true): LocalLive {
  if (inputs.archived) return { state: "archived" };
  if (!inputs.memberIds.has(participantId)) return { state: "removed" };
  const { work } = inputs;
  // On a task, its own cards (a card of another of its tasks does not hold
  // it up; one it left here still does while the member works on another).
  const onTask = work && taskId ? waitingOnTask(work, participantId, taskId, atWork) : inputs.waitingSince.get(participantId);
  if (onTask !== undefined) return { state: "waiting", ...(onTask ? { since: onTask } : {}) };
  const status = inputs.statusById.get(participantId);
  const turn = status !== undefined && TURN.has(status);
  const all = inputs.backgroundTasks?.(participantId) ?? [];
  // Those its turn on this task started, and those of no task.
  const background = taskId ? backgroundOnTask(work, all, taskId) : all;
  // At work on this task: its turn is the task's, or of no task while the
  // task is the one it has at work (turnOnTask).
  if (turn && (!taskId || turnOnTask(work, participantId, taskId, atWork))) {
    const step = inputs.currentStep(participantId);
    return { state: "running", ...(step ? { step } : {}), ...backgroundLive(background) };
  }
  // Its turn on the task ended waiting on members it asked.
  const waitsFor = work && taskId ? waitsForOnTask(work, participantId, taskId) : [];
  if (waitsFor.length) return { state: "idle", waitsFor: [...waitsFor] };
  // Only its CLI's background tasks run on it (the User, 2026-12-02: not Running).
  if (background.length > 0) return { state: "background", ...backgroundLive(background) };
  return { state: "idle" };
}

/** The open chat's tasks' live states, by task id, and for a task split
 *  among members each member's under memberLiveKey (the task's own is
 *  theirs together, teamTaskLive). A state keeps the time it began while it
 *  lasts (the server's, else when this window first saw it). */
export function useChatTaskLives(tasks: readonly TaskSummary[] | undefined, conversationId: string, inputs: ChatTaskLiveInputs): ReadonlyMap<string, TaskLive> {
  const seen = useRef(new Map<string, TaskLive>());
  return useMemo(() => {
    const next = new Map<string, TaskLive>();
    const now = new Date().toISOString();
    // One member's state on one task as this window reads it, kept under key.
    const resolve = (key: string, participantId: string, taskId: string, server: TaskLive | undefined, atWork: boolean): TaskLive => {
      const local = chatTaskLiveState(inputs, participantId, taskId, atWork);
      // Its background work stopped without finishing (TaskSync, on the
      // server): until its member works on the task again or it moves.
      if (local.state === "idle" && !local.waitsFor?.length && server?.state === "background-stopped") return server;
      const before = seen.current.get(key) ?? server;
      const since = local.since ?? (before?.state === local.state ? before.since : now);
      // A step this window has not seen (it opened while the step was
      // running): the one the server has, as the board shows it.
      const step = local.step ?? (local.state === "running" && server?.state === "running" ? server.step : undefined);
      return {
        state: local.state, since, ...(step ? { step } : {}),
        ...(local.backgroundTasks ? { backgroundTasks: local.backgroundTasks } : {}), ...(local.backgroundLabels ? { backgroundLabels: local.backgroundLabels } : {}),
        ...(local.waitsFor?.length ? { waitsFor: local.waitsFor } : {})
      };
    };
    for (const task of tasks ?? []) {
      const here = Boolean(task.assignee) && task.conversationId === conversationId;
      if (task.members?.length) {
        const states: TaskLive[] = [];
        for (const member of task.members) {
          const key = memberLiveKey(task.id, member.participantId);
          const live = here ? resolve(key, member.participantId, task.id, member.live, partAtWork(member)) : member.live;
          if (!live) continue;
          next.set(key, live);
          states.push(live);
        }
        const team = here ? teamTaskLive(states) : task.live;
        const before = seen.current.get(task.id);
        // It keeps the time it began while it lasts.
        const kept = team && before?.state === team.state ? { ...team, since: before.since } : team;
        if (kept) next.set(task.id, kept);
        continue;
      }
      if (!here) {
        if (task.live) next.set(task.id, task.live);
        continue;
      }
      next.set(task.id, resolve(task.id, task.assignee!.participantId, task.id, task.live, taskAtWork(task)));
    }
    seen.current = next;
    return next;
  }, [tasks, conversationId, inputs]);
}
