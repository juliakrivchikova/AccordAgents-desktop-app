import { randomUUID } from "node:crypto";
import { marksUpdateSql, nextVersionSql, type ArtifactRecord } from "../../main/services/artifactStore";
import { decisionKey } from "../../shared/chatComments";
import { answerOf, decisionsWith } from "../../shared/decisionCards";
import type { HubDevice } from "../../shared/hubProtocol";
import type { HubCardOutcome } from "../../shared/hubCards";
import { type HubCard, type HubFeedEntry, type HubOpEffect, type HubOpResult, isPhoneConfirmation } from "../../shared/hubOps";
import { askedCards, askedLockOf } from "../../shared/lockedChange";
import { ALLOW_LOCKED_CHANGE } from "../../shared/lockedChangeWords";
import { sha256Hex } from "../../main/services/hubAuth";
import { isConfirmedOnPhone } from "../../main/services/phoneConfirmation";
import { lockedChangeLine } from "../../shared/confirmedChange";
import { TASK_CARD_QUESTION_ID, taskBlockOf } from "../../shared/taskCards";
import { withPicturesOf } from "../../shared/paperFiles";
import { paperNoteMessage } from "../../shared/paperNoteMessage";
import { paperAnswer } from "../../shared/taskPapers";
import type { ArtifactDecision, ChatMessage, Conversation, DecisionComment, LockedChangeAsked, LockedChangeOutcome, PhoneConfirmation } from "../../shared/types";
import { allowedChanges, changesNotMade, type AllowedChanges } from "./allowedChanges";
import { storedMessage } from "./chatRecords";
import { HUB_SERVER_WRITER } from "./constants";
import type { HubOpsDependencies } from "./dependencies";
import type { HubOpsModules } from "./modules";
import type { HubOpApplied } from "./types";

/** The place of an answer in the server's order, and the device it came from. */
interface Place { seq: number; at: string; device: HubDevice }

export interface PaperAnswersChange {
  applied: HubOpApplied[];
  /** What came of the changes of locked text it lets through, by the answer's id. */
  outcomes: Record<string, LockedChangeOutcome>;
  /** The chat of the papers, when the server wrote lines about those changes into it: saved with them. */
  chat?: Conversation;
  /** Written in the message's own commit. */
  sql(condition?: string): string;
}

/** What the chat says of a change, and the message that started the Accord its paper is of. */
interface PaperLine { content: string; launchId?: string }
const linesOf = ({ record, made }: AnsweredPaper): PaperLine[] => (made?.lines ?? []).map((content) => ({ content, ...(record.originMessageId ? { launchId: record.originMessageId } : {}) }));

/** What answers make of one paper. */
interface AnsweredPaper { record: ArtifactRecord; decisions: ArtifactDecision[] | undefined; made?: AllowedChanges }

const UNCONFIRMED = { refused: "Letting locked text change needs Face ID here. You can allow it on the computer too." };
/** She confirmed this very request, but in the words of a phone app that knows no requests about a piece. */
const OLDER_PHONE_APP = { refused: "This phone has an older version of the app. Close it, open it again and allow the change there, or allow it on the computer." };
const unconfirmed = (confirmation: PhoneConfirmation | undefined, artifactId: string, asked: LockedChangeAsked): { refused: string } =>
  (asked.from !== undefined && confirmation?.covers.includes(lockedChangeLine(artifactId, { id: asked.id }, sha256Hex(asked.to))) ? OLDER_PHONE_APP : UNCONFIRMED);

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
 * her finger, or with her phone's word that it was she: the server makes that
 * change itself in the same commit (allowedChanges.ts), and says so in the
 * chat. An answer to a task's card that asks a paper's question
 * (shared/taskPapers.ts) is kept the same way.
 */
export class PaperAnswers {
  constructor(
    private readonly ops: Pick<HubOpsModules, "chatCache">,
    private readonly deps: Pick<HubOpsDependencies, "artifacts" | "storage">
  ) {}

  /** What the User's answer to a task's card (`card`, answered just now) changes in
   *  the paper whose question it asks, or why it is not accepted; nothing for any other card. */
  async ofCard(card: HubCard, confirmation: PhoneConfirmation | undefined, place: Place): Promise<PaperAnswersChange | { refused: string } | undefined> {
    const approval = (card.outcome as HubCardOutcome | undefined)?.approval;
    const block = taskBlockOf(approval);
    if (!block?.paper) return undefined;
    const { artifactId, name } = block.paper;
    const record = await this.deps.artifacts.store.getById(artifactId);
    const content = record && (await this.deps.artifacts.store.getVersion(artifactId, record.headVersion))?.content;
    const answer = record && !record.archivedAt && paperAnswer(block.paper, approval?.questionAnswers?.[TASK_CARD_QUESTION_ID], { content: content ?? "", locks: record.locks },
      { id: card.cardId, to: block.participantId, createdAt: place.at, ...(confirmation ? { confirmation } : {}) });
    const answered = answer && await this.answered(record.conversationId, { id: card.cardId }, artifactId, [answer], place);
    if (answered && "refused" in answered) return answered;
    const loaded = answered && await this.ops.chatCache.load(record!.conversationId);
    if (!loaded || (answered.decisions === undefined && !answered.made)) return { refused: `The paper "${name}" does not ask this any more. Look at the paper: the task gets its new question.` };
    return this.written({ ...loaded, messages: [...loaded.messages], metadata: { ...loaded.metadata } }, [answered], answered.made?.outcomes ?? {}, linesOf(answered), place);
  }

  /** What `message`, just put into the chat or taken out of it, changes in the
   *  chat's papers, or why the message is not accepted. `conversation` is the chat
   *  after it; the server's lines about changes of locked text are added to it. */
  async change(conversation: Conversation, message: ChatMessage, place: Place): Promise<PaperAnswersChange | { refused: string } | undefined> {
    const answers = answersIn(message);
    if (answers.length === 0) return undefined;
    const taken = conversation.messages.some(({ id }) => id === message.id);
    const papers: AnsweredPaper[] = [];
    const [outcomes, lines]: [PaperAnswersChange["outcomes"], PaperLine[]] = [{}, []];
    for (const artifactId of new Set(answers.map((answer) => answer.place.artifactId))) {
      const own = answers.filter((answer) => answer.place.artifactId === artifactId);
      const answered = await this.answered(conversation.id, message, artifactId, own, place, taken ? undefined : conversation.messages);
      if (answered && "refused" in answered) return answered;
      if (answered?.decisions || answered?.made) papers.push(answered);
      const notMade = !answered && taken ? changesNotMade(own, "the paper takes no changes now") : undefined;
      Object.assign(outcomes, answered?.made?.outcomes, notMade?.outcomes);
      lines.push(...(answered ? linesOf(answered) : notMade?.lines.map((content) => ({ content })) ?? []));
    }
    return papers.length === 0 && lines.length === 0 ? undefined : this.written(conversation, papers, outcomes, lines, place);
  }

  private written(conversation: Conversation, papers: readonly AnsweredPaper[], outcomes: PaperAnswersChange["outcomes"], lines: readonly PaperLine[], { seq, at, device }: Place): PaperAnswersChange {
    const store = this.deps.storage.hubOps();
    const conversationId = conversation.id;
    const placed = (deviceId: string, effect: HubOpEffect): { entry: HubFeedEntry; result: HubOpResult } => {
      const [opId, number] = [randomUUID(), seq + entries.length];
      return { entry: { seq: number, opId, deviceId, conversationId, acceptedAt: at, effect }, result: { opId, status: "accepted", seq: number } };
    };
    const entries: Array<ReturnType<typeof placed>> = [];
    if (papers.length > 0) entries.push(placed(device.deviceId, { kind: "artifact.import", artifactIds: papers.map(({ record }) => record.id) }));
    for (const { content, launchId } of lines) {
      const note = paperNoteMessage({ id: randomUUID(), eventId: randomUUID(), content, createdAt: at }, launchId, launchId === undefined ? undefined : conversation.messages.find(({ id }) => id === launchId));
      const message = storedMessage(note, { serverSeq: seq + entries.length, serverWriter: HUB_SERVER_WRITER });
      conversation.messages.push(message);
      conversation.updatedAt = at;
      entries.push(placed(HUB_SERVER_WRITER, { kind: "message.create", message }));
    }
    return {
      applied: entries.map(({ entry }) => ({ deviceId: entry.deviceId, entry, ...(entry.effect.kind === "message.create" ? { conversation } : {}) })),
      outcomes, ...(lines.length > 0 ? { chat: conversation } : {}),
      sql: (condition) => [
        ...papers.map((paper) => paperSql(paper, condition)),
        ...entries.map(({ entry, result }) => store.insertSql({ ...entry, kind: entry.effect.kind, result }, condition))
      ].join("\n")
    };
  }

  /** `message`: what brought the answers, a message or a card. `left`: the messages of
   *  the chat it was taken out of; absent when it was just put there. */
  private async answered(
    conversationId: string, message: { id: string }, artifactId: string, answers: readonly DecisionComment[], { at, device }: Place, left?: readonly ChatMessage[]
  ): Promise<AnsweredPaper | { refused: string } | undefined> {
    const papers = this.deps.artifacts.store;
    const record = await papers.getById(artifactId);
    const head = record && await papers.getVersion(artifactId, record.headVersion);
    if (!head || record.conversationId !== conversationId || record.lifecycle !== "published" || record.archivedAt) return undefined;
    const cards = askedCards(head.content, record.locks);
    let decisions = record.decisions;
    for (const answer of answers) {
      const { place } = answer;
      const known = decisions;
      const asked = askedLockOf(record.locks, place)?.asked;
      if (!left && asked && place.option?.label === ALLOW_LOCKED_CHANGE && device.role !== "owner" &&
          !(answer.confirmation?.deviceId === device.deviceId && isConfirmedOnPhone(answer.confirmation, device.publicKeyDerBase64, artifactId, asked))) return unconfirmed(answer.confirmation, artifactId, asked);
      if (!left) decisions = decisionsWith(cards, known, place, answerOf(answer, message.id)) ?? known;
      else if (known?.find(({ id }) => id === place.decisionId)?.answer?.messageId === message.id) {
        decisions = answeredBefore(left, decisionKey(place), (before, messageId) => decisionsWith(cards, known, before.place, answerOf(before, messageId)))
          ?? decisionsWith(cards, known, place, undefined) ?? known;
      }
    }
    const made = left ? undefined : allowedChanges(record, head, decisions, answers, { at, messageId: message.id });
    return { record, decisions: decisions === record.decisions ? undefined : decisions, ...(made ? { made } : {}) };
  }
}

/** A paper as its answers leave it: with the versions of the changes they let through, when there are any. */
function paperSql({ record, decisions, made }: AnsweredPaper, condition?: string): string {
  if (!made) return marksUpdateSql(record.id, { decisions }, condition);
  const { revisions, locks } = made;
  const marks = { decisions: made.decisions, locks };
  if (revisions.length === 0) return marksUpdateSql(record.id, marks, condition);
  return revisions.map((revision) => nextVersionSql(revision, { ...marks, ...(record.files ? { files: withPicturesOf(revision.content, record.files) } : {}) }, condition)).join("\n");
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
