import type { PhoneLiveOrder } from "../../shared/liveReplyOrder";
import {
  isMainSessionTaskMessage, mainTimelineMessages, memberSessionMessages, sessionsAnsweredMemberOf, sessionsCompactionLineWords, sessionsTaskPlacement, withoutLeadingMention
} from "../../shared/mainSession";
import { firstTextLine, sessionsReplyEntry, sessionsTaskEntries, SESSIONS_UNTITLED_MEMBER, type SessionsTaskEntry } from "../../shared/mainSessionView";
import { sessionsMentionText, sessionsViewReplyText, sessionsViewText } from "../../shared/sessionsViewText";
import type { ChatMessage, ChatProviderKind } from "../../shared/types";
import { isWaitingReply } from "../../shared/waitingMessages";
import { launchOf } from "./documents";
import { kindOf } from "./kind";
import type { Row } from "./rows";
import { taskLanding, type Sessions } from "./sessions";
import { inOrder } from "./timeline";

/** A task the main session gave, or its answer to a member: one row that opens the member's session there. */
export interface WorkRow extends Omit<SessionsTaskEntry, "item"> {
  id: string;
  memberId: string;
  kind?: ChatProviderKind;
}

/** What stands over a turn: how long it runs or ran, or why it does not go on. */
export type TurnHead =
  | { is: "working"; since: string }
  | { is: "waiting" }
  | { is: "compacting" }
  /** Where its machine stands before the first step. */
  | { is: "preparing"; words: string }
  /** An older server does not say for how long. */
  | { is: "worked"; ms: number | undefined };

export type SessionItem = { id: string; row: Row } & (
  /** An answer with its steps. `tasks`: given in it. `replied`: its words went to a member, not to her. `by`: named by its mark, in a member's session. */
  | { is: "turn"; head?: TurnHead; tasks?: readonly WorkRow[]; replied?: WorkRow; by?: ChatProviderKind }
  /** Tasks whose turn is not among these messages. */
  | { is: "tasks"; tasks: readonly WorkRow[] }
  /** An answer to a member by a turn that did nothing else. */
  | { is: "replied"; replied: WorkRow }
  /** What a scheduled script wrote. */
  | { is: "script"; name: string; preview: string }
  | { is: "compaction"; words: string }
  /** What a member was asked to do. */
  | { is: "assignment"; from?: string; preview: string }
  /** Her messages, lines of the app, requests: as in every chat. */
  | { is: "row" }
);

/** The chat itself: her messages, the main session's answers and what it handed out. */
export const mainItems = (sessions: Sessions): SessionItem[] => {
  const shown = mainTimelineMessages(sessions.messages, sessions.index);
  const { tasksByReplyId, placedTaskIds } = sessionsTaskPlacement(shown, sessions.index);
  return itemsOf(sessions, shown.filter((message) => !placedTaskIds.has(message.id)), (row, message) => {
    if (isMainSessionTaskMessage(message, sessions.index)) return { is: "tasks", tasks: tasksOf(sessions, message) };
    if (row.participantId !== sessions.main.id) return { is: "row" };
    const tasks = tasksByReplyId.get(message.id)?.flatMap((task) => tasksOf(sessions, task));
    const memberId = sessionsAnsweredMemberOf(message, sessions.index);
    return memberId ? repliedTurn(sessions, row, message, memberId, tasks) : turn(sessions, row, tasks);
  });
};

/** One member's session: what it was asked, its messages, and what the main session and she wrote to it. */
export const memberItems = (sessions: Sessions, memberId: string): SessionItem[] =>
  itemsOf(sessions, memberSessionMessages(sessions.messages, memberId, sessions.index), (row, message) => {
    const batch = message.metadata?.participantRequest;
    const given = batch && batch.requesterParticipantId !== memberId ? batch.items.find((item) => item.targetParticipantId === memberId) : undefined;
    if (given) {
      return {
        is: "assignment",
        row: { ...row, content: withoutLeadingMention(row.content, given.targetHandle) },
        from: sessions.members.get(batch?.requesterParticipantId ?? "")?.title,
        preview: sessionsMentionText(firstTextLine(given.prompt), sessions.names)
      };
    }
    const item = turn(sessions, batch ? { ...row, content: withoutLeadingMention(row.content, sessions.main.handle) } : row);
    return row.participantId === sessions.main.id ? { ...item, by: sessions.main.kind } : item;
  });

type Drawn<T = SessionItem> = T extends SessionItem ? Omit<T, "id" | "row"> & { row?: Row } : never;

/** `answer` says what a member's own message is; the rest is the same in the chat and in a session. */
const itemsOf = (sessions: Sessions, shown: readonly ChatMessage[], answer: (row: Row, message: ChatMessage) => Drawn): SessionItem[] => {
  const messages = new Map(shown.map((message) => [message.id, message]));
  return inOrder(sessions.rows, sessions.messages).flatMap((row) => {
    const message = messages.get(row.id);
    // One that waits for its member's turn has no row: her message says so.
    if (!message || row.hidden || isWaitingReply(message)) return [];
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
  return { is: "row", row: row.role === "system" ? { ...row, content: sessionsViewText(row.content, names) } : row };
};

/** What the app wrote for a turn that failed or was stopped names nobody by handle; a member's own words stay as they are. */
const asRead = ({ names }: Sessions, row: Row): Row =>
  row.status === "error" ? { ...row, content: sessionsViewReplyText(row.content, row.participantLabel, names) } : row;

/** A part of a turn that wrote nothing before her next message joined it. */
const isEmptyPart = (item: Drawn, row: Row): boolean =>
  item.is === "turn" && !item.tasks && row.status !== "pending" && row.turnContinues === true && !row.content && didNothing(row);

/** No step, post or word but the answer itself. */
const didNothing = ({ activity, interimPosts, workedOrder }: Row): boolean => !activity?.length && !interimPosts?.length && !workedOrder?.length;

/** A line that stands in for words is said by the head or by the step in progress, never as an answer. */
const turn = (sessions: Sessions, row: Row, tasks?: readonly WorkRow[]): Extract<Drawn, { is: "turn" }> =>
  ({ is: "turn", row: row.liveStatus ? { ...row, content: "" } : row, head: headOf(sessions, row, tasks !== undefined), tasks });

/** "@drew is running...", "Thinking": they say no more than that it works. */
const SAYS_NOTHING = /^(thinking|running)\b|is running\.\.\.$/i;

const headOf = ({ waiting, activity, names }: Sessions, row: Row, hasTasks: boolean): TurnHead | undefined => {
  if (row.status !== "pending") {
    // The turn went on under her next message, which has its time.
    return row.turnContinues || (row.workedMs === undefined && !hasTasks) ? undefined : { is: "worked", ms: row.workedMs };
  }
  if (row.queued) return undefined;
  const memberId = row.participantId ?? "";
  if (waiting.has(memberId) && activity.runningReply.get(memberId)?.id === row.id) return { is: "waiting" };
  if (row.compacting) return { is: "compacting" };
  if (row.liveStatus && row.content && !row.activity?.length && !SAYS_NOTHING.test(row.content)) return { is: "preparing", words: sessionsViewText(row.content, names) };
  return { is: "working", since: row.startedAt ?? row.createdAt };
};

const tasksOf = (sessions: Sessions, request: ChatMessage): WorkRow[] => {
  const batch = request.metadata?.participantRequest;
  if (!batch) return [];
  const { statuses, activity, messagesById, names, waiting, members } = sessions;
  const entries = sessionsTaskEntries(request, batch, statuses, activity, messagesById, appWords(sessions), (text) => sessionsMentionText(text, names), new Set(waiting.keys()));
  return entries.map(({ item, ...entry }, position) => ({
    ...entry,
    // Whom it waits for is told by handle.
    line: entry.line && entry.status === "waiting" ? sessionsViewText(entry.line, names) : entry.line,
    id: `${request.id} ${position}`,
    memberId: item.targetParticipantId,
    messageId: taskLanding(sessions, request.id, item),
    kind: members.get(item.targetParticipantId)?.kind
  }));
};

/** The main session's answer to a member: its steps stay, its words are in that member's session, and one row leads there. */
const repliedTurn = (sessions: Sessions, row: Row, message: ChatMessage, memberId: string, tasks?: readonly WorkRow[]): Drawn => {
  const { before, answer } = splitAnswer(row);
  const member = sessions.members.get(memberId);
  const entry = sessionsReplyEntry({ ...message, content: answer }, { id: memberId, title: member?.title ?? SESSIONS_UNTITLED_MEMBER, kind: member?.kind },
    appWords(sessions), (text) => sessionsMentionText(text, sessions.names));
  const replied = entry && { ...entry, id: `${row.id} replied`, memberId };
  return replied && !tasks && row.status !== "pending" && didNothing(row) ? { is: "replied", replied } : { ...turn(sessions, row, tasks), row: before, replied };
};

const appWords = ({ names }: Sessions) => (text: string): string => sessionsViewText(text, names);

/** A finished turn's words are its answer. Of one being written, those after its newest step or card: the ones before are the turn's. */
export const splitAnswer = (row: Row): { before: Row; answer: string } => {
  const { activityOrder: order, ...rest } = row;
  const written = row.liveStatus ? "" : row.content.replace(/\r\n/g, "\n");
  if (row.status !== "pending" || !order || order.len !== written.length) return { before: { ...rest, content: "" }, answer: written };
  const steps = order.pieces.map((piece) => "text" in piece).lastIndexOf(false) + 1;
  const first = order.pieces[steps];
  const from = first && "text" in first ? first.text[0] : written.length;
  const kept: PhoneLiveOrder = { len: from, pieces: order.pieces.slice(0, steps) };
  return { before: { ...row, content: written.slice(0, from), activityOrder: kept }, answer: written.slice(from) };
};
