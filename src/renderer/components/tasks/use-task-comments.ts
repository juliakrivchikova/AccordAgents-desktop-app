import { useCallback, useState } from "react";

import type { TaskComment, TaskProjectMember, TaskSubscriber } from "../../../shared/tasks";
import { tasksRequest, useTasksRead } from "./use-tasks";

/** A comment of the User's under a task; why it was refused, if it was. */
export async function postTaskComment(taskId: string, body: string, replyTo?: string): Promise<string | undefined> {
  const result = await tasksRequest<TaskComment>({ action: "comment", taskId, body, requestId: crypto.randomUUID(), ...(replyTo ? { replyTo } : {}) });
  return result.ok ? undefined : result.error.message;
}

/** The User subscribes a member to a task, or takes one off it. */
export async function setTaskSubscriber(taskId: string, member: Pick<TaskSubscriber, "conversationId" | "participantId">, on: boolean): Promise<string | undefined> {
  const result = await tasksRequest<{ subscribers: TaskSubscriber[] }>({
    action: "subscribe", taskId, on, member: { conversationId: member.conversationId, participantId: member.participantId }
  });
  return result.ok ? undefined : result.error.message;
}

/** The members of a project's chats, who may be subscribed to its tasks. */
export function useProjectMembers(project: string | undefined): TaskProjectMember[] {
  const { value } = useTasksRead<{ members: TaskProjectMember[] }>(
    project === undefined ? undefined : `members:${project}`,
    () => tasksRequest<{ members: TaskProjectMember[] }>({ action: "project-members", project: project! })
  );
  return value?.members ?? [];
}

/** Comments older than the ones a read of the task gives, read a page at a
 *  time on request; forgotten when another task opens. */
export function useOlderComments(taskId: string): { older: TaskComment[]; more: boolean | undefined; error?: string; loadBefore: (seq: number) => void } {
  const [state, setState] = useState<{ taskId: string; older: TaskComment[]; more?: boolean; error?: string }>({ taskId, older: [] });
  const mine = state.taskId === taskId ? state : { taskId, older: [] as TaskComment[] };
  const loadBefore = useCallback((seq: number) => {
    void tasksRequest<{ comments: TaskComment[]; older: boolean }>({ action: "comments", taskId, before: seq }).then((result) => {
      setState((before) => {
        const kept = before.taskId === taskId ? before.older : [];
        return result.ok
          ? { taskId, older: [...result.value.comments, ...kept], more: result.value.older }
          : { taskId, older: kept, error: result.error.message };
      });
    });
  }, [taskId]);
  return { older: mine.older, more: mine.more, ...(mine.error ? { error: mine.error } : {}), loadBefore };
}
