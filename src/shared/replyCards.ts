import { accordLaunchCardForMessage } from "./accordLaunchCard";
import { isEmptyFinishedReply } from "./turnContinues";
import { APP_CHAT_ASK_USER_TOOL } from "./appMcpToolContracts/toolNames";
import type { ChatAgentActivityEvent, ChatAppToolApproval, ChatMessage, Conversation } from "./types";
import { chatViewFor, mainSessionParticipantId } from "./mainSession";
import { isMainSessionDelegationRosterCard } from "./mainSessionView";
import { usedApprovalInTimeline } from "./usedCardView";
import { CLAUDE_ASK_USER_QUESTION_TOOL } from "./userQuestions";

/**
 * A card a member's turn asked and the User has answered stays inside that
 * turn, where it was asked, and the turn's work goes on under it, as Claude
 * Code keeps an answered question in the turn's history (the User,
 * 2026-12-13: «почему отвеченные карточки внизу таймлайна?»). Only a card no
 * longer asking is placed so: one still asking is pinned above the composer
 * (chatAwaitingItems).
 *
 * A placed card goes into its reply as one more step of it (replyCardEvent):
 * a step that stands alone, after the step it was asked in (for Claude Code,
 * its AskUserQuestion), so every drawing of a reply's words and steps, live
 * or finished, desktop or phone, puts it where it came; the view draws the
 * card itself in that step's place.
 */

const REPLY_CARD_EVENT_PREFIX = "reply-card:";

/** Whether a reply's step is a card placed in it (replyCardEvents). */
export function isReplyCardEvent(event: Pick<ChatAgentActivityEvent, "id">): boolean {
  return event.id.startsWith(REPLY_CARD_EVENT_PREFIX);
}

/** The card a placed step stands for. */
export function replyCardApprovalId(event: Pick<ChatAgentActivityEvent, "id">): string | undefined {
  return isReplyCardEvent(event) ? event.id.slice(REPLY_CARD_EVENT_PREFIX.length) : undefined;
}


/**
 * The answered cards each reply asked, by the reply's id, and the cards no
 * reply here holds (they stay rows of their own, as before). A card belongs
 * to the reply of its member whose run asked it; of the parts one turn was
 * split into (turnContinues), to the newest part begun when it was asked.
 */
export function chatReplyCardPlacement(
  messages: readonly ChatMessage[],
  approvals: readonly ChatAppToolApproval[]
): { byMessageId: Map<string, ChatAppToolApproval[]>; unplaced: ChatAppToolApproval[] } {
  const byRun = new Map<string, ChatMessage[]>();
  for (const message of messages) {
    const runId = message.role === "participant" ? message.metadata?.runId : undefined;
    if (!runId || !message.participantId) continue;
    // A reply drawn as no row of its own (empty) or as a launch card draws no
    // cards: its turn's other part takes them, else they stay rows.
    if (isEmptyFinishedReply(message) || accordLaunchCardForMessage(message)) continue;
    const parts = byRun.get(runId);
    if (parts) parts.push(message);
    else byRun.set(runId, [message]);
  }
  const byMessageId = new Map<string, ChatAppToolApproval[]>();
  const unplaced: ChatAppToolApproval[] = [];
  for (const approval of approvals) {
    const runId = approval.resumeContext?.runId;
    const parts = runId ? byRun.get(runId)?.filter((message) => message.participantId === approval.requesterParticipantId) : undefined;
    if (approval.status === "pending" || !parts || parts.length === 0) {
      unplaced.push(approval);
      continue;
    }
    const sorted = [...parts].sort((left, right) => left.createdAt.localeCompare(right.createdAt));
    const begun = sorted.filter((message) => message.createdAt <= approval.createdAt);
    const owner = begun[begun.length - 1] ?? sorted[0]!;
    const cards = byMessageId.get(owner.id);
    if (cards) cards.push(approval);
    else byMessageId.set(owner.id, [approval]);
  }
  for (const cards of byMessageId.values()) {
    cards.sort((left, right) => left.createdAt.localeCompare(right.createdAt));
  }
  return { byMessageId, unplaced };
}

/** A step that asks the User (Claude Code's AskUserQuestion, the app's
 *  ask-user tool): its answered card stands for it. */
export function isQuestionStep(event: Pick<ChatAgentActivityEvent, "kind" | "label">): boolean {
  return event.kind === "tool" && (event.label === CLAUDE_ASK_USER_QUESTION_TOOL || event.label.endsWith(` - ${APP_CHAT_ASK_USER_TOOL} (MCP)`));
}

/**
 * Without each block made only of question steps right before the card that
 * answers them: the card stands for that step, as Claude Code shows a
 * question once (the User, 2026-12-14). A block with other steps keeps its
 * line.
 */
export function withoutQuestionBlocks<T>(items: T[], stepsOf: (item: T) => readonly ChatAgentActivityEvent[] | undefined, isCard: (item: T) => boolean): T[] {
  return items.filter((item, index) => {
    const steps = stepsOf(item);
    const next = items[index + 1];
    return !(steps && steps.length > 0 && steps.every(isQuestionStep) && next !== undefined && isCard(next));
  });
}

const placementCache = new WeakMap<readonly ChatMessage[], { approvals: readonly unknown[]; byMessageId: Map<string, ChatAppToolApproval[]> }>();

/** The answered cards one reply holds, for a server that makes a chat's rows
 *  one by one: the cards the computer's timeline draws (usedApprovalInTimeline,
 *  and in the sessions view not the main session's own member additions), placed
 *  as it places them (chatReplyCardPlacement), once per list of messages. */
export function replyCardsOfMessage(conversation: Pick<Conversation, "messages" | "metadata">, messageId: string): ChatAppToolApproval[] | undefined {
  const approvals = conversation.metadata.pendingAppToolApprovals;
  if (!Array.isArray(approvals) || approvals.length === 0) return undefined;
  let cached = placementCache.get(conversation.messages);
  if (!cached || cached.approvals !== approvals) {
    const mainId = chatViewFor(conversation.metadata) === "sessions" ? mainSessionParticipantId(conversation.metadata) : undefined;
    const shown = (approvals as ChatAppToolApproval[]).filter((approval) =>
      usedApprovalInTimeline(approval) && !(mainId && isMainSessionDelegationRosterCard(approval, mainId)));
    cached = { approvals, byMessageId: chatReplyCardPlacement(conversation.messages, shown).byMessageId };
    placementCache.set(conversation.messages, cached);
  }
  return cached.byMessageId.get(messageId);
}

/**
 * A reply's steps with its placed cards among them: each card a step right
 * after the newest step made by the time it was asked (where the reply's
 * text stood then), or at the very start when it came before any.
 */
export function withReplyCardEvents(
  events: readonly ChatAgentActivityEvent[],
  cards: readonly ChatAppToolApproval[] | undefined
): ChatAgentActivityEvent[] {
  if (!cards || cards.length === 0) return events as ChatAgentActivityEvent[];
  const placed = cards.map((card): ChatAgentActivityEvent => {
    let anchor: ChatAgentActivityEvent | undefined;
    for (const event of events) {
      if (event.createdAt > card.createdAt) continue;
      if (!anchor || event.createdAt > anchor.createdAt || (event.createdAt === anchor.createdAt && event.sequence > anchor.sequence)) {
        anchor = event;
      }
    }
    // Where the turn had come when it asked (recorded with the card), else
    // right after the newest step made before it.
    const recorded = recordedPositionHolds(card, events);
    const sequence = recorded ? card.afterActivitySequence : anchor?.sequence;
    return {
      id: `${REPLY_CARD_EVENT_PREFIX}${card.id}`,
      // After its step; before the next one, whose sequence is higher.
      sequence: sequence !== undefined ? sequence + 0.5 : -0.5,
      kind: "approval",
      label: card.toolName,
      createdAt: card.createdAt,
      status: "completed",
      // After the words written before it, not only those before its step.
      afterContentLength: (recorded ? card.afterContentLength : undefined) ?? anchor?.afterContentLength ?? 0
    };
  });
  return [...events, ...placed];
}

/** Whether where a card says its turn stood still holds for the reply's steps:
 *  its step is there, made before it, and no step made after it stood before
 *  its words. A retry starts the reply again, and a card the failed attempt
 *  asked is placed by its time instead. */
function recordedPositionHolds(card: ChatAppToolApproval, events: readonly ChatAgentActivityEvent[]): boolean {
  const sequence = card.afterActivitySequence;
  if (sequence === undefined) return false;
  if (sequence > 0) {
    const step = events.find((event) => event.sequence === sequence);
    if (!step || step.createdAt > card.createdAt) return false;
  }
  const words = card.afterContentLength ?? 0;
  return !events.some((event) => event.createdAt > card.createdAt && (event.afterContentLength ?? 0) < words);
}
