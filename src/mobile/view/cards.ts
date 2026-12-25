import { sessionsMemberTitle } from "../../shared/mainSessionView";
import { PLAN_USAGE_CLI_NAMES } from "../../shared/planUsage";
import { sessionsMentionText, sessionsViewSummaryText, type SessionsViewNames } from "../../shared/sessionsViewText";
import { toolPermissionFields, type ToolPermissionField } from "../../shared/toolPermissionInput";
import { browserPermissionUse } from "../../shared/toolPermissionScope";
import type { ChatToolPermissionRequest } from "../../shared/types";
import type { ChatPage } from "../data/page";
import type { ChatList } from "../data/server";
import type { Card } from "../protocol/cards";
import type { Chat, Member } from "../protocol/chats";
import { isKind, isOwed, type OfKind, type QueueEntry } from "../queue/entry";
import { memberNamed, namesIn } from "./names";
import type { Row } from "./rows";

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
  | { kind: "over" };

/**
 * The cards of a chat as last heard: its page and the list of chats both name
 * them, and the later one says which still ask. A list that carries no cards
 * says nothing about them.
 */
export const cardsOf = (chatId: string, list: ChatList, page: ChatPage | undefined): readonly Card[] => {
  const listed = list.chats?.find((chat) => chat.id === chatId)?.pendingCards;
  const held = page?.cards ?? [];
  if (!listed || (page && page.askedAt >= (list.askedAt ?? ""))) return held;
  const ids = new Set(listed.map(({ id }) => id));
  return [...held.filter((card) => card.status !== "pending" && !ids.has(card.id)), ...listed];
};

/** Her last answer to a card, taken or not. */
export const answerTo = (cardId: string, entries: readonly QueueEntry[]): OfKind<QueueEntry, "card.answer"> | undefined =>
  entries.filter((entry) => isKind(entry, "card.answer"))
    .filter(({ payload, status }) => payload.cardId === cardId && status !== "superseded")
    .sort((left, right) => left.order - right.order).at(-1);

export const standingOf = (card: Card, entries: readonly QueueEntry[], now: number): Standing => {
  if (card.status === "answered") return card.waiting ? { kind: "waiting", words: card.outcome ?? "" } : { kind: "over" };
  const answer = answerTo(card.id, entries);
  if (!answer) return { kind: "open" };
  // Of an earlier answer a refusal says nothing about this one.
  const refusal = card.refusedAnswers?.find(({ operationId }) => operationId === answer.eventId);
  if (refusal) return { kind: "open", failure: refusal.reason || NOT_ACCEPTED };
  if (answer.status === "refused") return { kind: "open", failure: answer.lastError ? `Not taken by your server: ${answer.lastError} ${AGAIN}` : NOT_ACCEPTED };
  const isLate = isOwed(answer) ? now - Date.parse(answer.createdAt) >= OWED_MS : now - Date.parse(answer.updatedAt) >= TAKEN_MS;
  return isLate ? { kind: "open", failure: `Answer sent, but not applied yet. ${AGAIN}` } : { kind: "sent", answer: answer.payload.label };
};

const AGAIN = "You can answer again.";
const NOT_ACCEPTED = `This answer was not accepted. ${AGAIN}`;

const inAskedOrder = (left: Card, right: Card): number => left.createdAt.localeCompare(right.createdAt);

/** What still waits for her, in the order it was asked: without what she has answered on this phone, unless the answer came back. */
export const openCards = (cards: readonly Card[], entries: readonly QueueEntry[], now = Date.now()): Card[] =>
  cards.filter((card) => standingOf(card, entries, now).kind === "open").sort(inAskedOrder);

/** What waits for her in the other chats, the one with the newest activity first. */
export const waitingElsewhere = (chatId: string | undefined, chats: readonly Chat[], entries: readonly QueueEntry[], now: number): { chat: Chat; card: Card }[] =>
  chats.filter(({ id }) => id !== chatId).sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))
    .flatMap((chat) => openCards(chat.pendingCards ?? [], entries, now).map((card) => ({ chat, card })));

/** Answered, cancelled or expired, and kept with what was asked. */
export const isRecord = (card: Card): boolean => card.status === "answered" && !card.waiting && (card.kind === "choice" || card.used !== undefined);

/** The records that stand under a message: those its turn does not hold among its steps. */
export const recordsOf = (row: Row, cards: readonly Card[]): Card[] => {
  const held = new Set([...row.activityOrder?.pieces ?? [], ...row.workedOrder ?? []].map((piece) => "card" in piece ? piece.card : undefined));
  return cards.filter((card) => isRecord(card) && card.sourceMessageId === (row.messageId ?? row.id) && !held.has(card.id)).sort(inAskedOrder);
};

/** A CLI's own line about a command, which it names whole: "Codex wants to run: git push". */
const CLI_COMMAND = /^Codex (?:wants to run|Auto Review denied): (.+)$/s;

/** What a request says, each thing once, in the order it is read. */
export interface CardText {
  heading: string;
  note?: string;
  /** What it would do, as it runs: read before it is allowed. */
  fields: ToolPermissionField[];
  /** Under them: why, or what goes with it. */
  after?: string;
  /** The first message of a chat to be started. */
  message?: string;
}

/** A Claude Code tool asks to be used. */
const toolRequestOf = (card: Card): ChatToolPermissionRequest | undefined => {
  const request = card.draftOverride as Partial<ChatToolPermissionRequest> | undefined;
  return request?.kind === "toolPermission" && typeof request.toolName === "string" ? request as ChatToolPermissionRequest : undefined;
};

export const requesterOf = (card: Card, chat: Chat): Member | undefined =>
  chat.members?.find(({ id }) => id === card.requesterParticipantId) ?? (card.requesterLabel ? memberNamed(chat, card.requesterLabel) : undefined);

/** Who asks, where a sentence begins with it: a handle where the chat uses them, else its CLI. */
const nameOf = (card: Card, chat: Chat): string => {
  const member = requesterOf(card, chat);
  if (chat.mainSessionParticipantId) return member ? PLAN_USAGE_CLI_NAMES[member.kind] : "A member";
  return card.requesterLabel ?? member?.displayName ?? "A member";
};

export const textOf = (card: Card, chat: Chat): CardText => {
  const names = namesIn(chat);
  const name = nameOf(card, chat);
  const tool = toolRequestOf(card);
  if (tool) {
    const fields = toolPermissionFields(tool);
    const isSaid = !tool.reason || fields.some(({ text }) => text.trim() === tool.reason?.trim());
    return { heading: `${name} wants to ${browserPermissionUse(tool.toolName, tool.toolInput) ?? `use ${tool.toolName}`}`, fields, after: isSaid ? undefined : tool.reason };
  }
  if (card.plan) return { heading: `${name} wrote a plan`, fields: [] };
  if (card.questions) return { heading: `${name} asks`, note: sessionsViewSummaryText(card.summary, names) || undefined, fields: [] };
  if (card.kind === "choice") {
    const question = sessionsMentionText(card.summary || card.title, names);
    return { heading: question, note: card.title === "Choice" || card.title === card.summary || !card.summary ? undefined : sessionsMentionText(card.title, names), fields: [] };
  }
  const heading = sessionsViewSummaryText(card.title, names);
  const summary = sessionsViewSummaryText(card.summary, names);
  const note = heading.includes(summary) ? undefined : summary;
  if (!card.optionAnswers) return { heading, note, fields: [], message: card.details };
  const command = CLI_COMMAND.exec(card.summary)?.[1];
  if (command) return { heading, fields: [{ text: command }], after: card.details };
  return { heading, note, fields: card.details ? [{ text: card.details }] : [] };
};

/** A request in a few words, where the card itself is not drawn. */
export const cardLabel = (card: Card, names: SessionsViewNames | undefined): string => {
  const { questions, summary, title } = card;
  if (questions && questions.length > 1) return `${questions.length} questions`;
  const asked = questions ? questions[0]?.question : card.kind === "choice" ? summary : undefined;
  if (asked) return sessionsMentionText(asked, names);
  return sessionsViewSummaryText(card.optionAnswers ? summary || title : title, names) || "Request";
};

/** Who asks, beside what is asked: a handle where the chat uses them, else the title of its task. The main session is not named. */
export const askerOf = (card: Card, chat: Chat): string | undefined => {
  if (!chat.mainSessionParticipantId) return card.requesterLabel;
  const member = requesterOf(card, chat);
  return member && member.id !== chat.mainSessionParticipantId ? sessionsMemberTitle(member) : undefined;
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
