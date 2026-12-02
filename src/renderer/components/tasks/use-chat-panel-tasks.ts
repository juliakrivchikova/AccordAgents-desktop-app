import { useMemo } from "react";

import { workingTaskOf } from "../../../shared/taskLive";
import type { TaskBoard, TaskLive, TaskSummary } from "../../../shared/tasks";
import type { ChatParticipant, Conversation } from "../../../shared/types";
import type { ChatParticipantRosterStatus } from "../chat/chat-roster-status";
import { useChatTaskLives } from "./use-chat-task-lives";
import { useTaskList } from "./use-tasks";

export interface ChatPanelTasks {
  tasks: readonly TaskSummary[];
  board?: TaskBoard;
  /** Closed tasks of the chat in all. */
  closedTotal: number;
  lives: ReadonlyMap<string, TaskLive>;
}

/** The open chat's tasks while its side panel shows them (the members list
 *  or one task), with their assignees' live states as the chat has them. */
export function useChatPanelTasks(input: {
  conversation: Pick<Conversation, "id" | "repoPath" | "metadata" | "messages">;
  enabled: boolean;
  participants: readonly ChatParticipant[];
  statusById: ReadonlyMap<string, ChatParticipantRosterStatus>;
  waitingSince: ReadonlyMap<string, string>;
  currentStep: (participantId: string) => string | undefined;
}): ChatPanelTasks {
  const { conversation } = input;
  const list = useTaskList(input.enabled ? { project: conversation.repoPath ?? "", chat: conversation.id } : undefined);
  const memberIds = useMemo(() => new Set(input.participants.map((member) => member.id)), [input.participants]);
  const workingTask = useMemo(() => {
    const found = new Map<string, string | undefined>();
    return (participantId: string): string | undefined => {
      if (!found.has(participantId)) found.set(participantId, workingTaskOf(conversation.messages, participantId));
      return found.get(participantId);
    };
  }, [conversation.messages]);
  const lives = useChatTaskLives(list.value?.tasks, conversation.id, {
    archived: conversation.metadata?.archived === true,
    memberIds,
    statusById: input.statusById,
    waitingSince: input.waitingSince,
    currentStep: input.currentStep,
    workingTask
  });
  const value = list.value;
  const closedTotal = value
    ? value.board.columns.filter((column) => column.kind === "done").reduce((sum, column) => sum + (value.doneTotals[column.id] ?? 0), 0)
    : 0;
  return { tasks: value?.tasks ?? [], ...(value ? { board: value.board } : {}), closedTotal, lives };
}
