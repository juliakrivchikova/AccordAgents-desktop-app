import { randomUUID } from "node:crypto";
import { decisionsUpdateSql } from "../../main/services/artifactStore";
import { decisionKey } from "../../shared/chatComments";
import { answerOf, decisionsWith } from "../../shared/decisionCards";
import type { HubDevice } from "../../shared/hubProtocol";
import type { HubCardOutcome } from "../../shared/hubCards";
import { type HubCard, type HubFeedEntry, type HubOpEffect, type HubOpResult, isPhoneConfirmation } from "../../shared/hubOps";
import { ALLOW_LOCKED_CHANGE, askedCards, askedLockOf } from "../../shared/lockedChange";
import { isConfirmedOnPhone } from "../../main/services/phoneConfirmation";
import { TASK_CARD_QUESTION_ID, taskBlockOf } from "../../shared/taskCards";
import { paperAnswer } from "../../shared/taskPapers";
import type { ArtifactDecision, ChatMessage, Conversation, DecisionComment, PhoneConfirmation } from "../../shared/types";
import type { HubOpsDependencies } from "./dependencies";
import type { HubOpApplied } from "./types";

export interface PaperAnswersChange {
  applied: HubOpApplied;
  /** Written in the message's own commit. */
  sql(condition?: string): string;
}

const UNCONFIRMED = { refused: "Letting locked text change needs Face ID here. You can allow it on the computer too." };

/** A message's answers to questions of the chat's papers. It came from a device: nothing in it is taken for right. */
function answersIn({ role, metadata }: ChatMessage): DecisionComment[] {
  const comments: unknown = role === "user" ? metadata?.comments : undefined;
  return Array.isArray(comments) ? comments.filter((comment: DecisionComment | undefined): comment is DecisionComment => {
    const place = comment?.place;
    return place?.kind === "decision" && [comment!.text, comment!.createdAt, place.artifactId, place.decisionId, place.question].every((text) => typeof text === "string") &&
      (place.option === undefined || typeof place.option?.label === "string") && (comment!.confirmation === undefined || isPhoneConfirmation(comment!.confirmation));
  }) : [];
}

/**
 * The User answers the questions of a paper with a message of hers (one press
 * on a card, or a batch), on any of her devices. The server keeps each answer
 * with the paper in the commit that takes the message in, and gives it back
 * when that message is taken out of the chat, so the paper and the chat never
 * disagree. An answer to a question that is not asked that way any more goes
 * to its member with the message and leaves the paper as it is. One that lets
 * locked text change is taken only from the User's computer, which asked for
 * her finger, or with her phone's word that it was she. An answer to a task's
 * card that asks a paper's question (shared/taskPapers.ts) is kept the same way.
 */
export class PaperAnswers {
  constructor(private readonly deps: Pick<HubOpsDependencies, "artifacts" | "storage">) {}

  /** What the User's answer to a task's card (`card`, answered just now) changes in
   *  the paper whose question it asks, or why it is not accepted; nothing for any other card. */
  async ofCard(card: HubCard, confirmation: PhoneConfirmation | undefined, place: { seq: number; at: string; device: HubDevice }): Promise<PaperAnswersChange | { refused: string } | undefined> {
    const approval = (card.outcome as HubCardOutcome | undefined)?.approval;
    const block = taskBlockOf(approval);
    if (!block?.paper) return undefined;
    const { artifactId, name } = block.paper;
    const record = await this.deps.artifacts.store.getById(artifactId);
    const content = record && (await this.deps.artifacts.store.getVersion(artifactId, record.headVersion))?.content;
    const answer = record && !record.archivedAt && paperAnswer(block.paper, approval?.questionAnswers?.[TASK_CARD_QUESTION_ID], { content: content ?? "", locks: record.locks },
      { id: card.cardId, to: block.participantId, createdAt: place.at, ...(confirmation ? { confirmation } : {}) });
    const decisions = answer && await this.decided(record.conversationId, { id: card.cardId }, artifactId, [answer], place.device);
    if (decisions === "unconfirmed") return UNCONFIRMED;
    if (!decisions) return { refused: `The paper "${name}" does not ask this any more. Look at the paper: the task gets its new question.` };
    return this.written(record!.conversationId, new Map([[artifactId, decisions]]), place);
  }

  /** What `message`, just put into the chat or taken out of it, changes in the
   *  chat's papers, or why the message is not accepted. `conversation` is the chat after it. */
  async change(conversation: Conversation, message: ChatMessage, place: { seq: number; at: string; device: HubDevice }): Promise<PaperAnswersChange | { refused: string } | undefined> {
    const answers = answersIn(message);
    if (answers.length === 0) return undefined;
    const taken = conversation.messages.some(({ id }) => id === message.id);
    const papers = new Map<string, ArtifactDecision[]>();
    for (const artifactId of new Set(answers.map((answer) => answer.place.artifactId))) {
      const own = answers.filter((answer) => answer.place.artifactId === artifactId);
      const decisions = await this.decided(conversation.id, message, artifactId, own, taken ? place.device : undefined, conversation.messages);
      if (decisions === "unconfirmed") return UNCONFIRMED;
      if (decisions) papers.set(artifactId, decisions);
    }
    return papers.size === 0 ? undefined : this.written(conversation.id, papers, place);
  }

  private written(conversationId: string, papers: ReadonlyMap<string, ArtifactDecision[]>, place: { seq: number; at: string; device: HubDevice }): PaperAnswersChange {
    const store = this.deps.storage.hubOps();
    const { device: { deviceId } } = place;
    const effect: HubOpEffect = { kind: "artifact.import", artifactIds: [...papers.keys()] };
    const opId = randomUUID();
    const entry: HubFeedEntry = { seq: place.seq, opId, deviceId, conversationId, acceptedAt: place.at, effect };
    const result: HubOpResult = { opId, status: "accepted", seq: place.seq };
    return {
      applied: { deviceId, entry },
      sql: (condition) => [
        ...[...papers].map(([artifactId, decisions]) => decisionsUpdateSql(artifactId, decisions, condition)),
        store.insertSql({ ...entry, kind: effect.kind, result }, condition)
      ].join("\n")
    };
  }

  /** `message`: what brought the answers, a message or a card. `from`: the device it came from;
   *  none when it was taken out of its chat, which holds `messages` then. */
  private async decided(
    conversationId: string, message: { id: string }, artifactId: string, answers: readonly DecisionComment[], from: HubDevice | undefined, messages: readonly ChatMessage[] = []
  ): Promise<ArtifactDecision[] | "unconfirmed" | undefined> {
    const papers = this.deps.artifacts.store;
    const record = await papers.getById(artifactId);
    if (!record || record.conversationId !== conversationId || record.lifecycle !== "published" || record.archivedAt) return undefined;
    const cards = askedCards((await papers.getVersion(artifactId, record.headVersion))?.content ?? "", record.locks);
    let decisions = record.decisions;
    for (const answer of answers) {
      const { place } = answer;
      const known = decisions;
      const asked = askedLockOf(record.locks, place)?.asked;
      if (from && asked && place.option?.label === ALLOW_LOCKED_CHANGE && from.role !== "owner" &&
          !(answer.confirmation?.deviceId === from.deviceId && isConfirmedOnPhone(answer.confirmation, from.publicKeyDerBase64, artifactId, asked))) return "unconfirmed";
      if (from) decisions = decisionsWith(cards, known, place, answerOf(answer, message.id)) ?? known;
      else if (known?.find(({ id }) => id === place.decisionId)?.answer?.messageId === message.id) {
        decisions = answeredBefore(messages, decisionKey(place), (before, messageId) => decisionsWith(cards, known, before.place, answerOf(before, messageId)))
          ?? decisionsWith(cards, known, place, undefined) ?? known;
      }
    }
    return decisions === record.decisions ? undefined : decisions;
  }
}

/** What the last earlier answer to a question that still answers it makes of the paper. */
function answeredBefore(messages: readonly ChatMessage[], key: string, take: (answer: DecisionComment, messageId: string) => ArtifactDecision[] | undefined): ArtifactDecision[] | undefined {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]!;
    const answer = answersIn(message).find(({ place }) => decisionKey(place) === key);
    const taken = answer && take(answer, message.id);
    if (taken) return taken;
  }
  return undefined;
}
