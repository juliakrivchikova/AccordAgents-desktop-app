import { decisionsNeeded } from "../../shared/artifacts";
import { isDecisionComment } from "../../shared/chatComments";
import { APPROVAL_TEXT_CHARS } from "../../shared/codexApproval";
import { choiceCardId } from "../../shared/hubCards";
import { PLAN_USAGE_CLI_NAMES } from "../../shared/planUsage";
import { sessionsMentionText, sessionsViewLabel, sessionsViewSummaryText, type SessionsViewNames } from "../../shared/sessionsViewText";
import { toolPermissionFields, type ToolPermissionField } from "../../shared/toolPermissionInput";
import { browserPermissionUse } from "../../shared/toolPermissionScope";
import { taskAge } from "../../shared/taskView";
import type { ChatToolPermissionRequest, OpenSignRequest } from "../../shared/types";
import { proposalParts } from "../../shared/userQuestions";
import type { ChatPage } from "../data/page";
import type { ChatList } from "../data/server";
import type { Card } from "../protocol/cards";
import type { Chat, Member } from "../protocol/chats";
import { sentence } from "../protocol/failures";
import { isKind, isOwed, type OfKind, type QueueEntry } from "../queue/entry";
import { memberNamed } from "./names";
import type { Row } from "./rows";
import { visible } from "./visible";
import { notYetIn } from "./waiting";

/** An answer nobody applied stops holding its card after so long: on its way, and once her server has taken it. */
const OWED_MS = 10 * 60_000;
const TAKEN_MS = 60 * 60_000;

/** How a card stands for her: her own answer lies over what the server says of it. */
export type Standing =
  /** It asks. `failure`: why it asks again. */
  | { kind: "open"; failure?: string }
  /** Her answer is on its way or not applied yet. */
  | { kind: "sent"; answer: string }
  /** Her server has an answer, from here or from elsewhere, and what it decided has still to happen. */
  | { kind: "waiting"; words: string }
  /** It keeps its record. */
  | { kind: "over" }
  /** The server names it no more: done, answered elsewhere or taken back. */
  | { kind: "gone"; answer?: string };

/** The cards of a chat, and when the server was asked for them. */
export interface HeardCards {
  cards: readonly Card[];
  askedAt?: string;
}

/**
 * The cards of a chat as last heard: its page and the list of chats both name
 * them, and the later one says which still ask. A list that carries no cards
 * says nothing about them. Undefined: neither says anything.
 */
export const cardsOf = (chatId: string, list: ChatList, page: ChatPage | undefined): HeardCards | undefined => {
  const listed = list.chats?.find((chat) => chat.id === chatId)?.pendingCards;
  if (!listed || (page && page.askedAt >= (list.askedAt ?? ""))) return page;
  const ids = new Set(listed.map(({ id }) => id));
  return { cards: [...page?.cards.filter((card) => card.status !== "pending" && !ids.has(card.id)) ?? [], ...listed], askedAt: list.askedAt };
};

/** A choice is named by the message that asks it until its answer is applied, and by itself from then on. */
export const cardNamed = (cards: readonly Card[], id: string): Card | undefined =>
  cards.find((card) => card.id === id) ?? cards.find(({ kind, sourceMessageId }) => kind === "choice" && sourceMessageId && choiceCardId(sourceMessageId) === id);

/** Her last answer to a card, taken or not. */
const answerTo = (cardId: string, entries: readonly QueueEntry[]): OfKind<QueueEntry, "card.answer"> | undefined =>
  entries.filter((entry) => isKind(entry, "card.answer"))
    .filter(({ payload, status }) => payload.cardId === cardId && status !== "superseded")
    .sort((left, right) => left.order - right.order).at(-1);

const isLate = (answer: QueueEntry, now: number): boolean =>
  isOwed(answer) ? now - Date.parse(answer.createdAt) >= OWED_MS : now - Date.parse(answer.updatedAt) >= TAKEN_MS;

const saidIn = ({ payload }: OfKind<QueueEntry, "card.answer">): string => payload.label ?? "sent";

export const standingOf = (card: Card, entries: readonly QueueEntry[], now: number): Standing => {
  if (card.status === "answered") return card.waiting ? { kind: "waiting", words: card.outcome ?? "" } : { kind: "over" };
  const answer = answerTo(card.id, entries);
  if (!answer) return { kind: "open" };
  // Of an earlier answer a refusal says nothing about this one.
  const refusal = card.refusedAnswers?.find(({ operationId }) => operationId === answer.eventId);
  if (refusal) return { kind: "open", failure: refusal.reason || NOT_ACCEPTED };
  if (answer.status === "refused") return { kind: "open", failure: answer.lastError ? `Not taken by your server: ${sentence(answer.lastError)} ${AGAIN}` : NOT_ACCEPTED };
  return isLate(answer, now) ? { kind: "open", failure: `Answer sent, but not applied yet. ${AGAIN}` } : { kind: "sent", answer: saidIn(answer) };
};

const AGAIN = "You can answer again.";
const NOT_ACCEPTED = `This answer was not accepted. ${AGAIN}`;

/** How the card of this name stands, as far as the server and this phone tell. */
export const standingAs = (id: string, cards: readonly Card[], entries: readonly QueueEntry[], now: number): Standing => {
  const card = cardNamed(cards, id);
  if (card) return standingOf(card, entries, now);
  const answer = answerTo(id, entries);
  if (!answer || answer.status === "refused") return { kind: "gone" };
  return { kind: isOwed(answer) ? "sent" : "gone", answer: saidIn(answer) };
};

/** Whether what she typed for a card can go: it is used, or the server names it no more. Until her own answer is applied it can be refused, and the card asks again, after a moment in which nothing names it. */
export const isDone = (id: string, cards: readonly Card[], entries: readonly QueueEntry[]): boolean => {
  const card = cardNamed(cards, id);
  // An applied choice has another name than the one it was asked by.
  if (card) return card.status === "answered" && !card.waiting && (card.kind !== "choice" || card.id !== id);
  return (answerTo(id, entries)?.status ?? "refused") === "refused";
};

const inAskedOrder = (left: Card, right: Card): number => left.createdAt.localeCompare(right.createdAt);

/** She answered it in its paper: that goes out as a message, and her server settles the card when it takes it. */
const isAnsweredInPaper = ({ blocksTask, createdAt }: Card, entries: readonly QueueEntry[], now: number): boolean => {
  if (blocksTask?.signs) return isSignAnswered(blocksTask.signs.artifactId, createdAt, entries, (entry) => (isOwed(entry) || entry.status === "acked") && !isLate(entry, now));
  const paper = blocksTask?.paper ?? blocksTask?.otherChatPaper;
  return paper !== undefined && entries.some((entry) => isKind(entry, "message.created") && (isOwed(entry) || entry.status === "acked") && entry.createdAt > createdAt && !isLate(entry, now)
    && entry.payload.comments?.some((comment) => isDecisionComment(comment) && comment.place.artifactId === paper.artifactId && comment.place.decisionId === paper.decisionId));
};

/** What still waits for her, in the order it was asked: without what she has answered on this phone, unless the answer came back. */
export const openCards = (cards: readonly Card[], entries: readonly QueueEntry[], now: number): Card[] =>
  cards.filter((card) => standingOf(card, entries, now).kind === "open" && !isAnsweredInPaper(card, entries, now)).sort(inAskedOrder);

/** A paper that asks, and the chat it is read in. */
interface AskingPaper {
  artifactId: string;
  name: string;
  decisionId: string;
  chatId: string;
}

/** The paper a card's question is answered in. None for one of a chat this phone does not know (it is paired for a single chat, say): that question is answered on its card. */
const paperOf = ({ blocksTask, conversationId }: Card, chats: readonly Chat[]): AskingPaper | undefined => {
  const other = blocksTask?.otherChatPaper;
  if (other) return chats.some(({ id }) => id === other.conversationId) ? { artifactId: other.artifactId, name: other.name, decisionId: other.decisionId, chatId: other.conversationId } : undefined;
  return blocksTask?.paper && { ...blocksTask.paper, chatId: conversationId };
};

/** A version of a paper a member asks her to sign. */
export interface ToSign {
  /** The request's. */
  id: string;
  artifactId: string;
  name: string;
  chatId: string;
  version: number;
  /** The member, by handle. */
  by: string;
  at: string;
}

/** What waits as she takes it: a card, a paper that asks, once for all its questions (the User, 2026-12-31), which are answered in it, or one to sign. */
export type Asked = { id: string; at: string } & (
  /** `card`: the first of a paper's. `asks`: how much it asks. */
  | { card: Card; paper?: AskingPaper & { asks: string }; sign?: undefined }
  | { sign: ToSign; card?: undefined; paper?: undefined }
);

/** She signed here, said Not now or answered in the paper after `at`: a request to sign it is over before her server says so. */
const isSignAnswered = (artifactId: string, at: string, entries: readonly QueueEntry[], isUnread: (entry: QueueEntry) => boolean): boolean =>
  entries.some((entry) => isKind(entry, "paper.act") && entry.payload.artifactId === artifactId && entry.createdAt > at && isUnread(entry));

/** What the papers of a chat still ask her to sign, as last heard: its page and the list of chats both name it, as they do the cards (cardsOf). */
export const signRequestsOf = (chatId: string, list: ChatList, page: ChatPage | undefined, entries: readonly QueueEntry[]): OpenSignRequest[] | undefined => {
  const listed = list.chats?.find((chat) => chat.id === chatId);
  const isPage = page && (!listed || page.askedAt >= (list.askedAt ?? ""));
  // The page is the later word also where it names none any more.
  const signRequests = isPage ? page.signRequests ?? (listed?.signRequests && []) : listed?.signRequests;
  const askedAt = (isPage ? page.askedAt : list.askedAt) ?? "";
  return signRequests?.filter(({ artifactId, request }) => !isSignAnswered(artifactId, request.at, entries, (entry) => notYetIn(entry, askedAt)));
};

const signsIn = ({ id: chatId, signRequests = [] }: Chat): ToSign[] =>
  signRequests.map(({ artifactId, name, request: { id, version, by, at } }) => ({ id, artifactId, name, chatId, version, by, at }));

/** The same request as a task's card asks it. None for a paper of a chat this phone does not know: as with a question (paperOf), it is answered on the card. */
const signOf = ({ blocksTask, conversationId, createdAt }: Card, chats: readonly Chat[]): ToSign | undefined => {
  const signs = blocksTask?.signs;
  if (!signs || (signs.conversationId && !chats.some(({ id }) => id === signs.conversationId))) return undefined;
  return { id: signs.requestId, artifactId: signs.artifactId, name: signs.name, chatId: signs.conversationId ?? conversationId, version: signs.version, by: blocksTask.handle, at: createdAt };
};

/** All that asks, in the order it was asked: cards, and what the papers of `chat` ask her to sign. That stands once, however many tasks ask it too. */
export const askedOnce = (asking: readonly Card[], chats: readonly Chat[], chat?: Chat): Asked[] => {
  const signs = new Map([...asking.flatMap((card) => signOf(card, chats) ?? []), ...(chat ? signsIn(chat) : [])].map((sign) => [sign.id, sign]));
  return [...asking.filter((card) => !signOf(card, chats)).flatMap((card) => askedByCard(card, asking, chats)), ...[...signs.values()].map((sign) => ({ id: sign.id, at: sign.at, sign }))]
    .sort((left, right) => left.at.localeCompare(right.at));
};

const askedByCard = (card: Card, asking: readonly Card[], chats: readonly Chat[]): Asked[] => {
  const as = { id: card.id, at: card.createdAt, card };
  const paper = paperOf(card, chats);
  if (!paper) return [as];
  const own = asking.filter((one) => paperOf(one, chats)?.artifactId === paper.artifactId);
  // On two tasks it asks by a card for each: that is one question.
  const questions = new Set(own.map((one) => paperOf(one, chats)?.decisionId));
  return own[0] === card ? [{ ...as, paper: { ...paper, asks: decisionsNeeded(questions.size) } }] : [];
};

/** The same where nothing else is said of it: in the list of chats. */
export const askedLabel = (asked: Asked, names: Names): string => {
  if (asked.sign) return `${visible(asked.sign.name)} v${asked.sign.version}`;
  return asked.paper ? `${visible(asked.paper.name)}: ${asked.paper.asks}` : cardLabel(asked.card, names);
};

/** What waits for her in the other chats, the one with the newest activity first. */
export const waitingElsewhere = (chatId: string | undefined, chats: readonly Chat[], entries: readonly QueueEntry[], now: number): { chat: Chat; asked: Asked }[] =>
  chats.filter(({ id }) => id !== chatId).sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))
    .flatMap((chat) => askedOnce(openCards(chat.pendingCards ?? [], entries, now), chats, chat).map((asked) => ({ chat, asked })));

/** Answered, cancelled or expired, and kept with what was asked. */
export const isRecord = (card: Card): boolean => card.status === "answered" && !card.waiting && (card.kind === "choice" || card.used !== undefined);

/** The used cards of a chat, kept with what was asked: by the message that asked each, and each by its own name. */
export interface CardRecords {
  asked: Readonly<Record<string, readonly Card[]>>;
  named: Readonly<Record<string, Card>>;
}

export const recordsOf = (cards: readonly Card[]): CardRecords => {
  const used = cards.filter(isRecord).sort(inAskedOrder);
  const asked: Record<string, Card[]> = {};
  for (const card of used) if (card.sourceMessageId) (asked[card.sourceMessageId] ??= []).push(card);
  return { asked, named: Object.fromEntries(used.map((card) => [card.id, card])) };
};

/** The records that stand under a message: those its turn does not hold among its steps. */
export const recordsUnder = (row: Row, { asked }: CardRecords): Card[] => {
  const held = [...row.activityOrder?.pieces ?? [], ...row.workedOrder ?? []].map((piece) => "card" in piece ? piece.card : undefined);
  return asked[row.messageId ?? row.id]?.filter(({ id }) => !held.includes(id)) ?? [];
};

/** What a request says, each thing once, in the order it is read. Nothing in it is hidden: `command` and `fields` are as they run, for `Quote` to show and to copy. */
export interface CardText {
  heading: string;
  note?: string;
  /** What it would run or open, as it is written. */
  command?: ToolPermissionField;
  /** What else goes with it. */
  fields: ToolPermissionField[];
  /** Under them: why, and where. */
  after?: string;
  /** The first message of a chat to be started. */
  message?: string;
}

/** A Claude Code tool asks to be used. */
const toolRequestOf = (card: Card): ChatToolPermissionRequest | undefined => {
  const request = card.draftOverride as Partial<ChatToolPermissionRequest> | undefined;
  return request?.kind === "toolPermission" && typeof request.toolName === "string" ? request as ChatToolPermissionRequest : undefined;
};

/** A server before the field `command` names Codex's only in its line about it. */
const COMMAND_IN_SUMMARY = /^Codex (?:wants to run|Auto Review denied): (.+)$/s;

const commandOf = ({ command, optionAnswers, summary }: Card): ToolPermissionField | undefined => {
  const text = command ?? (optionAnswers && COMMAND_IN_SUMMARY.exec(summary)?.[1]);
  return text ? { text, ...(text.length >= APPROVAL_TEXT_CHARS ? { cut: true as const } : {}) } : undefined;
};

export const requesterOf = (card: Card, chat: Chat): Member | undefined =>
  chat.members?.find(({ id }) => id === card.requesterParticipantId) ?? (card.requesterLabel ? memberNamed(chat, card.requesterLabel) : undefined);

/** Who asks, where a sentence begins with it: a handle where the chat uses them, else its CLI. */
const nameOf = (card: Card, chat: Chat): string => {
  const member = requesterOf(card, chat);
  if (chat.mainSessionParticipantId) return member ? PLAN_USAGE_CLI_NAMES[member.kind] : "A member";
  return card.requesterLabel ?? member?.displayName ?? "A member";
};

type Names = SessionsViewNames | undefined;

/** What a request is about: the app's words about a permission name nobody by handle where the chat does not, a CLI's own stay as it put them. */
const summaryOf = ({ summary, optionAnswers }: Card, names: Names): string => optionAnswers ? summary : sessionsViewSummaryText(summary, names);

export const textOf = (card: Card, chat: Chat, names: Names): CardText => {
  const { heading, note, after, message, ...written } = wordsOf(card, chat, names);
  return { ...written, heading: visible(heading), note: note && visible(note), after: after && visible(after), message: message && visible(message) };
};

const wordsOf = (card: Card, chat: Chat, names: Names): CardText => {
  const name = nameOf(card, chat);
  const tool = toolRequestOf(card);
  if (tool) {
    const all = toolPermissionFields(tool);
    const isSaid = !tool.reason || all.some(({ text }) => text.trim() === tool.reason?.trim());
    return {
      heading: `${name} wants to ${browserPermissionUse(tool.toolName, tool.toolInput) ?? `use ${tool.toolName}`}`,
      command: all.find((field) => field.name === undefined),
      fields: all.filter((field) => field.name !== undefined),
      after: isSaid ? undefined : tool.reason
    };
  }
  if (card.plan) return { heading: `${name} wrote a plan`, fields: [] };
  if (card.questions) return { heading: `${name} ${card.blocksTask?.failure ? "stopped" : "asks"}`, note: summaryOf(card, names) || undefined, fields: [] };
  if (card.kind === "choice") {
    const question = sessionsMentionText(card.summary || card.title, names);
    return { heading: question, note: card.title === "Choice" || card.title === card.summary || !card.summary ? undefined : sessionsMentionText(card.title, names), fields: [] };
  }
  const heading = sessionsViewSummaryText(card.title, names);
  const summary = summaryOf(card, names);
  const note = heading.includes(summary) ? undefined : summary;
  if (!card.optionAnswers) return { heading, note, fields: [], message: card.details };
  const command = commandOf(card);
  if (!command) return { heading, note, fields: card.details ? [{ text: card.details }] : [] };
  // The CLI's line and the lines under it name the command too.
  const { text } = command;
  const after = card.details?.startsWith(text) ? card.details.slice(text.length).trim() : card.details;
  return { heading, note: summary.includes(text) ? undefined : note, command, fields: [], after };
};

/** A member's proposal: what it says first, its one question, and a button per answer, the recommended one first. */
export const proposalOf = (card: Card): { about?: string; ask: string; question: NonNullable<Card["questions"]>[number] } | undefined => {
  const question = card.proposal && card.questions?.[0];
  return question ? { ...proposalParts(question.question), question } : undefined;
};

/** How long a card that blocks a task has waited. The others go with her next message. */
export const waitsOf = (card: Card, now: number): string | undefined => card.blocksTask && waitsSince(card.createdAt, now);
export const waitsSince = (at: string, now: number): string => `waits ${taskAge(Math.max(0, now - Date.parse(at)))}`;

/** A request in a few words, where the card itself is not drawn. */
export const cardLabel = (card: Card, names: Names): string => {
  const { questions, summary, title } = card;
  if (questions && questions.length > 1) return `${questions.length} questions`;
  const asked = questions ? proposalOf(card)?.ask ?? questions[0]?.question : card.kind === "choice" ? summary : undefined;
  if (asked) return visible(sessionsMentionText(asked, names));
  return visible((card.optionAnswers && summary) || sessionsViewSummaryText(title, names)) || "Request";
};

/** One of its answers, as this chat shows it: a member's words and the app's name nobody by handle where the chat does not, a CLI's are its own. */
export const answerLabel = ({ kind, plan, questions, optionAnswers }: Card, label: string, names: Names): string => {
  if (kind === "choice") return visible(sessionsMentionText(label, names));
  return visible(plan || questions || optionAnswers ? label : sessionsViewSummaryText(label, names));
};

/** Who asks, beside what is asked: a handle where the chat uses them, else the title of its task. The main session is not named. */
export const askerOf = (card: Card, chat: Chat, names: Names): string | undefined => {
  const { requesterLabel: label } = card;
  if (!names) return label;
  const member = requesterOf(card, chat);
  if (member) return member.id === chat.mainSessionParticipantId ? undefined : names.titleOf(member.handle);
  // One that has left the chat, or one the server names in words.
  return label?.startsWith("@") ? sessionsViewLabel(label, names) || undefined : label;
};

/** Whether an answer lets the thing happen. */
export const approves = (card: Card, option: string): boolean =>
  card.plan ? option !== card.plan.feedbackOptionId : card.optionAnswers?.[option]?.approve ?? option === "allow";

/** The answer its provider starts with. None where it is a refusal, and none for a member's removal: nothing suggests it. */
export const startingOption = (card: Card): string | undefined => {
  if (card.primaryOptionId) return card.primaryOptionId;
  const isRemoval = (card.draftOverride as { kind?: string } | undefined)?.kind === "participant_removal";
  const first = card.options[0]?.id;
  return first !== undefined && !isRemoval && approves(card, first) ? first : undefined;
};
