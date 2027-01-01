import { approvedMessageId, keptApproval } from "../hubMachineScope";
import type { HubDevice } from "../../shared/hubProtocol";
import { HUB_CARD_ANSWERED_FIRST, isApprovalAnsweredBy, isServerCard, type HubCardOutcome } from "../../shared/hubCards";
import { chatMessageAddressees, mainSessionParticipantId } from "../../shared/mainSession";
import { isMemberCliApproval } from "../../shared/memberApprovalChoices";
import type { ChatAppToolApproval, Conversation, PhoneConfirmation } from "../../shared/types";
import { withChangeOutcome } from "../../shared/taskCards";
import { chatUserQuestionSet } from "../../shared/userQuestions";
import type { HubCard, HubFeedEntry, HubOp, HubOpEffect, HubOpResult } from "../../shared/hubOps";
import { contentHash, homeDeviceId, reject } from "./chatRecords";
import type { PaperAnswersChange } from "./paperAnswers";
import type { Outcome } from "./types";
import type { HubOpsModules } from "./modules";
import type { HubOpsDependencies } from "./dependencies";

/** Cards the User answers. */
export class Cards {
  constructor(
    private readonly ops: Pick<HubOpsModules, "chatCache" | "paperAnswers" | "serverCards">,
    private readonly deps: Pick<HubOpsDependencies, "storage">
  ) {}

  /** Cards a member waits on (Д9): raised by the device the member runs on,
   *  answered once from any device, settled by the device that raised it. */
  async applyCard(
    device: HubDevice,
    op: Extract<HubOp, { kind: "card.raise" | "card.answer" | "card.settle" }>,
    devices: HubDevice[],
    place: { opId: string; seq: number; acceptedAt: string }
  ): Promise<Outcome> {
    const { opId, seq, acceptedAt } = place;
    const store = this.deps.storage.hubOps();
    const conversation = await this.ops.chatCache.load(op.conversationId);
    if (!conversation) return reject(opId, "There is no such chat.");
    const current = await store.card(op.cardId);
    if (current && current.conversationId !== op.conversationId) return reject(opId, "This card belongs to another chat.");
    const placeCard = async (card: HubCard, alsoSql = "", kind: "card.raise" | "card.answer" | "card.settle" = op.kind, paper?: PaperAnswersChange): Promise<Outcome> => {
      const effect: HubOpEffect = { kind, card } as HubOpEffect;
      const result: HubOpResult = { opId, status: "accepted", seq, card };
      const entry: HubFeedEntry = { seq, opId, deviceId: device.deviceId, conversationId: op.conversationId, acceptedAt, effect };
      const applied = { result, applied: [{ deviceId: device.deviceId, entry, conversation }, ...(paper?.applied ?? [])] };
      // With lines the server wrote about a paper: its chat is saved in the same commit.
      if (paper?.chat) await this.ops.chatCache.save(paper.chat, { result, entry }, (condition) => `${store.cardSql(card, condition)} ${paper.sql(condition)}`);
      else await store.execute(`${store.cardSql(card)} ${alsoSql} ${paper?.sql() ?? ""} ${store.insertSql({ ...entry, kind, result })}`);
      return applied;
    };
    if (op.kind === "card.raise") {
      // A card always names its member, and only the device that member
      // runs on raises it (Д4): a copy of the chat never does.
      if (!op.participantId) return reject(opId, "A card names its member.");
      const home = homeDeviceId(conversation, op.participantId, devices);
      if (home !== device.deviceId) return reject(opId, "Only the device this member runs on raises its cards.");
      if (current && current.raisedBy !== device.deviceId) return reject(opId, "Another device raised this card.");
      if (current && (current.participantId !== op.participantId || current.cardKind !== op.cardKind)) return reject(opId, "A card keeps its member and its kind.");
      // Answered: the answer stands until its device settles it; what the
      // card shows does not change under it.
      if (current && current.state === "answered") return { result: { opId, status: "accepted", seq: seq - 1, card: current } };
      // Settled and raised again by its device: the member waits on it again
      // (its device could not apply the answer it got, and said why when it
      // settled it), so it is asked again, from the start.
      return placeCard({
        cardId: op.cardId, conversationId: op.conversationId, cardKind: op.cardKind, participantId: op.participantId,
        ...(op.messageId ? { messageId: op.messageId } : {}),
        raisedBy: device.deviceId, raisedAt: current?.raisedAt ?? acceptedAt, card: op.card, state: "pending"
      });
    }
    if (!current) return reject(opId, "There is no such card.");
    if (op.kind === "card.answer") {
      if (current.state !== "pending") return reject(opId, "This card was already answered.");
      // A card that blocks a task is the server's own: answered, it is done.
      if (isServerCard(current)) {
        const answered = this.ops.serverCards.answer(device, op, current, conversation, devices, acceptedAt);
        if (!("card" in answered)) return answered;
        // A paper's question is answered in the paper too, in the same commit.
        const paper = await this.ops.paperAnswers.ofCard(answered.card, (op.answer as { confirmation?: PhoneConfirmation }).confirmation, { seq: seq + 1, at: acceptedAt, device });
        if (paper && "refused" in paper) return reject(opId, paper.refused);
        const { outcome } = answered.card as { outcome?: HubCardOutcome };
        const approval = outcome?.approval && withChangeOutcome(outcome.approval, paper?.outcomes[answered.card.cardId]);
        return placeCard(approval ? { ...answered.card, outcome: { ...outcome, approval } } : answered.card, "", "card.settle", paper);
      }
      // The chat's main session answers its members' approval cards as the
      // User lets it (the User, 2026-11-30): as itself, and only from the
      // device it runs on (a machine's main session from that machine). A
      // request of its delivered now says No to the card its member waits on
      // from the device the member runs on, which raised the card: only No,
      // and only for that request.
      const answer = op.answer as { approve?: unknown; auto?: unknown; answeredBy?: unknown; declinedByMessageId?: unknown };
      const answeredBy = answer.answeredBy;
      const byMain = answeredBy !== undefined;
      if (byMain) {
        const mainId = mainSessionParticipantId(conversation.metadata);
        const valid = isApprovalAnsweredBy(answeredBy);
        const declinesForRequest = valid && Boolean(answeredBy.forRequestMessageId) && answer.approve === false && current.raisedBy === device.deviceId;
        if (device.role === "phone" || !valid || !mainId || answeredBy.participantId !== mainId || current.participantId === mainId ||
            (homeDeviceId(conversation, mainId, devices) !== device.deviceId && !declinesForRequest) || !mainAnswersCard(current)) {
          return reject(opId, "Only the chat's main session answers its members' cards, as itself and from the device it runs on.");
        }
      }
      // The User answers from her computer or her phones (Д2). A machine shows
      // her nothing to answer: it only says that its own member's policy allowed
      // what one of its cards asks (`auto`), says No to one as her computer does
      // when she wrote to its member instead, or answers as the main session on it.
      if (device.role === "machine" && !byMain && (current.raisedBy !== device.deviceId || (answer.auto !== true && !declinedForHerMessage(conversation, current, answer)))) {
        return reject(opId, "A machine does not answer for the User.");
      }
      const answered: HubCard = { ...current, state: "answered", answer: op.answer, answeredBy: device.deviceId, answeredAt: acceptedAt, answerOpId: opId };
      // What she approves on a machine's card is kept as she saw it, with the
      // request it approved as it read then: the machine is held to it after
      // the card is settled or asked again (hubMachineScope.ts). Her new
      // answer to a card replaces what she approved on it before.
      let kept = "";
      if ((device.role !== "machine" || byMain) && devices.some((item) => item.role === "machine" && item.deviceId === current.raisedBy)) {
        kept = store.supersedeApprovalsSql(op.conversationId, current.cardId, acceptedAt);
        if (answer.approve === true && answer.auto !== true) {
          const messageId = approvedMessageId(answered);
          const message = messageId ? conversation.messages.find((item) => item.id === messageId) : undefined;
          const slim = keptApproval(answered);
          if (slim) kept += store.userApprovalSql(slim, message ? contentHash(message.content) : undefined);
        }
      }
      return placeCard(answered, kept);
    }
    if (current.raisedBy !== device.deviceId) return reject(opId, "Only the device that raised this card settles it.");
    if (current.state === "settled") return { result: { opId, status: "accepted", seq: seq - 1, card: current } };
    // Closed with no answer (a choice that expired) only while nobody answered
    // it: an answer that got here first is applied by that device instead.
    if ((op.outcome as { unanswered?: unknown }).unanswered === true && current.state === "answered") {
      return reject(opId, HUB_CARD_ANSWERED_FIRST);
    }
    // A settle that says which answer it is about settles only that answer:
    // one sent for an earlier answer never closes the card asked again since.
    const forAnswer = (op.outcome as { answerOpId?: unknown }).answerOpId;
    if (typeof forAnswer === "string" && forAnswer && forAnswer !== current.answerOpId) {
      return reject(opId, "This card's answer is not the one this settles.");
    }
    return placeCard({ ...current, state: "settled", outcome: op.outcome, settledAt: acceptedAt });
  }

  /** Cards not settled yet. */
  async openCards(conversationId?: string): Promise<HubCard[]> {
    return this.deps.storage.hubOps().openCards(conversationId);
  }
}

/** A card the chat's main session may answer: one a member's CLI raised (its
 *  permission prompt, plan approval, Codex's or Grok's approval), never one
 *  the app raised (rights, the roster, a scheduled task, a sign-in). */
function mainAnswersCard(card: HubCard): boolean {
  const approval = (card.card as { approval?: ChatAppToolApproval } | undefined)?.approval;
  return card.cardKind === "permission" && Boolean(approval) && typeof approval === "object" && isMemberCliApproval(approval!);
}

/** A No to its member's question card, as her computer gives one (questionMessages.ts), citing
 *  her own message to that member: never a hidden one, the only kind a machine writes as hers. */
function declinedForHerMessage(conversation: Conversation, card: HubCard, answer: { approve?: unknown; declinedByMessageId?: unknown }): boolean {
  const message = answer.approve === false ? conversation.messages.find((item) => item.id === answer.declinedByMessageId) : undefined;
  return card.cardKind === "permission" && chatUserQuestionSet((card.card as { approval?: ChatAppToolApproval } | undefined)?.approval?.request) !== undefined &&
    message?.role === "user" && message.metadata?.hiddenFromTimeline !== true && chatMessageAddressees(message).includes(card.participantId ?? "");
}
