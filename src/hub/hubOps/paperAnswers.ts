import { randomUUID } from "node:crypto";
import { decisionsUpdateSql } from "../../main/services/artifactStore";
import { decisionKey } from "../../shared/chatComments";
import { answerOf, decisionsWith } from "../../shared/decisionCards";
import type { HubDevice } from "../../shared/hubProtocol";
import { type HubFeedEntry, type HubOpEffect, type HubOpResult, isPhoneConfirmation } from "../../shared/hubOps";
import { ALLOW_LOCKED_CHANGE, askedCards, askedLockOf } from "../../shared/lockedChange";
import { isConfirmedOnPhone } from "../../main/services/phoneConfirmation";
import type { ArtifactDecision, ChatMessage, Conversation, DecisionComment } from "../../shared/types";
import type { HubOpsDependencies } from "./dependencies";
import type { HubOpApplied } from "./types";

export interface PaperAnswersChange {
  applied: HubOpApplied;
  /** Written in the message's own commit. */
  sql(condition?: string): string;
}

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
 * her finger, or with her phone's word that it was she.
 */
export class PaperAnswers {
  constructor(private readonly deps: Pick<HubOpsDependencies, "artifacts" | "storage">) {}

  /** What `message`, just put into the chat or taken out of it, changes in the
   *  chat's papers, or why the message is not accepted. `conversation` is the chat after it. */
  async change(conversation: Conversation, message: ChatMessage, place: { seq: number; at: string; device: HubDevice }): Promise<PaperAnswersChange | { refused: string } | undefined> {
    const answers = answersIn(message);
    if (answers.length === 0) return undefined;
    const taken = conversation.messages.some(({ id }) => id === message.id);
    const papers = new Map<string, ArtifactDecision[]>();
    const { device: { deviceId } } = place;
    for (const artifactId of new Set(answers.map((answer) => answer.place.artifactId))) {
      const own = answers.filter((answer) => answer.place.artifactId === artifactId);
      const decisions = await this.decided(conversation, message, artifactId, own, taken ? place.device : undefined);
      if (decisions === "unconfirmed") return { refused: "Letting locked text change needs Face ID here. You can allow it on the computer too." };
      if (decisions) papers.set(artifactId, decisions);
    }
    if (papers.size === 0) return undefined;
    const store = this.deps.storage.hubOps();
    const effect: HubOpEffect = { kind: "artifact.import", artifactIds: [...papers.keys()] };
    const opId = randomUUID();
    const entry: HubFeedEntry = { seq: place.seq, opId, deviceId, conversationId: conversation.id, acceptedAt: place.at, effect };
    const result: HubOpResult = { opId, status: "accepted", seq: place.seq };
    return {
      applied: { deviceId, entry },
      sql: (condition) => [
        ...[...papers].map(([artifactId, decisions]) => decisionsUpdateSql(artifactId, decisions, condition)),
        store.insertSql({ ...entry, kind: effect.kind, result }, condition)
      ].join("\n")
    };
  }

  /** `from`: the device the message came from; none when it was taken out. */
  private async decided(
    conversation: Conversation, message: ChatMessage, artifactId: string, answers: readonly DecisionComment[], from: HubDevice | undefined
  ): Promise<ArtifactDecision[] | "unconfirmed" | undefined> {
    const papers = this.deps.artifacts.store;
    const record = await papers.getById(artifactId);
    if (!record || record.conversationId !== conversation.id || record.lifecycle !== "published" || record.archivedAt) return undefined;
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
        decisions = answeredBefore(conversation.messages, decisionKey(place), (before, messageId) => decisionsWith(cards, known, before.place, answerOf(before, messageId)))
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
