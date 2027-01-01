import type { PhoneLiveOrder } from "../../shared/liveReplyOrder";
import {
  isMainSessionTaskMessage, isMainTimelineMessage, memberSessionMessages, sessionsAnsweredMemberOf, sessionsCompactionLineWords, sessionsTaskPlacement, withoutLeadingMention
} from "../../shared/mainSession";
import { firstTextLine, sessionsReplyEntry, sessionsRequestTitle, SESSIONS_UNTITLED_MEMBER } from "../../shared/mainSessionView";
import { sessionsMessageText, sessionsTaskEntries, type SessionsTaskEntry } from "../../shared/sessionsTaskEntries";
import { sessionsMentionText, sessionsViewReplyText, sessionsViewText } from "../../shared/sessionsViewText";
import type { ChatMessage, ChatParticipantRequestItem, ChatProviderKind } from "../../shared/types";
import { isWaitingReply } from "../../shared/waitingMessages";
import type { Card } from "../protocol/cards";
import { isRecord } from "./cards";
import { launchOf } from "./documents";
import { kindOf } from "./kind";
import { wordsIn } from "./names";
import type { Row } from "./rows";
import { linkedMember, taskLanding, type LinkedMember, type Sessions } from "./sessions";
import { inOrder } from "./timeline";
import { stateOf, writtenIn } from "./turn";

/** A task the main session gave, what it wrote to a member, or its answer to one: one row that opens the member's session there. */
export interface WorkRow extends Omit<SessionsTaskEntry, "item"> {
  id: string;
  memberId: string;
  kind?: ChatProviderKind;
  /** The member is at work on it, and her Stop here stops that member. Never on a message: it would end the member's own work. */
  canStop?: boolean;
}

/** What stands over a turn: how long it runs or ran, or why it does not go on. */
export type TurnHead =
  | { is: "working"; since: string }
  | { is: "waiting" }
  /** Its context is compacted, or where its machine stands before the first step; then also how long it takes. */
  | { is: "said"; words: string; since?: string }
  /** An older server does not say for how long. */
  | { is: "worked"; ms: number | undefined };

export type SessionItem = { id: string; row: Row } & (
  /** An answer with its steps. `tasks`: given in it. `replied`: its words went to a member, not to her. `by`: named by its mark, in a member's session. `handled`: whose message it is about. */
  | { is: "turn"; head?: TurnHead; handled?: readonly LinkedMember[]; tasks?: readonly WorkRow[]; replied?: WorkRow; by?: ChatProviderKind }
  /** Tasks whose turn is not among these messages. */
  | { is: "tasks"; tasks: readonly WorkRow[] }
  /** A used card of a member. */
  | { is: "asked"; cardId: string }
  /** What a scheduled script wrote. */
  | { is: "script"; name: string; preview: string }
  | { is: "compaction"; words: string }
  /** Her messages, lines of the app, requests: as in every chat. */
  | { is: "row" }
);

/** The chat itself: her messages, the main session's answers, what it handed out, and what she decided for its members. */
export const mainItems = (sessions: Sessions, cards: readonly Card[]): SessionItem[] => {
  const { rows, messagesById, index, main } = sessions;
  const shown = rows.map((row) => messagesById.get(row.id)!).filter((message) => isMainTimelineMessage(message, index));
  const { tasksByReplyId, placedTaskIds } = sessionsTaskPlacement(shown, index);
  return itemsOf(sessions, shown.filter((message) => !placedTaskIds.has(message.id)), (row, message) => {
    if (isMainSessionTaskMessage(message, index)) return { is: "tasks", tasks: tasksOf(sessions, message) };
    if (row.participantId !== main.id) return { is: "row" };
    const tasks = tasksByReplyId.get(message.id)?.flatMap((task) => tasksOf(sessions, task));
    const memberId = sessionsAnsweredMemberOf(message, index);
    return memberId ? repliedTurn(sessions, row, message, memberId, tasks) : { ...turn(sessions, row, tasks), handled: handledIn(sessions, row) };
  }, askedIn(sessions, cards));
};

const handledIn = (sessions: Sessions, row: Row): LinkedMember[] | undefined => {
  const members = row.handledMemberIds?.flatMap((id) => linkedMember(sessions, id) ?? []);
  return members?.length ? members : undefined;
};

/** The members' turns are in their sessions; what they asked her stands here too, where it was asked, once she has answered. */
const askedIn = ({ rows, messagesById, index }: Sessions, cards: readonly Card[]): SessionItem[] => {
  const byId = new Map(rows.map((row) => [row.id, row]));
  return cards.filter(isRecord).flatMap(({ id, sourceMessageId = "", createdAt }) => {
    const row = byId.get(sourceMessageId);
    return row && !isMainTimelineMessage(messagesById.get(row.id)!, index) ? [{ is: "asked", id, cardId: id, row: { ...row, id, createdAt } }] : [];
  });
};

/** One member's session: what it was asked, its messages, and what the main session and she wrote to it. */
export const memberItems = (sessions: Sessions, memberId: string): SessionItem[] =>
  itemsOf(sessions, memberSessionMessages(sessions.messages, memberId, sessions.index), (row, message) => {
    const batch = message.metadata?.participantRequest;
    const given = batch && batch.requesterParticipantId !== memberId ? batch.items.find((item) => item.targetParticipantId === memberId) : undefined;
    if (batch && given) {
      const content = partOf(row.content, batch.items, given);
      // In the look and the words of a message from another chat (the User, 2026-12-26).
      const requester = batch.requesterParticipantId === sessions.main.id ? undefined : { title: sessions.members.get(batch.requesterParticipantId)?.title };
      return { is: "row", row: { ...row, role: "system", content: `${sessionsRequestTitle(requester)}:\n\n${content}` } };
    }
    const item = turn(sessions, batch ? { ...row, content: withoutLeadingMention(row.content, sessions.main.handle) } : row);
    return row.participantId === sessions.main.id ? { ...item, by: sessions.main.kind } : item;
  }, [], memberId);

/**
 * A request holds the tasks of all it asks in one text, each behind its
 * member's handle. This member's part of it; all of it where the parts cannot
 * be told by their first lines.
 */
const partOf = (text: string, items: readonly ChatParticipantRequestItem[], wanted: ChatParticipantRequestItem): string => {
  const starts: number[] = [];
  for (const { targetHandle, prompt } of items) {
    const mark = `@${targetHandle} `;
    let at = text.indexOf(mark, starts.at(-1));
    while (at >= 0 && !((at === 0 || text[at - 1] === "\n") && firstTextLine(text.slice(at + mark.length)) === prompt)) at = text.indexOf(mark, at + 1);
    if (at < 0) return withoutLeadingMention(text, wanted.targetHandle);
    starts.push(at);
  }
  const place = items.indexOf(wanted);
  return withoutLeadingMention(text.slice(starts[place], starts[place + 1]).trimEnd(), wanted.targetHandle);
};

type Drawn<T = SessionItem> = T extends SessionItem ? Omit<T, "id" | "row"> & { row?: Row } : never;

/** `answer` says what a member's own message is; the rest is the same in the chat and in a session. `more`: what stands among them and is no message. */
const itemsOf = (sessions: Sessions, shown: readonly ChatMessage[], answer: (row: Row, message: ChatMessage) => Drawn, more: readonly SessionItem[] = [], memberId?: string): SessionItem[] => {
  const messages = new Map(shown.map((message) => [message.id, message]));
  const others = new Map(more.map((item) => [item.id, item]));
  return inOrder([...sessions.rows, ...more.map((item) => item.row)], sessions.messages, memberId).flatMap((row) => {
    const message = messages.get(row.id);
    if (!message) return others.get(row.id) ?? [];
    // One that waits for its member's turn has no row: her message says so.
    if (row.hidden || isWaitingReply(message)) return [];
    const drawn = row.role === "participant" && !row.script && kindOf(row) === "message" && !launchOf(row) ? answer(asRead(sessions, row), message) : otherOf(sessions, row, message);
    return drawn && !isEmptyPart(drawn, row) ? [{ row, ...drawn, id: row.id }] : [];
  });
};

const otherOf = (sessions: Sessions, row: Row, message: ChatMessage): Drawn | undefined => {
  const { names, main } = sessions;
  if (row.script) {
    const content = withoutLeadingMention(row.content, main.handle);
    return { is: "script", row: { ...row, content }, name: row.participantLabel ?? "Scheduled task", preview: sessionsMentionText(firstTextLine(content), names) };
  }
  if (row.compaction) {
    const words = sessionsCompactionLineWords(message, sessions.chat.members);
    return words ? { is: "compaction", words } : undefined;
  }
  if (row.role === "you" && !launchOf(row)) return { is: "row", row: { ...row, content: withoutLeadingMention(row.content, main.handle) } };
  // A document's note is read from its sentence as it was written; its row words it itself.
  return { is: "row", row: row.role === "system" && kindOf(row) !== "document" ? { ...row, content: wordsIn(names, row.content) } : row };
};

/** What the app wrote for a turn that failed or was stopped names nobody by handle; a member's own words stay as they are. */
const asRead = ({ names }: Sessions, row: Row): Row =>
  row.status === "error" ? { ...row, content: sessionsViewReplyText(row.content, row.participantLabel, names) } : row;

/** A part of a turn that wrote nothing before her next message joined it. */
const isEmptyPart = (item: Drawn, row: Row): boolean =>
  item.is === "turn" && !item.tasks && !item.handled && row.status !== "pending" && row.turnContinues === true && !row.content && didNothing(row);

/** No step, post or word but the answer itself. */
const didNothing = ({ activity, interimPosts, workedOrder }: Row): boolean => !activity?.length && !interimPosts?.length && !workedOrder?.length;

/** A line that stands in for words is said by the head or by the step in progress, never as an answer. */
const turn = (sessions: Sessions, row: Row, tasks?: readonly WorkRow[]): Extract<Drawn, { is: "turn" }> =>
  ({ is: "turn", row: row.liveStatus ? { ...row, content: "" } : row, head: headOf(sessions, row, tasks !== undefined), tasks });

/** `always`: a finished turn has a head also where the server did not say how long it took. */
const headOf = ({ waiting, activity, names }: Sessions, row: Row, always: boolean): TurnHead | undefined => {
  if (row.status !== "pending") {
    // A part of a turn that went on under the next message says its own time (one from before the User asked for it has none).
    return row.workedMs === undefined && (row.turnContinues || !always) ? undefined : { is: "worked", ms: row.workedMs };
  }
  if (row.queued) return undefined;
  const memberId = row.participantId ?? "";
  if (waiting.has(memberId) && activity.runningReply.get(memberId)?.id === row.id) return { is: "waiting" };
  const state = stateOf(row);
  const since = row.startedAt ?? row.createdAt;
  return state.is === "said" ? { is: "said", words: sessionsViewText(state.words, names), since: row.compacting ? undefined : since } : { is: "working", since };
};

const tasksOf = (sessions: Sessions, request: ChatMessage): WorkRow[] => {
  const batch = request.metadata?.participantRequest;
  if (!batch) return [];
  const { statuses, activity, messagesById, names, waiting, members } = sessions;
  const entries = sessionsTaskEntries(request, batch, statuses, activity, messagesById, (id) => members.get(id)?.title ?? SESSIONS_UNTITLED_MEMBER,
    appWords(sessions), (text) => sessionsMentionText(text, names), new Set(waiting.keys()));
  return entries.map(({ item, ...entry }, position) => ({
    ...entry,
    // Its first line named the member alone: the rest is in the request's own text.
    ...(entry.messageText === "" ? { messageText: sessionsMentionText(sessionsMessageText(partOf(request.content, batch.items, item), item.targetHandle), names) } : {}),
    // Whom it waits for is told by handle.
    line: entry.line && entry.status === "waiting" ? sessionsViewText(entry.line, names) : entry.line,
    id: `${request.id} ${position}`,
    memberId: item.targetParticipantId,
    messageId: taskLanding(sessions, request.id, item),
    kind: members.get(item.targetParticipantId)?.kind,
    // One that waits for her leave to begin runs nothing yet: Stop would end what the member does meanwhile.
    canStop: entry.messageText === undefined && (entry.status === "running" || (entry.status === "waiting" && item.status !== "pending_approval"))
  }));
};

/** The main session's answer to a member: its steps stay, its words are in that member's session, and one row leads there. */
const repliedTurn = (sessions: Sessions, row: Row, message: ChatMessage, memberId: string, tasks?: readonly WorkRow[]): Drawn => {
  const { before, answer } = splitAnswer(row);
  const member = sessions.members.get(memberId);
  const entry = sessionsReplyEntry({ ...message, content: answer }, { id: memberId, title: member?.title ?? SESSIONS_UNTITLED_MEMBER, kind: member?.kind },
    appWords(sessions), (text) => sessionsMentionText(text, sessions.names));
  return { is: "turn", row: before, head: headOf(sessions, row, true), tasks, replied: entry && { ...entry, id: `${row.id} replied`, memberId } };
};

const appWords = ({ names }: Sessions) => (text: string): string => sessionsViewText(text, names);

/** A finished turn's words are its answer. Of one being written, those after its newest step or card: the ones before are the turn's. */
export const splitAnswer = (row: Row): { before: Row; answer: string } => {
  const { activityOrder: order, ...rest } = row;
  const written = writtenIn(row);
  if (row.status !== "pending" || !order || order.len !== written.length) return { before: { ...rest, content: "" }, answer: written };
  const steps = order.pieces.map((piece) => "text" in piece).lastIndexOf(false) + 1;
  const first = order.pieces[steps];
  const from = first && "text" in first ? first.text[0] : written.length;
  const kept: PhoneLiveOrder = { len: from, pieces: order.pieces.slice(0, steps) };
  return { before: { ...row, content: written.slice(0, from), activityOrder: kept }, answer: written.slice(from) };
};
