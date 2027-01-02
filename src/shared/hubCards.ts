/**
 * Cards a member waits on, as the User's server holds them (agreement Д9):
 * what the device a member runs on raises for each thing the User must
 * answer for that member, what an answer from any device says, and what the
 * member's device says came of it when it settles the card. Shared by the
 * devices and the server; nothing here imports Node. (What the phone shows
 * of a card is mobileControlCards.)
 *
 * Card ids are stable, so raising the same thing again is the same card: an
 * app-tool approval's card is the approval's id; a member's choice is
 * `choice:<message id>`; a member's mentions waiting for approval are
 * `mention:<message id>`.
 */

import { attachedFiles, storedAttached } from "./attached";
import { APP_PARTICIPANTS_REQUEST_CHANGE_TOOL, APP_ROSTER_REQUEST_CHANGE_TOOL } from "./appMcpToolContracts/toolNames";
import { isPhoneConfirmation, type HubCard, type HubCardKind } from "./hubOps";
import { approvalHasCard } from "./mobileControlCards";
import { USER_QUESTION_ANSWER_MAX_CHARS, USER_QUESTION_ID_MAX_CHARS, USER_QUESTION_LABEL_MAX_CHARS } from "./userQuestions";
import { asRecord, stableJson } from "./stableJson";
import { MAX_SIGN_IN_RETURN_LENGTH } from "./connectorSignIn";
import { URGENT_ALERT_SERVER_WRITER } from "./urgentAlerts";
import type {
  Attached,
  ChatAttachment,
  ChatAppToolApproval,
  ChatAppToolApprovalRequest,
  ChatAppToolApprovalScope,
  ChatApprovalAnsweredBy,
  ChatCardRefusal,
  ChatClaudePlanDecision,
  ChatMessage,
  ChatPendingChoice,
  ChatPendingMention,
  ChatUserQuestionAnswers,
  PhoneConfirmation,
  Conversation
} from "./types";

/** A card the User's server holds itself: one that blocks a task
 *  (taskCards.ts). No device raises it, applies its answer or settles it. */
export function isServerCard(card: Pick<HubCard, "raisedBy">): boolean {
  return card.raisedBy === URGENT_ALERT_SERVER_WRITER;
}

export function choiceCardId(messageId: string): string {
  return `choice:${messageId}`;
}

export function mentionCardId(messageId: string): string {
  return `mention:${messageId}`;
}

/** An answer the member's device could not apply, kept on the card it asked
 *  again so the device that sent it can say why (the phone matches its own
 *  operation id). */
export type HubCardRefusal = ChatCardRefusal;

/** A permission or roster card: the approval the desktop card is built from. */
export interface HubApprovalCardPayload {
  approval: ChatAppToolApproval;
  refusals?: HubCardRefusal[];
}

/** A member's choice: the choice as its message holds it (refusals included). */
export interface HubChoiceCardPayload {
  choice: ChatPendingChoice;
  sourceMessageId: string;
}

/** Mentions in a member's message waiting for the User's approval. */
export interface HubMentionCardPayload {
  mentions: ChatPendingMention[];
  sourceMessageId: string;
  continuationRequested?: boolean;
  refusals?: HubCardRefusal[];
}

/** The User's answer to a permission or roster card. `auto` is the member's
 *  own device saying its member's policy allowed it (no User answer). */
export interface HubApprovalCardAnswer {
  approve: boolean;
  scope?: ChatAppToolApprovalScope;
  codexDecisionId?: string;
  draftOverride?: ChatAppToolApprovalRequest;
  /** Claude Code's plan approval: the row she picked (the CLI's own value)
   *  and her words for "No, keep planning". */
  planDecision?: ChatClaudePlanDecision;
  /** A question card: her answers, by question id (checked against its
   *  questions by the member's device). */
  questionAnswers?: ChatUserQuestionAnswers;
  /** A question card declined because the User wrote to its member instead
   *  (that message). */
  declinedByMessageId?: string;
  auto?: boolean;
  /** The chat's main session answered, not the User
   *  (app_chat_answer_approval): the server takes it only from the device
   *  that main session runs on. */
  answeredBy?: ChatApprovalAnsweredBy;
  /** A connector sign-in finished away from the member's computer: the
   *  address the browser was sent back to (checked against the card's
   *  sign-in by the member's device). */
  signInCallbackUrl?: string;
  /** A task's card that lets locked text of a paper change, answered on her
   *  phone (src/shared/taskPapers.ts): the server checks it. */
  confirmation?: PhoneConfirmation;
}

export interface HubChoiceCardAnswer {
  selectedOptionId?: string;
  customAnswer?: string;
  note?: string;
  attached?: Attached;
  cancel?: boolean;
}

export interface HubMentionCardAnswer {
  approve: boolean;
  targetParticipantIds: string[];
  continueRequester?: boolean;
}

/**
 * What came of a card, as its device settles it:
 * - `applied`: the answer was applied;
 * - `closed`: the card went without the answer being applied (the turn it
 *   waited in ended, a newer turn superseded it, it was withdrawn);
 * - `refused`: the answer was not applied, the card is asked again;
 * - `uncertain`: the answer reached the point of no return before this
 *   device could confirm it (it stopped meanwhile); it is not repeated.
 * The final state of what it asked travels with it, for the devices that show it.
 */
export interface HubCardOutcome {
  result: "applied" | "closed" | "refused" | "uncertain";
  reason?: string;
  /** The answer it refused (its operation id on the server), when known. */
  answerOpId?: string;
  approval?: ChatAppToolApproval;
  choice?: ChatPendingChoice;
  mentions?: ChatPendingMention[];
  /** Closed with no answer (a choice that expired): only while nobody
   *  answered it. The server refuses it for an answered card, so an answer
   *  that crossed the closing is applied instead (HUB_CARD_ANSWERED_FIRST). */
  unanswered?: boolean;
}

/** The server's refusal of an `unanswered` settle: the User answered first. */
export const HUB_CARD_ANSWERED_FIRST = "The User answered this card before it closed.";

/** A card a device holds for one of its own members, as it raises it. */
export interface WantedHubCard {
  cardId: string;
  conversationId: string;
  cardKind: HubCardKind;
  /** The member it waits on (a card always names one). */
  participantId: string;
  messageId?: string;
  card: Record<string, unknown>;
  /** What it shows, to tell a change while it waits. */
  digest: string;
  /** The member's device decided it itself (an approval its member's policy
   *  allowed): it answers it at once. */
  selfAnswer?: HubApprovalCardAnswer;
  /** Answered already (a roster change the User approved, waiting to be
   *  made): its card is kept open until it is made, never raised again as
   *  a question. */
  keepOnly?: boolean;
}

/** Fields only one device keeps on an approval (the desktop's view of a
 *  machine's card): never part of what a card shows. */
const LOCAL_APPROVAL_KEYS = ["machineDecisionPending", "machineDecisionReceiptId", "machineAppliedDecisionId", "rosterChangeSettledAt", "cardRefusals", "questionUndeliveredAt"] as const;

export function approvalForCard(approval: ChatAppToolApproval): ChatAppToolApproval {
  const copy = { ...approval } as Record<string, unknown>;
  for (const key of LOCAL_APPROVAL_KEYS) delete copy[key];
  return copy as unknown as ChatAppToolApproval;
}

/** What a card shows, to tell a change while it waits: the same for the
 *  card a device raises and the one the server holds. A decided approval's
 *  waiting state is not a change of what it asks. */
export function hubCardDigest(cardKind: HubCardKind, card: Record<string, unknown>): string {
  if (cardKind === "permission" || cardKind === "roster") {
    const payload = card as unknown as HubApprovalCardPayload;
    if (payload.approval && typeof payload.approval === "object") {
      return stableJson({ ...payload, approval: { ...approvalForCard(payload.approval), status: "pending", updatedAt: "" } });
    }
  }
  return stableJson(card);
}

/** A change to who is in the chat: its card is a roster card. */
export function isRosterApproval(approval: Pick<ChatAppToolApproval, "toolName">): boolean {
  return approval.toolName === APP_PARTICIPANTS_REQUEST_CHANGE_TOOL || approval.toolName === APP_ROSTER_REQUEST_CHANGE_TOOL;
}

export function approvalCardKind(approval: Pick<ChatAppToolApproval, "toolName">): HubCardKind {
  return isRosterApproval(approval) ? "roster" : "permission";
}

/** The pending mentions of a message, when it waits on the User for them. */
export function pendingMentionsOf(message: ChatMessage): ChatPendingMention[] {
  const mentions = Array.isArray(message.metadata?.pendingMentions) ? message.metadata!.pendingMentions! : [];
  return mentions.filter((mention) => mention && mention.status === "pending");
}

/**
 * Every card the chat holds for members whose device this is: its pending
 * approvals (and approved roster changes not made yet), the choices its
 * members asked, and their mentions waiting for approval. `owns` says which
 * are this device's; a card names its member only while it is one of the
 * chat's members.
 */
export function wantedHubCards(
  conversation: Conversation,
  owns: { approval(approval: ChatAppToolApproval): boolean; message(message: ChatMessage): boolean }
): WantedHubCard[] {
  const members = new Set((Array.isArray(conversation.metadata?.participants) ? conversation.metadata.participants : [])
    .map((participant) => (participant as { id?: unknown })?.id).filter((id): id is string => typeof id === "string"));
  const cards: WantedHubCard[] = [];
  const approvals = Array.isArray(conversation.metadata?.pendingAppToolApprovals) ? conversation.metadata.pendingAppToolApprovals as ChatAppToolApproval[] : [];
  for (const approval of approvals) {
    if (!approval || typeof approval.id !== "string" || !approvalHasCard(approval) || !owns.approval(approval)) continue;
    // A decided roster change keeps its card until it is made, even if its
    // member left meanwhile: settling it now would say it was made.
    const queued = typeof approval.memberRemovalQueuedAt === "string" || typeof approval.memberAdditionQueuedAt === "string";
    if (!members.has(approval.requesterParticipantId) && !queued) continue;
    const payload: HubApprovalCardPayload = {
      approval: approvalForCard(approval),
      ...(approval.cardRefusals?.length ? { refusals: approval.cardRefusals } : {})
    };
    // Decided here without a card (its member's policy allowed it): what the
    // User sees is that it waits to be applied, never a question.
    const selfAnswer = approval.status === "auto-applied" ? { approve: true, auto: true } : undefined;
    const cardKind = approvalCardKind(approval);
    cards.push({
      cardId: approval.id, conversationId: conversation.id, cardKind, participantId: approval.requesterParticipantId,
      card: payload as unknown as Record<string, unknown>,
      digest: hubCardDigest(cardKind, payload as unknown as Record<string, unknown>),
      ...(selfAnswer ? { selfAnswer } : {}),
      ...(approval.status === "approved" ? { keepOnly: true } : {})
    });
  }
  for (const message of conversation.messages) {
    if (message.role !== "participant" || !message.participantId || !members.has(message.participantId)) continue;
    const choice = message.metadata?.pendingChoice;
    if (choice && choice.status === "pending" && owns.message(message)) {
      const payload: HubChoiceCardPayload = { choice, sourceMessageId: message.id };
      cards.push({
        cardId: choiceCardId(message.id), conversationId: conversation.id, cardKind: "choice", participantId: message.participantId, messageId: message.id,
        card: payload as unknown as Record<string, unknown>, digest: hubCardDigest("choice", payload as unknown as Record<string, unknown>)
      });
    }
    const mentions = pendingMentionsOf(message);
    if (mentions.length > 0 && owns.message(message)) {
      const refusals = message.metadata?.mentionCardRefusals;
      const payload: HubMentionCardPayload = {
        mentions, sourceMessageId: message.id,
        ...(message.metadata?.requesterContinuationRequested ? { continuationRequested: true } : {}),
        ...(Array.isArray(refusals) && refusals.length ? { refusals } : {})
      };
      cards.push({
        cardId: mentionCardId(message.id), conversationId: conversation.id, cardKind: "mention", participantId: message.participantId, messageId: message.id,
        card: payload as unknown as Record<string, unknown>, digest: hubCardDigest("mention", payload as unknown as Record<string, unknown>)
      });
    }
  }
  return cards;
}

/** What a resolved card's device says came of it, from what the chat holds
 *  now; `closed` when it holds nothing of it any more. */
export function hubCardOutcomeFrom(conversation: Conversation | undefined, cardId: string, result: HubCardOutcome["result"] = "applied"): HubCardOutcome {
  if (!conversation) return { result: "closed", reason: "The chat is gone." };
  if (cardId.startsWith("choice:") || cardId.startsWith("mention:")) {
    const messageId = cardId.slice(cardId.indexOf(":") + 1);
    const message = conversation.messages.find((item) => item.id === messageId);
    if (!message) return { result: "closed", reason: "The message that asked it is gone." };
    if (cardId.startsWith("choice:")) {
      const choice = message.metadata?.pendingChoice;
      if (!choice) return { result: "closed" };
      const { refusals: _refusals, ...shown } = choice;
      // Closed unanswered: the server keeps an answer given first (one the
      // archive closed too). A card of a member that left is closed whatever
      // it holds: nobody takes it.
      const expired = result === "closed" && choice.status === "cancelled" && Boolean(choice.expiredAt) && !choice.memberGoneAt;
      return { result, choice: shown, ...(expired ? { unanswered: true } : {}) };
    }
    return { result, mentions: Array.isArray(message.metadata?.pendingMentions) ? message.metadata!.pendingMentions! : [] };
  }
  const approvals = Array.isArray(conversation.metadata?.pendingAppToolApprovals) ? conversation.metadata.pendingAppToolApprovals as ChatAppToolApproval[] : [];
  const approval = approvals.find((item) => item?.id === cardId);
  if (!approval) return { result: "closed", reason: "The request is gone." };
  return { result, approval: approvalForCard(approval) };
}

export function isHubApprovalCardAnswer(value: unknown): value is HubApprovalCardAnswer {
  const answer = value as Partial<HubApprovalCardAnswer> | undefined;
  return Boolean(answer) && typeof answer!.approve === "boolean" &&
    (answer!.scope === undefined || answer!.scope === "once" || answer!.scope === "chat") &&
    (answer!.codexDecisionId === undefined || typeof answer!.codexDecisionId === "string") &&
    (answer!.planDecision === undefined || isClaudePlanDecision(answer!.planDecision)) &&
    (answer!.questionAnswers === undefined || isQuestionAnswers(answer!.questionAnswers)) &&
    (answer!.declinedByMessageId === undefined || (typeof answer!.declinedByMessageId === "string" && answer!.declinedByMessageId.length <= 128)) &&
    (answer!.answeredBy === undefined || isApprovalAnsweredBy(answer!.answeredBy)) &&
    (answer!.confirmation === undefined || isPhoneConfirmation(answer!.confirmation)) &&
    (answer!.signInCallbackUrl === undefined ||
      (typeof answer!.signInCallbackUrl === "string" && answer!.signInCallbackUrl.length <= MAX_SIGN_IN_RETURN_LENGTH));
}

/** What the User attached to the answer of a card of any kind; it came from a device. */
export function answerFiles(answer: unknown): ChatAttachment[] {
  const { questionAnswers, planDecision, attached } = (asRecord(answer) ?? {}) as Record<string, unknown>;
  return [...Object.values(asRecord(questionAnswers) ?? {}), planDecision, { attached }].flatMap((one) => attachedFiles(storedAttached(asRecord(one)?.attached)));
}

export function isApprovalAnsweredBy(value: unknown): value is ChatApprovalAnsweredBy {
  const by = value as Partial<ChatApprovalAnsweredBy> | undefined;
  return Boolean(by) && typeof by === "object" && typeof by!.participantId === "string" && by!.participantId.length > 0 && by!.participantId.length <= 128 &&
    typeof by!.handle === "string" && by!.handle.length > 0 && by!.handle.length <= 64 &&
    (by!.forRequestMessageId === undefined || (typeof by!.forRequestMessageId === "string" && by!.forRequestMessageId.length <= 128));
}

/** Answers by question id, each `{ selected: string[], other?, note? }`: the
 *  shape only; the member's device checks them against its questions. */
function isQuestionAnswers(value: unknown): value is ChatUserQuestionAnswers {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const entries = Object.entries(value as Record<string, unknown>);
  const words = (value: unknown): boolean => value === undefined || (typeof value === "string" && value.length <= USER_QUESTION_ANSWER_MAX_CHARS);
  return entries.length > 0 && entries.length <= 16 && entries.every(([id, item]) => {
    const answer = item as Record<string, unknown> | null;
    return id.length <= USER_QUESTION_ID_MAX_CHARS && Boolean(answer) && typeof answer === "object" && !Array.isArray(answer) &&
      Array.isArray(answer!.selected) && answer!.selected.length <= 32 &&
      answer!.selected.every((label) => typeof label === "string" && label.length <= USER_QUESTION_LABEL_MAX_CHARS) &&
      words(answer!.other) && words(answer!.note) && (answer!.attached === undefined || storedAttached(answer!.attached) !== undefined);
  });
}

function isClaudePlanDecision(value: unknown): value is ChatClaudePlanDecision {
  const decision = value as Partial<ChatClaudePlanDecision> | undefined;
  return Boolean(decision) && typeof decision === "object" && typeof decision!.optionId === "string" &&
    (decision!.feedback === undefined || typeof decision!.feedback === "string") && (decision!.attached === undefined || storedAttached(decision!.attached) !== undefined);
}

export function isHubMentionCardAnswer(value: unknown): value is HubMentionCardAnswer {
  const answer = value as Partial<HubMentionCardAnswer> | undefined;
  return Boolean(answer) && typeof answer!.approve === "boolean" && Array.isArray(answer!.targetParticipantIds) &&
    answer!.targetParticipantIds.every((id) => typeof id === "string");
}
