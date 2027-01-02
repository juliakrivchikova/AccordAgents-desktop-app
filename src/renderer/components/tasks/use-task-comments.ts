import { useCallback, useEffect, useRef, useState } from "react";

import type { TaskComment, TaskProjectMember, TaskSubscriber } from "../../../shared/tasks";
import type { AttachedInputs } from "../../../shared/types";
import { tasksRequest } from "./use-tasks";

/** A comment of the User's under a task; why it was refused, if it was.
 *  The same draft sent again (its answer was lost) carries the same
 *  requestId, so the server keeps it once and wakes nobody twice. */
export async function postTaskComment(taskId: string, body: string, requestId: string, replyTo?: string, inputs?: AttachedInputs): Promise<string | undefined> {
  const result = await tasksRequest<TaskComment>({ action: "comment", taskId, body, requestId, ...(replyTo ? { replyTo } : {}), ...(inputs ? { inputs } : {}) });
  return result.ok ? undefined : result.error.message;
}

/** The User subscribes a member to a task, or takes one off it. */
export async function setTaskSubscriber(taskId: string, member: Pick<TaskSubscriber, "conversationId" | "participantId">, on: boolean): Promise<string | undefined> {
  const result = await tasksRequest<{ subscribers: TaskSubscriber[] }>({
    action: "subscribe", taskId, on, member: { conversationId: member.conversationId, participantId: member.participantId }
  });
  return result.ok ? undefined : result.error.message;
}

/** The members of a project's chats, who may be subscribed to its tasks:
 *  read when the task view opens and again with `reload` (after a change
 *  of its followers), not on every change of the board, as the server reads
 *  them out of every chat of the project. */
export function useProjectMembers(project: string | undefined): { members: TaskProjectMember[]; reload: () => void } {
  const [state, setState] = useState<{ project?: string; members: TaskProjectMember[] }>({ members: [] });
  const asked = useRef(0);
  const reload = useCallback(() => {
    if (project === undefined) return;
    const seq = ++asked.current;
    void tasksRequest<{ members: TaskProjectMember[] }>({ action: "project-members", project }).then((result) => {
      if (seq === asked.current && result.ok) setState({ project, members: Array.isArray(result.value.members) ? result.value.members : [] });
    });
  }, [project]);
  useEffect(reload, [reload]);
  return { members: state.project === project ? state.members : [], reload };
}

/** Comments older than the ones a read of the task gives, read a page at a
 *  time on request (shownComments joins them); forgotten when another task
 *  opens. */
export function useOlderComments(taskId: string): { older: TaskComment[]; error?: string; loadBefore: (seq: number) => void } {
  const [state, setState] = useState<{ taskId: string; older: TaskComment[]; error?: string }>({ taskId, older: [] });
  const mine = state.taskId === taskId ? state : { taskId, older: [] as TaskComment[] };
  const loadBefore = useCallback((seq: number) => {
    void tasksRequest<{ comments: TaskComment[]; older: boolean }>({ action: "comments", taskId, before: seq }).then((result) => {
      setState((before) => {
        const kept = before.taskId === taskId ? before.older : [];
        if (!result.ok) return { taskId, older: kept, error: result.error.message };
        const bySeq = new Map([...kept, ...result.value.comments].map((comment) => [comment.seq, comment]));
        return { taskId, older: [...bySeq.values()].sort((a, b) => a.seq - b.seq) };
      });
    });
  }, [taskId]);
  return { older: mine.older, ...(mine.error ? { error: mine.error } : {}), loadBefore };
}
