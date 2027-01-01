import { randomUUID } from "node:crypto";
import { OPEN_CARDS_MAX } from "../../main/services/hubOpsStore";
import type { HubDevice } from "../../shared/hubProtocol";
import type { HubCard, HubFeedEntry, HubOp, HubOpEffect, HubOpResult } from "../../shared/hubOps";
import { isApprovalAnsweredBy, isHubApprovalCardAnswer, isServerCard, type HubApprovalCardPayload } from "../../shared/hubCards";
import { mainSessionParticipantId } from "../../shared/mainSession";
import { APP_CHAT_ASK_USER_TOOL } from "../../shared/appMcpToolContracts/toolNames";
import { paperAsked, taskBlockOf } from "../../shared/taskCards";
import type { ChatAppToolApproval, ChatParticipant, ChatTaskBlock, ChatUserQuestionAnswers, ChatUserQuestionSet, Conversation } from "../../shared/types";
import { chatUserQuestionSet, keptUserQuestionAnswers, normalizeUserQuestionAnswers, userQuestionSummary } from "../../shared/userQuestions";
import { homeDeviceId, reject } from "./chatRecords";
import { HUB_SERVER_WRITER } from "./constants";
import type { HubOpApplied, Outcome } from "./types";
import type { HubOpsModules } from "./modules";
import type { HubOpsDependencies } from "./dependencies";

/** A card the server raises for a task (shared/taskCards.ts). */
export interface TaskCardRaise {
  cardId: string;
  /** The member that asks: the card stands in its session. */
  participantId: string;
  set: ChatUserQuestionSet;
  block: ChatTaskBlock;
  /** When it was asked first, if this server has only now got it: it rings no phone again. */
  raisedAt?: string;
}

/** One change of a chat's task cards, written with the task's own (`alsoSql`). */
export interface TaskCardsChange {
  raise?: readonly TaskCardRaise[];
  /** Closed: with the answer the User gave in its paper, or without one: `why`, as the card's row says it; none leaves no row. */
  close?: ReadonlyArray<{ cardId: string; why?: string; answers?: ChatUserQuestionAnswers }>;
  alsoSql?: string;
}

/**
 * Cards the server itself holds: those that block a task (the User,
 * 2026-12-26). Unlike a card a member's device raises, nobody's device has to
 * be on for one to be asked, answered or closed: the server checks the first
 * answer, settles the card with it, and the tasks (hub/taskCards.ts) send it on.
 */
export class ServerCards {
  constructor(
    private readonly ops: Pick<HubOpsModules, "chatCache">,
    private readonly deps: Pick<HubOpsDependencies, "now" | "storage">
  ) {}

  /** Raises and closes cards in one transaction with the task's change. A
   *  card raised or closed already is left as it is, so a change made again
   *  after its answer was lost changes nothing twice. */
  async change(conversationId: string, change: TaskCardsChange): Promise<{ applied: HubOpApplied[] } | { refused: string }> {
    const store = this.deps.storage.hubOps();
    const conversation = await this.ops.chatCache.load(conversationId);
    const raises = change.raise ?? [];
    if (raises.length) {
      if (!conversation || await this.deps.storage.conversationTombstones().isDeleted(conversationId)) return { refused: "its chat is not on the server" };
      if (conversation.metadata?.archived === true) return { refused: "its chat is archived" };
    }
    const at = this.deps.now().toISOString();
    const last = conversation?.messages.at(-1)?.id;
    const placed: HubCard[] = [];
    for (const raise of raises) {
      if (await store.card(raise.cardId)) continue;
      const participants = (Array.isArray(conversation!.metadata?.participants) ? conversation!.metadata.participants : []) as ChatParticipant[];
      const asker = participants.find((participant) => participant?.id === raise.participantId);
      if (!asker) return { refused: "the member that asks is no longer in its chat" };
      const approval: ChatAppToolApproval = {
        id: raise.cardId, conversationId, requesterParticipantId: asker.id, requesterHandle: asker.handle, requesterRoleConfigId: asker.roleConfigId,
        toolName: APP_CHAT_ASK_USER_TOOL, capability: "questions.ask", status: "pending",
        request: { kind: "userQuestion", userQuestion: raise.set, via: "app", blocksTask: { ...raise.block, ...(last ? { afterMessageId: last } : {}) } },
        summary: userQuestionSummary(raise.set), createdAt: raise.raisedAt ?? at, updatedAt: at
      };
      placed.push({ cardId: raise.cardId, conversationId, cardKind: "permission", participantId: asker.id, raisedBy: HUB_SERVER_WRITER, raisedAt: raise.raisedAt ?? at, card: { approval }, state: "pending" });
    }
    for (const { cardId, why, answers } of change.close ?? []) {
      const card = await store.card(cardId);
      if (!card || card.raisedBy !== HUB_SERVER_WRITER || card.state === "settled") continue;
      const approval: ChatAppToolApproval = answers ? answeredWith(approvalOf(card), answers, at) : { ...approvalOf(card), status: "cancelled", ...(why ? { taskCardClosed: why } : {}), updatedAt: at };
      placed.push({ ...card, state: "settled", outcome: { result: answers ? "applied" : "closed", ...(why ? { reason: why } : {}), approval }, settledAt: at });
    }
    if (!placed.length) {
      if (change.alsoSql) await store.execute(change.alsoSql);
      return { applied: [] };
    }
    const head = await store.head();
    const applied: HubOpApplied[] = [];
    const sql = placed.map((card, index) => {
      const kind = card.state === "pending" ? "card.raise" as const : "card.settle" as const;
      const opId = randomUUID();
      const seq = head + 1 + index;
      const result: HubOpResult = { opId, status: "accepted", seq, card };
      const entry: HubFeedEntry = { seq, opId, deviceId: HUB_SERVER_WRITER, conversationId, acceptedAt: at, effect: { kind, card } as HubOpEffect };
      applied.push({ deviceId: HUB_SERVER_WRITER, entry, ...(conversation ? { conversation } : {}) });
      return `${store.cardSql(card)} ${store.insertSql({ ...entry, kind, result })}`;
    });
    await store.execute(`${change.alsoSql ?? ""} ${sql.join("\n")}`);
    return { applied };
  }

  async card(cardId: string): Promise<HubCard | undefined> {
    const card = await this.deps.storage.hubOps().card(cardId);
    return card && isServerCard(card) ? card : undefined;
  }

  async openCards(conversationId?: string): Promise<HubCard[]> {
    return this.deps.storage.hubOps().openCards(conversationId, OPEN_CARDS_MAX, { raisedBy: HUB_SERVER_WRITER });
  }

  /** The first answer to such a card, from the User (any of her devices) or
   *  the chat's main session: checked here and final at once. Its questions
   *  have no Cancel: a no is one of its own answers. */
  answer(device: HubDevice, op: Extract<HubOp, { kind: "card.answer" }>, card: HubCard, conversation: Conversation, devices: HubDevice[], at: string): { card: HubCard } | Outcome {
    const answer = op.answer as unknown;
    const approval = approvalOf(card);
    const set = chatUserQuestionSet(approval.request);
    if (!isHubApprovalCardAnswer(answer) || !set) return reject(op.opId, "This answer could not be read.");
    const by = answer.answeredBy;
    if (by === undefined ? device.role === "machine" : !mainAnswers(device, by, card, conversation, devices)) {
      return reject(op.opId, "Only the User, or the chat's main session as itself, answers this card.");
    }
    if (by !== undefined && paperAsked(taskBlockOf(approval))) return reject(op.opId, "Only the User decides a question of a paper, and signs it.");
    if (conversation.metadata?.archived === true) return reject(op.opId, "Unarchive the chat before starting a member.");
    if (!answer.approve || !answer.questionAnswers) return reject(op.opId, "This card blocks a task: it takes an answer, and stays until it has one.");
    try {
      const answers = keptUserQuestionAnswers(set, normalizeUserQuestionAnswers(set, answer.questionAnswers));
      const decided: ChatAppToolApproval = { ...answeredWith(approval, answers, at), ...(by ? { answeredBy: by } : {}) };
      return {
        card: { ...card, state: "settled", answer: op.answer, answeredBy: device.deviceId, answeredAt: at, answerOpId: op.opId, outcome: { result: "applied", approval: decided }, settledAt: at }
      };
    } catch (error) {
      return reject(op.opId, error instanceof Error ? error.message : "This answer could not be read.");
    }
  }
}

const answeredWith = (approval: ChatAppToolApproval, questionAnswers: ChatUserQuestionAnswers, at: string): ChatAppToolApproval => ({ ...approval, status: "approved", approvalScope: "once", questionAnswers, updatedAt: at });

function approvalOf(card: HubCard): ChatAppToolApproval {
  return (card.card as unknown as HubApprovalCardPayload).approval;
}

/** The chat's main session, answering a card that blocks another member's
 *  work (whoever raised it) as itself and from the device it runs on. */
function mainAnswers(device: HubDevice, by: unknown, card: HubCard, conversation: Conversation, devices: HubDevice[]): boolean {
  const mainId = mainSessionParticipantId(conversation.metadata);
  return device.role !== "phone" && isApprovalAnsweredBy(by) && Boolean(mainId) && by.participantId === mainId && taskBlockOf(approvalOf(card))?.participantId !== mainId &&
    homeDeviceId(conversation, mainId!, devices) === device.deviceId;
}
