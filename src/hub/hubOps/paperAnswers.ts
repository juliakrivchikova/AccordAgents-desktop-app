import { randomUUID } from "node:crypto";
import { type ArtifactRecord, paperMoveSql } from "../../main/services/artifactStore";
import { concerned, freed, keptFrom, notNow } from "../../main/services/artifacts/paperGate";
import { inDraft, moveOf, type PaperAt, renewed, withAnswers, withoutIdleDraft, withSignature, withState } from "../../main/services/artifacts/paperMoves";
import { paperNow } from "../../main/services/artifacts/paperNow";
import { asNextVersion } from "../../main/services/artifacts/paperPublishing";
import { artifactApprovalShortLabel, artifactReference, computeArtifactApproval, normalizeArtifactMember } from "../../shared/artifacts";
import { decisionKey, withoutOldAnswers } from "../../shared/chatComments";
import { answerOf, answerText, decisionsWith, sentAnswer } from "../../shared/decisionCards";
import type { HubDevice } from "../../shared/hubProtocol";
import type { HubCardOutcome } from "../../shared/hubCards";
import { type HubCard, type HubFeedEntry, type HubOpEffect, type HubOpResult, isHubOpId, isPhoneConfirmation } from "../../shared/hubOps";
import { ALLOWED_CHANGE_NOTE, askedCards, askedDecisions, askedLockOf, endsRequest, isDeclined } from "../../shared/lockedChange";
import { ALLOW_LOCKED_CHANGE, KEEP_LOCKED_TEXT } from "../../shared/lockedChangeWords";
import { sha256Hex } from "../../main/services/hubAuth";
import { isConfirmedOnPhone } from "../../main/services/phoneConfirmation";
import { lockedChangeLine } from "../../shared/confirmedChange";
import { canTakeBack, isAnsweredAlone, isSaidAgain, withQuestion } from "../../shared/paperStatus";
import { paperAsked, TASK_CARD_QUESTION_ID, taskBlockOf } from "../../shared/taskCards";
import { paperNoteMessage } from "../../shared/paperNoteMessage";
import { paperAnswer, signAnswer } from "../../shared/taskPapers";
import {
  ARTIFACT_USER_MEMBER, type ArtifactDecision, type ChatMessage, type ChatParticipant, type Conversation, type DecisionCard, type DecisionComment, type DeclinedRequest, type LockedChangeAsked, type LockedChangeOutcome, type PaperNews,
  type PaperSent, type PaperSentOutcome, type PhoneConfirmation
} from "../../shared/types";
import { allowedChanges, changesNotMade } from "./allowedChanges";
import { storedMessage } from "./chatRecords";
import { HUB_SERVER_WRITER } from "./constants";
import { declinedBefore, declinedRequest, withRequestsBack } from "./declinedRequests";
import type { HubOpsDependencies } from "./dependencies";
import type { HubOpsModules } from "./modules";
import type { HubOpApplied } from "./types";
import { withChangeOnTop } from "./waitingChange";

/** The place of what she did in the server's order, and the device it came from. */
interface Place { seq: number; at: string; device: HubDevice }

export interface PaperAnswersChange {
  applied: HubOpApplied[];
  /** What came of the changes of locked text it lets through, by the answer's id. */
  outcomes: Record<string, LockedChangeOutcome>;
  /** The requests about locked text it declined, by the answer's id. */
  declined: Record<string, DeclinedRequest>;
  /** The papers it published, and signed. */
  papers: Record<string, PaperSentOutcome>;
  /** The chat of the papers, when the server wrote lines about those changes into it: saved with them. */
  chat?: Conversation;
  /** Written in the message's own commit. */
  sql(condition?: string): string;
}

/** What the chat says of a change, and the message that started the Accord its paper is of. */
interface PaperLine { content: string; launchId?: string }

/** What a message, or a card's answer, makes of one paper. */
interface PaperDone {
  at: PaperAt;
  lines: string[];
  outcomes: Record<string, LockedChangeOutcome>;
  declined?: Record<string, DeclinedRequest>;
  tell?: PaperNews[];
  sent?: PaperSentOutcome;
}
const linesOf = ({ at: { record }, lines }: PaperDone): PaperLine[] => lines.map((content) => ({ content, ...(record.originMessageId ? { launchId: record.originMessageId } : {}) }));

/** What one message of hers brings to one paper. */
interface PaperPart {
  /** By her message, or by the card she answered. */
  messageId: string;
  answers: readonly DecisionComment[];
  /** Her comments on its text go with it. */
  isCommented?: boolean;
  sent?: PaperSent;
  /** The members the message starts, by handle: nobody else has to tell them. */
  told?: readonly string[];
}

const UNCONFIRMED = { refused: "Changing locked text needs your confirmation here. You can apply the change on the computer too." };
/** She confirmed this very request, but in the words of a phone app that knows no requests about a piece. */
const OLDER_PHONE_APP = { refused: "This phone has an older version of the app. Close it, open it again and apply the change there, or on the computer." };
const unconfirmed = (confirmation: PhoneConfirmation | undefined, artifactId: string, asked: LockedChangeAsked): { refused: string } =>
  (asked.from !== undefined && confirmation?.covers.includes(lockedChangeLine(artifactId, { id: asked.id }, sha256Hex(asked.to))) ? OLDER_PHONE_APP : UNCONFIRMED);

const commentsOf = ({ role, metadata }: ChatMessage): unknown[] => (role === "user" && Array.isArray(metadata?.comments) ? metadata.comments : []);

/** A message's answers to questions of the chat's papers. It came from a device: nothing in it is taken for right. */
const answersIn = (message: ChatMessage): DecisionComment[] => commentsOf(message).filter((one): one is DecisionComment => {
  const comment = one as DecisionComment | undefined;
  const place = comment?.place;
  return place?.kind === "decision" && [comment!.text, comment!.createdAt, place.artifactId, place.decisionId, place.question].every((text) => typeof text === "string") &&
    (place.option === undefined || typeof place.option?.label === "string") && (comment!.confirmation === undefined || isPhoneConfirmation(comment!.confirmation));
});

/** A message as the rules of paperStatus.ts can read it: with its answers alone, and not as sent from a card when it has more. */
const withItsAnswers = (message: ChatMessage): ChatMessage => {
  const answers = answersIn(message);
  return { ...message, metadata: { ...message.metadata, comments: answers, ...(answers.length < commentsOf(message).length ? { sentAll: true as const } : {}) } };
};

/**
 * Her answers that ended a request about locked text and that a message says
 * again, for her member had not read them yet: what the server made of each as
 * an earlier message brought it. They are done, so nothing of a paper is
 * looked at anew. Any other answer is this message's from now on: taken out of
 * the queue, it takes that one back too.
 */
function takenBefore(messages: readonly ChatMessage[], message: ChatMessage): Map<string, LockedChangeOutcome | undefined> {
  if (!isAnsweredAlone(withItsAnswers(message))) return new Map();
  const again = new Set(answersIn(message).filter(endsRequest).map(({ id }) => id));
  return new Map(messages.filter(({ id }) => id !== message.id).flatMap((earlier) =>
    answersIn(earlier).flatMap(({ id }): [string, LockedChangeOutcome | undefined][] => (again.has(id) ? [[id, earlier.metadata?.lockedChanges?.[id]]] : []))));
}

/** The papers whose text its comments are on. */
const commentedIn = (message: ChatMessage): string[] => commentsOf(message).flatMap((one) => {
  const place = (one as { place?: { kind?: unknown; artifactId?: unknown } } | undefined)?.place;
  return place?.kind === "artifact" && typeof place.artifactId === "string" ? [place.artifactId] : [];
});

/** The papers it publishes, and signs. */
function papersIn({ role, metadata }: ChatMessage): PaperSent[] {
  const papers: unknown = role === "user" ? metadata?.papersSent : undefined;
  return Array.isArray(papers) ? papers.flatMap((one: Partial<PaperSent> | undefined) =>
    (isHubOpId(one?.artifactId) && typeof one.versionEventId === "string" ? [{ artifactId: one.artifactId, versionEventId: one.versionEventId, ...(one.sign === true ? { sign: true as const } : {}) }] : [])) : [];
}

/**
 * The User answers the questions of a paper with a message of hers, on any of
 * her devices: what she picked (paperActs.ts) goes to its members, or an older
 * program of hers sends an answer it kept to itself. The server takes each
 * answer, publishes and signs what the message says, in the commit that takes
 * the message in, and gives the answers back unsent when that message is taken
 * out of the chat, so the paper and the chat never disagree. An answer to a
 * question that is not asked that way any more goes to its member with the
 * message and leaves the paper as it is. One that lets locked text change is
 * taken only from the User's computer, which asked for her finger, or with her
 * phone's word that it was she: the server makes that change itself in the
 * same commit (allowedChanges.ts), and says so in the chat. An answer to a
 * task's card that asks a paper's question, or for a signature
 * (shared/taskPapers.ts), is kept the same way.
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
    const about = paperAsked(block);
    if (!block || !about) return undefined;
    // The server answers as the User below: nobody else's answer comes this far.
    if (approval?.answeredBy) return { refused: "Only the User decides a question of a paper, and signs it." };
    const { artifactId, name } = about;
    const given = approval?.questionAnswers?.[TASK_CARD_QUESTION_ID];
    const gone = { refused: `The paper "${name}" does not ask this any more. Look at the paper: the task gets its new question.` };
    const at = await this.open(artifactId);
    if (!at) return gone;
    const { record, head } = at;
    let done: PaperDone | { refused: string } | undefined;
    if (block.signs) {
      const request = record.paper.signRequest;
      if (request?.id !== block.signs.requestId) return gone;
      // The card's own answer tells the member whose work it holds.
      const told = card.conversationId === record.conversationId ? [normalizeArtifactMember(block.handle)] : [];
      done = signAnswer(given) ? await this.signed(at, place, told)
        : { at: withState(at, { signRequest: undefined, notNow: { id: request.id, at: place.at } }), lines: [], outcomes: {}, tell: notNow(request).filter(({ to }) => !told.includes(to)) };
    } else {
      const answer = paperAnswer(block.paper!, given, { content: head.content, locks: record.locks }, { id: card.cardId, to: block.participantId, createdAt: place.at, ...(confirmation ? { confirmation } : {}) });
      const before = record.decisions;
      done = answer && await this.taken(at, { messageId: card.cardId, answers: [answer] }, place);
      if (done && !("refused" in done) && done.at === at && done.at.record.decisions === before) return gone;
    }
    if (done && "refused" in done) return done;
    const loaded = done && await this.ops.chatCache.load(record.conversationId);
    if (!done || !loaded) return gone;
    return this.written({ ...loaded, messages: [...loaded.messages], metadata: { ...loaded.metadata } }, [done], [], place);
  }

  /** What `message`, just put into the chat, changes in the chat's papers, or why
   *  the message is not accepted. `conversation` is the chat after it; the server's
   *  lines about the papers are added to it. */
  async change(conversation: Conversation, message: ChatMessage, place: Place): Promise<PaperAnswersChange | { refused: string } | undefined> {
    const [all, commented, sent] = [answersIn(message), commentedIn(message), papersIn(message)];
    const before = takenBefore(conversation.messages, message);
    const answers = all.filter(({ id }) => !before.has(id));
    const papers: PaperDone[] = [];
    const [outcomes, lines]: [PaperAnswersChange["outcomes"], PaperLine[]] = [Object.fromEntries([...before].flatMap(([id, outcome]) => (outcome ? [[id, outcome]] : []))), []];
    const targets = (message.metadata as { deliveryTargets?: unknown } | undefined)?.deliveryTargets;
    const told = ((conversation.metadata?.participants ?? []) as ChatParticipant[]).filter(({ id }) => Array.isArray(targets) && targets.includes(id)).map(({ handle }) => normalizeArtifactMember(handle));
    for (const artifactId of new Set([...answers.map((answer) => answer.place.artifactId), ...commented, ...sent.map((one) => one.artifactId)])) {
      const own = answers.filter((answer) => answer.place.artifactId === artifactId);
      const publishes = sent.find((one) => one.artifactId === artifactId);
      const at = await this.open(artifactId, conversation.id);
      if (!at) {
        if (publishes) return { refused: "One of the papers this publishes is not there any more, so nothing was sent." };
        const { problems, lines: said } = changesNotMade(own, "the paper takes no changes now");
        Object.assign(outcomes, problems);
        lines.push(...said.map((content) => ({ content })));
        continue;
      }
      const done = await this.taken(at, { messageId: message.id, answers: own, isCommented: commented.includes(artifactId), ...(publishes ? { sent: publishes } : {}), told }, place);
      if ("refused" in done) return done;
      Object.assign(outcomes, done.outcomes);
      // Nothing of it changed: its member reads the answer in the message.
      if (done.at !== at) papers.push(done);
      else lines.push(...linesOf(done));
    }
    const change = papers.length === 0 && lines.length === 0 ? undefined : this.written(conversation, papers, lines, place);
    const declined = { ...declinedBefore(conversation.messages, answers), ...change?.declined };
    return change ? { ...change, outcomes, declined } : Object.keys({ ...outcomes, ...declined }).length ? { applied: [], outcomes, declined, papers: {}, sql: () => "" } : undefined;
  }

  /** What `message`, just taken out of the chat, leaves of the answers it carried: they are
   *  picked and not sent, as they were before she sent it, and the requests it declined are
   *  asked again, those a later version took out too. Nothing else, in a version that is out, nor anything where another message
   *  of hers says them again, or answers them otherwise since. */
  async takenBack(conversation: Conversation, message: ChatMessage, place: Place): Promise<PaperAnswersChange | { refused: string } | undefined> {
    const answers = answersIn(message);
    const others = conversation.messages.filter((other) => other.id !== message.id && answersIn(other).length > 0).map(withItsAnswers);
    if (isSaidAgain(withItsAnswers(message), others)) return undefined;
    if (!canTakeBack(withItsAnswers(message))) return { refused: "What this message did to a paper is done: it cannot be taken back. Change your answer in the paper instead." };
    const again = declinedBefore(conversation.messages, answers);
    const papers: PaperDone[] = [];
    for (const artifactId of new Set(answers.map((answer) => answer.place.artifactId))) {
      const at = await this.open(artifactId, conversation.id);
      if (!at) continue;
      const own = withoutOldAnswers(answers, others).filter(({ id, place: about }) => about.artifactId === artifactId && !again[id]);
      // With nothing else in it the Draft went as she declined: the request stands in one.
      const isDeclinedHere = own.some(({ place: about }) => at.record.decisions?.some((decision) => decision.id === about.decisionId && isDeclined(decision) && decision.answer!.messageId === message.id));
      const stands = isDeclinedHere ? inDraft(at, ARTIFACT_USER_MEMBER, place.at) : at;
      const next = withRequestsBack(withAnswersBack(stands, message.id, conversation.messages, place.at), own, message.metadata?.declinedRequests ?? {}, place.at);
      if (next !== at) papers.push({ at: next, lines: [], outcomes: {} });
    }
    return papers.length === 0 ? undefined : this.written(conversation, papers, [], place);
  }

  /** A paper that takes changes, as it stands; `conversationId`: of this chat alone. */
  private async open(artifactId: string, conversationId?: string): Promise<PaperAt | undefined> {
    const record: ArtifactRecord | undefined = await this.deps.artifacts.store.getById(artifactId);
    return record && (conversationId === undefined || record.conversationId === conversationId) && record.lifecycle === "published" && !record.archivedAt ? paperNow(this.deps.artifacts.store, record) : undefined;
  }

  private written(conversation: Conversation, papers: readonly PaperDone[], before: readonly PaperLine[], { seq, at, device }: Place): PaperAnswersChange {
    const store = this.deps.storage.hubOps();
    const conversationId = conversation.id;
    const placed = (deviceId: string, effect: HubOpEffect): { entry: HubFeedEntry; result: HubOpResult } => {
      const [opId, number] = [randomUUID(), seq + entries.length];
      return { entry: { seq: number, opId, deviceId, conversationId, acceptedAt: at, effect }, result: { opId, status: "accepted", seq: number } };
    };
    const entries: Array<ReturnType<typeof placed>> = [];
    const tell = papers.flatMap((paper) => (paper.tell ?? []).map((news) => ({ ...news, artifactId: paper.at.record.id })));
    if (papers.length > 0) entries.push(placed(device.deviceId, { kind: "artifact.import", artifactIds: papers.map((paper) => paper.at.record.id), ...(tell.length ? { tell } : {}) }));
    const lines = [...before, ...papers.flatMap(linesOf)];
    for (const { content, launchId } of lines) {
      const note = paperNoteMessage({ id: randomUUID(), eventId: randomUUID(), content, createdAt: at }, launchId, launchId === undefined ? undefined : conversation.messages.find(({ id }) => id === launchId));
      const message = storedMessage(note, { serverSeq: seq + entries.length, serverWriter: HUB_SERVER_WRITER });
      conversation.messages.push(message);
      conversation.updatedAt = at;
      entries.push(placed(HUB_SERVER_WRITER, { kind: "message.create", message }));
    }
    const moves = papers.map((paper) => moveOf(paper.at));
    return {
      applied: entries.map(({ entry }) => ({ deviceId: entry.deviceId, entry, ...(entry.effect.kind === "message.create" ? { conversation } : {}) })),
      outcomes: Object.assign({}, ...papers.map((paper) => paper.outcomes)) as PaperAnswersChange["outcomes"],
      declined: Object.assign({}, ...papers.map((paper) => paper.declined)) as PaperAnswersChange["declined"],
      papers: Object.fromEntries(papers.flatMap((paper) => (paper.sent ? [[paper.at.record.id, paper.sent]] : []))), ...(lines.length > 0 ? { chat: conversation } : {}),
      sql: (condition) => [...moves.map((move) => paperMoveSql(move, condition)), ...entries.map(({ entry, result }) => store.insertSql({ ...entry, kind: entry.effect.kind, result }, condition))].join("\n")
    };
  }

  /** One paper once the server took what a message of hers brings to it; `at` itself when that is nothing. */
  private async taken(at: PaperAt, { messageId, answers, isCommented, sent, told = [] }: PaperPart, place: Place): Promise<PaperDone | { refused: string }> {
    const { record, head } = at;
    const { device, at: now } = place;
    const { name, paper: { asked: setAside, signRequest = setAside, change, hers } } = record;
    const same = hers?.now === head.versionEventId ? [...hers.was, head.versionEventId] : [head.versionEventId];
    if (sent && (!same.includes(sent.versionEventId) || record.paper.head !== "draft")) return { refused: `"${name}" was changed since you opened it, so nothing was sent. Look at it again, then send.` };
    const cards = askedCards(head.content, record.locks);
    const known = askedDecisions(head.content, record.locks, record.decisions);
    // Picked, or taken back, on another device since this message was written: the version would hold an answer she did not see there, or one she gave up.
    // One that waited with the chat since before papers kept them (no `draft`) was never in the paper.
    const other = sent && known.find(({ id, answer }) => {
      const carried = answers.filter(({ place: about }) => about.decisionId === id).at(-1);
      return carried ? carried.place.draft && (!answer || answerText(answer) !== answerText(answerOf(carried, messageId))) : answer?.unsent;
    });
    if (other) return { refused: `Your answer to "${other.question}" in "${name}" was changed on another device, so nothing was sent. Look at it again, then send.` };
    let decisions = known;
    // A member that wrote under her former answer writes again under this one.
    const altered: string[] = [];
    const declined: Record<string, DeclinedRequest> = {};
    for (const answer of answers) {
      const { place: about } = answer;
      const request = askedLockOf(record.locks, about);
      const asked = request?.asked;
      if (asked && about.option?.label === ALLOW_LOCKED_CHANGE && device.role !== "owner" &&
          !(answer.confirmation?.deviceId === device.deviceId && isConfirmedOnPhone(answer.confirmation, device.publicKeyDerBase64, record.id, asked))) return unconfirmed(answer.confirmation, record.id, asked);
      const given = answerOf(answer, messageId);
      const taken = decisionsWith(cards, decisions, about, given);
      if (!taken) continue;
      const before = decisions.find(({ id }) => id === about.decisionId);
      const told = before && sentAnswer(before);
      // The same answer sent again changes nothing in a version that is out.
      if (record.paper.head === "published" && told && !before.answer?.unsent && answerText(told) === answerText(given)) continue;
      if (told && answerText(told) !== answerText(given)) altered.push(withQuestion(about.question, `${answerText(told)} → ${answerText(given)}`));
      if (request && about.option?.label === KEEP_LOCKED_TEXT) declined[answer.id] = declinedRequest(request);
      // Sent before, it goes along with the next one for its member had not read it yet: what she put into the batch since stays there.
      const since = told && before.answer?.unsent && answerText(told) === answerText(given) && answerText(before.answer) !== answerText(given) ? before.answer : undefined;
      decisions = since ? taken.map((decision) => (decision.id === about.decisionId ? { ...decision, answer: since, sent: given } : decision)) : taken;
    }
    let next = decisions === known ? at : withAnswers(at, decisions, ARTIFACT_USER_MEMBER, now);
    const allowed = allowedChanges(next, answers, { at: now, messageId });
    if (allowed) next = allowed.at;
    const isRewritten = next.head.contentHash !== head.contentHash;
    const onTop = isRewritten && change && allowed ? await withChangeOnTop(this.deps.artifacts.store, at, next, allowed.requests) : undefined;
    const overtaken = isRewritten && change && !onTop ? [{ kind: "overtaken" as const, to: change.by, askedAt: change.at }, ...freed(record, change.by)] : [];
    if (onTop) next = onTop;
    else if (overtaken.length) next = withState(next, { change: undefined, refused: undefined });
    if (signRequest && (next !== at || isCommented)) next = withState(next, { asked: undefined, signRequest: undefined });
    if (!sent) {
      const settled = withoutIdleDraft(next);
      if (altered.length > 0 && !isRewritten && settled.record.paper.head === "draft" && record.paper.head === "draft") next = renewed(settled, now);
      else next = settled;
      if (next.record.paper.head === "draft" && next.head !== head && record.paper.head === "draft") next = withState(next, { hers: { was: same, now: next.head.versionEventId } });
    }
    const done: PaperDone = { at: next, lines: [...allowed?.lines ?? []], outcomes: { ...allowed?.earlier, ...allowed?.problems }, declined, ...(overtaken.length ? { tell: overtaken } : {}) };
    const isOut = sent !== undefined;
    if (sent) {
      const kept = keptFrom(next, ARTIFACT_USER_MEMBER);
      if (kept) return { refused: `"${name}" cannot be published yet: ${kept}. Nothing was sent.` };
      if (sent.sign && !next.record.paper.signable) return { refused: `"${name}" is not there to be signed any more, so nothing was sent. Publish it without your signature, or turn Signable on.` };
      const said = altered.length > 0 && !isRewritten ? altered.join("; ").replace(/\s+/g, " ").slice(0, 280) : undefined;
      const out = await asNextVersion(this.deps.artifacts.store, next, ARTIFACT_USER_MEMBER, now, said);
      const version = out.record.headVersion;
      const ends = sent.sign ? await this.signed(out, place, told) : undefined;
      done.at = ends?.at ?? out;
      const note = out.record.paper.published?.note;
      done.lines.push(`User published ${artifactReference(record.id, name)} · v${version}${note ? ` — ${note}` : ""}`, ...(ends?.lines ?? []));
      done.sent = { version, ...(sent.sign ? { signed: true as const } : {}) };
      const news = sent.sign ? ends?.tell ?? [] : concerned(record).filter((to) => !told.includes(to)).map((to) => ({ kind: "published" as const, to, version }));
      done.tell = [...done.tell ?? [], ...news];
    }
    for (const { by, ids } of allowed?.made ?? []) {
      const version = next.record.headVersion;
      for (const id of ids) done.outcomes[id] = { version, ...(isOut ? {} : { draft: true as const }) };
      if (!isOut) done.lines.push(`@${by} revised ${artifactReference(record.id, name)} · Draft — ${ALLOWED_CHANGE_NOTE}`);
    }
    return done;
  }

  /** The version in force with her signature. `told`: who hears of it with this very act. */
  private async signed(at: PaperAt, { at: now }: Place, told: readonly string[]): Promise<PaperDone> {
    const { record, head, inForce } = at;
    const signed = record.paper.head === "draft" ? inForce?.revision ?? head : head;
    const version = signed.version;
    const before = (await this.deps.artifacts.store.listSignatures(record.id)).filter(({ versionEventId, contentHash }) => versionEventId === signed.versionEventId && contentHash === signed.contentHash && at.from.head === versionEventId && at.from.record.headVersion === version && at.from.record.paper?.head === "published");
    const approval = computeArtifactApproval(record.requiredSigners, [...before.map(({ signer, signedAt }) => ({ signer, signedAt })), { signer: ARTIFACT_USER_MEMBER, signedAt: now }]);
    return {
      at: withSignature(at, signed, ARTIFACT_USER_MEMBER, now), outcomes: {}, lines: [`User signed ${artifactReference(record.id, record.name)} v${version} (${artifactApprovalShortLabel(approval)})`],
      tell: concerned(record, record.paper.signRequest?.by).filter((to) => !told.includes(to)).map((to) => ({ kind: "signed" as const, to, version }))
    };
  }
}

/** The Draft with the answers the message `messageId` brought picked and not sent; `at` itself when it has none of them, or is out. `messages`: those that are left. */
function withAnswersBack(at: PaperAt, messageId: string, messages: readonly ChatMessage[], now: string): PaperAt {
  const { head, record: { id: artifactId, locks, decisions: known = [], paper } } = at;
  if (paper.head !== "draft") return at;
  const unsentAgain = (decision: ArtifactDecision, cards: readonly DecisionCard[]): ArtifactDecision => {
    const { id, question, answer } = decision;
    if (!answer || sentAnswer(decision)?.messageId !== messageId) return decision;
    const before = answeredBefore(messages, `${artifactId} ${id}`, (earlier, from) => decisionsWith(cards, undefined, earlier.place, answerOf(earlier, from))?.find((one) => one.id === id)?.answer);
    // What she has changed since stays as she changed it.
    if (before && answerText(before) === answerText(answer)) return { id, question, answer: before };
    const { confirmation: _confirmed, ...picked } = answer;
    return { id, question, answer: { ...picked, messageId: "", unsent: true }, ...(before ? { sent: before } : {}) };
  };
  const cards = askedCards(head.content, locks);
  const decisions = known.map((decision) => unsentAgain(decision, cards));
  // Put back, a question has the answer it had: that one is not sent any more either.
  const removed = paper.removed?.map((question) => {
    const decision = question.was && unsentAgain(question.was.decision, [question.was.card]);
    return decision && decision !== question.was!.decision ? { ...question, was: { ...question.was!, decision } } : question;
  });
  const isSame = decisions.every((decision, index) => decision === known[index]) && !removed?.some((question, index) => question !== paper.removed![index]);
  return isSame ? at : withState(withAnswers(at, decisions, ARTIFACT_USER_MEMBER, now), { removed });
}

/** What the last earlier answer to a question that still answers it makes of it. */
function answeredBefore<T>(messages: readonly ChatMessage[], key: string, take: (answer: DecisionComment, messageId: string) => T | undefined): T | undefined {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]!;
    const answer = answersIn(message).find(({ place }) => decisionKey(place) === key);
    const taken = answer && take(answer, message.id);
    if (taken) return taken;
  }
  return undefined;
}
