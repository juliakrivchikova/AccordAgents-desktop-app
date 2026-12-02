import { useMemo } from "react";

import { chatTaskWork } from "../../../shared/taskLive";
import type { TaskBoard, TaskLive, TaskSummary } from "../../../shared/tasks";
import type { SessionsMemberActivity } from "../../../shared/mainSessionView";
import type { ChatBackgroundTask, ChatParticipant, Conversation } from "../../../shared/types";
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
  /** What the agent rows read as live and as each member's turn in progress. */
  liveRunIds?: ReadonlySet<string>;
  activity?: SessionsMemberActivity;
  /** Each member's background tasks running now. */
  backgroundTasks?: ReadonlyMap<string, readonly ChatBackgroundTask[]>;
}): ChatPanelTasks {
  const { conversation } = input;
  const list = useTaskList(input.enabled ? { project: conversation.repoPath ?? "", chat: conversation.id } : undefined);
  const memberIds = useMemo(() => new Set(input.participants.map((member) => member.id)), [input.participants]);
  // Read only while the panel shows tasks (it goes over the whole chat), and
  // again only when its messages, cards or runs changed.
  const { enabled, liveRunIds, activity } = input;
  const messages = conversation.messages;
  const approvals = conversation.metadata?.pendingAppToolApprovals;
  const work = useMemo(
    () => enabled ? chatTaskWork({ messages, metadata: { pendingAppToolApprovals: approvals } as Conversation["metadata"] },
      { ...(liveRunIds ? { liveRunIds } : {}), ...(activity ? { activity } : {}) }) : undefined,
    [enabled, messages, approvals, liveRunIds, activity]
  );
  const lives = useChatTaskLives(list.value?.tasks, conversation.id, {
    archived: conversation.metadata?.archived === true,
    memberIds,
    statusById: input.statusById,
    waitingSince: input.waitingSince,
    currentStep: input.currentStep,
    work,
    backgroundTasks: (participantId) => input.backgroundTasks?.get(participantId)?.length ?? 0
  });
  const value = list.value;
  const closedTotal = value
    ? value.board.columns.filter((column) => column.kind === "done").reduce((sum, column) => sum + (value.doneTotals[column.id] ?? 0), 0)
    : 0;
  return { tasks: value?.tasks ?? [], ...(value ? { board: value.board } : {}), closedTotal, lives };
}
