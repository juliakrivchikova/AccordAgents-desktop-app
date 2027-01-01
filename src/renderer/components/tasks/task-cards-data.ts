import { askedPaperOf, awaitingPapers, type ChatAwaitingItem } from "../../../shared/awaitingItems";
import { isWaitingChoice } from "../../../shared/chatActiveRuns";
import { waitingCommentsOf } from "../../../shared/chatComments";
import { isWaitingMentionApproval } from "../../../shared/mainSessionView";
import { taskBlockOf } from "../../../shared/taskCards";
import { cardTaskFilter } from "../../../shared/taskLive";
import type { TaskPaper } from "../../../shared/taskPapers";
import type { ArtifactSummary, ChatAppToolApproval, ChatMessage, Conversation } from "../../../shared/types";
import { chatAppToolApprovals } from "../chat/chat-app-tool-data";
import { waitingRows, type WaitingRow } from "../comments/waiting-rows-model";

/** A card the assignee of a task waits on the User for. */
export type TaskCard =
  | { kind: "message"; at: string; message: ChatMessage }
  | { kind: "approval"; at: string; approval: ChatAppToolApproval };

/** The cards these members of a task (its assignee, or the members doing
 *  its parts) wait on the User for, oldest first: their choices and mention
 *  questions and their pending requests (questions, permissions), and those
 *  another member raised on their requests on the task (cardTaskFilter), and
 *  every card that blocks the task, whoever raised it. A card raised in
 *  their work on another of their tasks is that task's. */
export function taskCards(conversation: Pick<Conversation, "messages" | "metadata">, participantIds: readonly string[], taskId: string): TaskCard[] {
  const ofTask = cardTaskFilter(conversation);
  const messages: TaskCard[] = conversation.messages
    .filter((message) => message.participantId && (isWaitingChoice(message) || isWaitingMentionApproval(message)) &&
      participantIds.some((id) => ofTask.message(message, id, taskId)))
    .map((message) => ({ kind: "message", at: message.createdAt, message }));
  const approvals: TaskCard[] = chatAppToolApprovals(conversation as Conversation)
    .filter((approval) => approval.status === "pending" &&
      (taskBlockOf(approval)?.taskId === taskId || participantIds.some((id) => ofTask.approval(approval, id, taskId))))
    .map((approval) => ({ kind: "approval", at: approval.createdAt, approval }));
  return [...messages, ...approvals].sort((left, right) => left.at.localeCompare(right.at));
}

/** What a task waits on the User for, as it is shown. */
export interface TaskWaits {
  /** A row for each paper of it with questions, as above the composer of its chat. */
  papers: WaitingRow[];
  cards: TaskCard[];
}

/** The cards of a task (taskCards) with the questions of its papers taken together. `papers`: the task's, by the names they have now; `now`: as their chats have them. */
export function taskWaits(all: readonly TaskCard[], { metadata }: Pick<Conversation, "metadata">, papers: readonly TaskPaper[] = [], now?: ReadonlyMap<string, ArtifactSummary>): TaskWaits {
  const asked = all.flatMap((card): ChatAwaitingItem[] => card.kind === "approval" && askedPaperOf(card.approval)
    ? [{ kind: "approval", id: card.approval.id, askedAt: card.at, approval: card.approval }] : []);
  const asking = awaitingPapers(asked).papers;
  const rows = waitingRows(asking, waitingCommentsOf(metadata), metadata.sentComments ?? [], new Map(papers.map(({ artifactId, name }) => [artifactId, { name, paper: now?.get(artifactId)?.paper }])));
  return {
    // Only the questions hold the task, and the box says since when.
    papers: rows.filter(({ key, open }) => open > 0 && asking.some(({ artifactId }) => artifactId === key)).map((row) => ({ ...row, askedAt: undefined, comments: 0, answers: 0, paper: row.paper && { ...row.paper, conversationId: papers.find(({ artifactId }) => artifactId === row.key)?.conversationId } })),
    cards: all.filter((card) => !asked.some(({ id }) => id === taskCardKey(card)))
  };
}

/** Where Open in chat shows a card: in the session of the member that raised
 *  it (the User, 2026-12-26); the main session's own stand in the main chat. */
export function taskCardMember(card: TaskCard, mainSessionId: string | undefined): string | undefined {
  const id = card.kind === "message" ? card.message.participantId : card.approval.requesterParticipantId;
  return id === mainSessionId ? undefined : id;
}

export function taskCardKey(card: TaskCard): string {
  return card.kind === "message" ? card.message.id : card.approval.id;
}
