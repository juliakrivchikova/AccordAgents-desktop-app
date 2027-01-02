import { askedPaperOf, askedSignatureOf, awaitingPapers, type ChatAwaitingItem } from "../../../shared/awaitingItems";
import { isWaitingChoice } from "../../../shared/chatActiveRuns";
import { waitingCommentsOf } from "../../../shared/chatComments";
import { isWaitingMentionApproval } from "../../../shared/mainSessionView";
import { taskBlockOf } from "../../../shared/taskCards";
import { cardTaskFilter } from "../../../shared/taskLive";
import type { TaskPaper } from "../../../shared/taskPapers";
import type { TaskMember } from "../../../shared/tasks";
import type { ArtifactSummary, ChatAppToolApproval, ChatMessage, Conversation } from "../../../shared/types";
import { chatAppToolApprovals } from "../chat/chat-app-tool-data";
import { waitingRows, type WaitingRow } from "../comments/waiting-rows-model";

/** A card the assignee of a task waits on the User for. `holds`: whose work on the task, first the one it stands under: the member that raised it, or the one that asked that member. */
export type TaskCard = { at: string; holds: readonly string[] } & (
  | { kind: "message"; message: ChatMessage }
  | { kind: "approval"; approval: ChatAppToolApproval }
);

/** The cards these members of a task (its assignee, or the members doing
 *  its parts) wait on the User for, oldest first: their choices and mention
 *  questions and their pending requests (questions, permissions), and those
 *  another member raised on their requests on the task (cardTaskFilter), and
 *  every card that blocks the task, whoever raised it. A card raised in
 *  their work on another of their tasks is that task's. */
export function taskCards(conversation: Pick<Conversation, "messages" | "metadata">, participantIds: readonly string[], taskId: string): TaskCard[] {
  const ofTask = cardTaskFilter(conversation);
  const heldBy = (raisedBy: string | undefined, isHeld: (id: string) => boolean): string[] =>
    participantIds.filter(isHeld).sort((left, right) => Number(right === raisedBy) - Number(left === raisedBy));
  const messages = conversation.messages.flatMap((message): TaskCard[] => {
    if (!message.participantId || !(isWaitingChoice(message) || isWaitingMentionApproval(message))) return [];
    const holds = heldBy(message.participantId, (id) => ofTask.message(message, id, taskId));
    return holds.length ? [{ kind: "message", at: message.createdAt, holds, message }] : [];
  });
  const approvals = chatAppToolApprovals(conversation as Conversation).flatMap((approval): TaskCard[] => {
    if (approval.status !== "pending") return [];
    const block = taskBlockOf(approval);
    const holds = block?.taskId === taskId ? [block.participantId] : heldBy(approval.requesterParticipantId, (id) => ofTask.approval(approval, id, taskId));
    return holds.length ? [{ kind: "approval", at: approval.createdAt, holds, approval }] : [];
  });
  return [...messages, ...approvals].sort((left, right) => left.at.localeCompare(right.at));
}

/** Of a task's cards those that stand under one who works on it: a member's own, and under its assignee, or the lead of a split task, what holds none of the members. */
export function cardsUnder(cards: readonly TaskCard[], members: readonly Pick<TaskMember, "participantId">[] | undefined, participantId: string): TaskCard[] {
  const isMember = (id: string): boolean => Boolean(members?.some((member) => member.participantId === id));
  return cards.filter(({ holds: [first] }) => (isMember(participantId) ? first === participantId : !isMember(first!)));
}

/** What a task waits on the User for, as it is shown. */
export interface TaskWaits {
  /** A row for each paper of it that holds it: with questions, as above the composer of its chat, or waiting for her signature, which she gives in the paper. */
  papers: WaitingRow[];
  cards: TaskCard[];
}

/** The cards of a task (taskCards) with what its papers wait for taken together. `papers`: the task's, by the names they have now; `now`: as their chats have them;
 *  `others`: its cards that stand under somebody else. What is answered in a paper that asks there too is not told apart: it says only what it asks here. */
export function taskWaits(
  all: readonly TaskCard[], { metadata }: Pick<Conversation, "metadata">, papers: readonly TaskPaper[] = [], now?: ReadonlyMap<string, ArtifactSummary>, others: readonly TaskCard[] = []
): TaskWaits {
  const asked = all.flatMap((card): ChatAwaitingItem[] => card.kind === "approval" && askedPaperOf(card.approval)
    ? [{ kind: "approval", id: card.approval.id, askedAt: card.at, approval: card.approval }] : []);
  const asking = awaitingPapers(asked).papers;
  const signs = all.flatMap((card) => (card.kind === "approval" ? askedSignatureOf(card.approval) ?? [] : []));
  const attached = (artifactId: string): TaskPaper | undefined => papers.find((paper) => paper.artifactId === artifactId);
  const shared = new Set(others.flatMap((card) => (card.kind === "approval" ? askedPaperOf(card.approval)?.artifactId ?? [] : [])));
  const batch = waitingCommentsOf(metadata).filter(({ place }) => !("artifactId" in place) || !shared.has(place.artifactId));
  const rows = waitingRows(asking, batch, metadata.sentComments ?? [], new Map(papers.map(({ artifactId, name }) => [artifactId, { name, paper: shared.has(artifactId) ? undefined : now?.get(artifactId)?.paper }])));
  // Only the questions hold the task, and the box says since when.
  const asks = rows.filter(({ key, open }) => open > 0 && asking.some(({ artifactId }) => artifactId === key))
    .map((row) => ({ ...row, askedAt: undefined, comments: 0, answers: 0, paper: row.paper && { ...row.paper, conversationId: attached(row.key)?.conversationId } }));
  return {
    papers: [
      ...asks,
      ...signs.filter(({ artifactId }) => !asks.some(({ key }) => key === artifactId)).map(({ artifactId, name, conversationId }): WaitingRow => ({
        key: artifactId, open: 0, answered: 0, comments: 0, answers: 0, signs: true,
        paper: { artifactId, name: attached(artifactId)?.name ?? name, conversationId: attached(artifactId)?.conversationId ?? conversationId }
      }))
    ],
    cards: all.filter((card) => card.kind === "message" || !(askedPaperOf(card.approval) ?? askedSignatureOf(card.approval)))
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
