import { accordLaunchGoesOn } from "../../shared/accordLaunchGoesOn";
import { listedAccordsOf } from "../../shared/accordProgress";
import { buildSessionsViewIndex, MAIN_SESSION_HANDLE, sessionsFormerMembers, sessionsViewLane, type SessionsViewIndex } from "../../shared/mainSession";
import {
  latestTaskByMember, memberRunningSince, sessionsFormerMemberStatus, sessionsMemberActivity, sessionsMemberDetail, sessionsMemberStatus, sessionsMemberStatusLabel,
  sessionsMemberTitle, sessionsMembersWaitingOnOwnRequests, sessionsMembersWaitingSince, sessionsOwnRequestWaitLabel, sessionsTaskRunningSince, titleTaskByMember,
  SESSIONS_REMOVED_MEMBER_DETAIL, SESSIONS_WORK_STATUS_LABELS,
  type SessionsMemberActivity, type SessionsMemberTask, type SessionsOwnRequestWait, type SessionsWorkStatus
} from "../../shared/mainSessionView";
import { buildChatParticipantStatusMap } from "../../shared/chatRosterStatus";
import { waitingApprovalOfCard } from "../../shared/mobileControlCards";
import { PLAN_USAGE_CLI_NAMES } from "../../shared/planUsage";
import { sessionsViewText, type SessionsViewNames } from "../../shared/sessionsViewText";
import { overRunningReplies } from "../../shared/timelineBottom";
import type { ChatParticipantRosterStatus } from "../../shared/chatParticipantStatus";
import type { ChatMessage, ChatParticipantRequestItem, ChatProviderKind, Conversation } from "../../shared/types";
import { isWaitingReply } from "../../shared/waitingMessages";
import type { Card } from "../protocol/cards";
import type { Chat, Member } from "../protocol/chats";
import type { Accord, ChatDocuments } from "./documents";
import { messagesOf } from "./message";
import { bare, namesIn } from "./names";
import { withListed, type Row } from "./rows";

/** Another member of a chat with a main session. Its task names it there. */
export interface SessionMember {
  id: string;
  title: string;
  /** Never shown: what the members call it in their texts. */
  handle: string;
  /** Unknown for one that left before any task of it named its provider. */
  kind?: ChatProviderKind;
  /** Absent once it was removed from the chat. */
  member?: Member;
}

/** What the open chat with a main session is, worked out once from its rows for every screen that shows a part of it. */
export interface Sessions {
  chat: Chat;
  main: Pick<Member, "id" | "handle"> & Partial<Pick<Member, "kind">>;
  /** By id, removed ones among them. */
  members: ReadonlyMap<string, SessionMember>;
  /** Those a timeline can show. */
  rows: readonly Row[];
  /** Every row, and the turns that go on above them, as the shared rules read them. */
  messages: readonly ChatMessage[];
  messagesById: ReadonlyMap<string, ChatMessage>;
  answers: Answers;
  index: SessionsViewIndex;
  names?: SessionsViewNames;
  statuses: ReadonlyMap<string, ChatParticipantRosterStatus>;
  activity: SessionsMemberActivity;
  /** The members her cards hold up, and since when. */
  waiting: ReadonlyMap<string, string>;
  /** The members that wait for answers to their own requests. */
  asking: ReadonlyMap<string, SessionsOwnRequestWait>;
  tasks: ReadonlyMap<string, SessionsMemberTask>;
}

/** Undefined for a chat from before the main session. `waiting`: the cards of the chat she has still to answer. `apart`: rows no timeline shows. */
export const sessionsOf = (chat: Chat, rows: readonly Row[], waiting: readonly Card[], apart: Readonly<Record<string, true>> = {}): Sessions | undefined => {
  const mainId = chat.mainSessionParticipantId;
  if (!mainId) return undefined;
  const all = withListed(rows, chat);
  const plain = messagesOf(all, waiting);
  const statuses = statusesOf(chat, all, plain);
  const answers = answersIn(plain);
  const messages = withTaskEnds(plain, new Set([...statuses.keys()].filter((id) => statuses.get(id) === "pending")), answers);
  const messagesById = new Map(messages.map((message) => [message.id, message]));
  const present = chat.members ?? [];
  const named = titleTaskByMember(messages);
  const titled = (member: { id: string; handle: string; kind?: ChatProviderKind; taskTitle?: string }): SessionMember =>
    ({ id: member.id, handle: member.handle, kind: member.kind, title: sessionsMemberTitle(member, named.get(member.id)?.item) });
  const members = [
    ...sessionsFormerMembers(messages, present, mainId).map(titled),
    ...present.filter((member) => member.id !== mainId).map((member) => ({ ...titled(member), member }))
  ];
  return {
    chat,
    main: present.find((member) => member.id === mainId) ?? { id: mainId, handle: MAIN_SESSION_HANDLE },
    members: new Map(members.map((member) => [member.id, member])),
    rows: rows.filter((row) => !(row.id in apart) && hasRow(messagesById.get(row.id)!)),
    messages,
    messagesById,
    answers,
    index: buildSessionsViewIndex(messages, mainId),
    names: namesIn(chat, messages),
    statuses,
    activity: sessionsMemberActivity(messages),
    waiting: sessionsMembersWaitingSince(messages, waiting.map(waitingApprovalOfCard)),
    asking: sessionsMembersWaitingOnOwnRequests(messages),
    tasks: latestTaskByMember(messages)
  };
};

/** The Accords listed with the sessions: the desktop's, but for a finished one she closed into the chat. */
export const accordsListed = ({ chat, messages, waiting }: Sessions, { accords, pinned }: ChatDocuments): Accord[] =>
  listedAccordsOf(Object.values(accords), (launchId) => accordLaunchGoesOn(launchId, messages, chat.members ?? [], waiting))
    .filter(({ launchId, progress }) => !progress.over || launchId === pinned?.launchId);

/**
 * What each member does now, or how its last answer ended, by the computer's
 * rule. An answer left running from before its member's later one is over, and
 * one hidden as it ended never began: she took her message back.
 */
export const statusesOf = (chat: Chat, rows: readonly Row[], messages: readonly ChatMessage[]): ReadonlyMap<string, ChatParticipantRosterStatus> => {
  const over = overRunningReplies(messages);
  const known = messages.filter(({ id, status, metadata }) => !over.has(id) && !(status === "error" && metadata?.hiddenFromTimeline));
  // The rule counts the runs of members; an older server names no run, and a member it lists by handle has its id in its messages alone.
  const participants = [...chat.members ?? [], ...known.flatMap(({ participantId }) => participantId ? [{ id: participantId }] : [])];
  const named = known.map((message) => message.status === "pending" ? { ...message, metadata: { ...message.metadata, runId: message.metadata?.runId ?? message.id } } : message);
  const compacting = new Set(rows.flatMap((row) => row.compacting && !over.has(row.id) ? row.participantId ?? [] : []));
  return buildChatParticipantStatusMap({ metadata: { participants }, messages: named } as unknown as Conversation, undefined, compacting);
};

/** One that waits for its member's turn has no row: the message it answers says so. */
const hasRow = (message: ChatMessage): boolean => !message.metadata?.hiddenFromTimeline && !isWaitingReply(message);

/** The last answer of each member to each message, or to the task its mark names: one that others' answers resumed has another message before it. What it asks others in the middle of its turn is none, nor what it adds after its answer. */
export type Answers = ReadonlyMap<string, ChatMessage>;

const answerKey = (messageId: string | undefined, memberId: string | undefined): string => `${messageId} ${memberId}`;

const answersIn = (messages: readonly ChatMessage[]): Answers => new Map(messages
  .filter((message) => message.role === "participant" && !message.metadata?.participantRequest && message.metadata?.requestAnswer?.state !== "follow-up")
  .map((message) => [answerKey(message.metadata?.requestAnswer?.requestMessageId ?? message.metadata?.sourceMessageId, message.participantId), message]));

/**
 * Tasks as they stand now. A message above the newest page is not read again,
 * so the task it gave would run for ever: the member's own answer to it is
 * newer and says how it ended. Not while the member waits for her, nor while
 * that answer waits for requests of its own, or goes on after a message that
 * joined it: a later one ends the task.
 */
export const withTaskEnds = (messages: readonly ChatMessage[], waiting: ReadonlySet<string>, answers = answersIn(messages)): ChatMessage[] => {
  const byId = new Map(messages.map((message) => [message.id, message]));
  const asItStands = (item: ChatParticipantRequestItem, requestId: string): ChatParticipantRequestItem => {
    if (item.status !== "running" || waiting.has(item.targetParticipantId)) return item;
    const last = answers.get(answerKey(requestId, item.targetParticipantId));
    const answer = last?.metadata?.requestAnswer ? last : byId.get(item.replyMessageId ?? "") ?? last;
    const { requestAnswer: mark, terminalReason, turnContinues } = answer?.metadata ?? {};
    if (!answer || answer.status === "pending" || turnContinues || mark?.state === "interim") return item;
    const ended = { ...item, replyMessageId: answer.id };
    if (mark?.state !== "ended" && answer.status !== "error") return { ...ended, status: "answered" };
    const isCut = mark?.state === "ended" ? mark.reason !== "failed" : terminalReason === "user-stopped";
    return isCut ? { ...ended, status: "interrupted" } : { ...ended, status: "failed", error: item.error ?? answer.content };
  };
  return messages.map((message) => {
    const batch = message.metadata?.participantRequest;
    return batch ? { ...message, metadata: { ...message.metadata, participantRequest: { ...batch, items: batch.items.map((item) => asItStands(item, message.id)) } } } : message;
  });
};

/** The member whose session a message stands in; undefined: it stands in the chat itself. */
export const sessionHolding = (sessions: Sessions, messageId: string): string | undefined => {
  const message = sessions.messagesById.get(messageId);
  const lane = message && sessionsViewLane(message, sessions.index);
  return lane?.kind === "member" && sessions.members.has(lane.participantId) ? lane.participantId : undefined;
};

/** Where a tap on a task goes: its answer, one on its way, or else the task itself. */
export const taskLanding = ({ messagesById, answers }: Pick<Sessions, "messagesById" | "answers">, requestId: string, item: Pick<ChatParticipantRequestItem, "replyMessageId" | "targetParticipantId">): string => {
  const id = item.replyMessageId ?? answers.get(answerKey(requestId, item.targetParticipantId))?.id;
  const answer = id && messagesById.get(id);
  // One above the messages this phone holds is looked for.
  return id && (!answer || hasRow(answer)) ? id : requestId;
};

/** Whom an `@handle` in a text means, for the chip that stands for it. Undefined: the main session, or nobody here. */
export const memberNamed = (sessions: Sessions, handle: string): LinkedMember | undefined =>
  // One in the chat stands behind a removed one of the same handle.
  linkedMember(sessions, [...sessions.members.values()].filter((candidate) => bare(candidate.handle) === bare(handle)).at(-1)?.id);

/** A member and where its session opens: at its latest task. */
export type LinkedMember = SessionMember & { messageId?: string };

export const linkedMember = (sessions: Sessions, memberId: string | undefined): LinkedMember | undefined => {
  const member = sessions.members.get(memberId ?? "");
  const task = member && sessions.tasks.get(member.id);
  return member && { ...member, messageId: task && taskLanding(sessions, task.messageId, task.item) };
};

/** How a member's session stands: the line under its title. */
export interface SessionState {
  /** What it runs on and where; for one that left, that it did. */
  detail: string;
  status: SessionsWorkStatus;
  /** Nothing for one that has nothing to do. */
  words?: string;
  /** While it runs. */
  since?: string;
}

export const sessionState = (sessions: Sessions, { id, member }: SessionMember): SessionState => {
  const task = sessions.tasks.get(id)?.item;
  if (!member) {
    const status = sessionsFormerMemberStatus(task);
    return { detail: SESSIONS_REMOVED_MEMBER_DETAIL, status, ...wordsOf(status) };
  }
  const doing = sessions.statuses.get(id);
  const asking = sessions.asking.get(id);
  const status = sessionsMemberStatus(doing, task, sessions.activity.finishedAt.get(id), sessions.waiting.has(id), asking !== undefined);
  const waitsForOthers = asking && status === "waiting" && !sessions.waiting.has(id) && doing !== "pending";
  const since = status === "running" ? memberRunningSince(id, sessions.messages) ?? (task && sessionsTaskRunningSince(task, sessions.messages)) : undefined;
  return {
    detail: [detailOf(member), placeOf(member)].filter(Boolean).join(", "),
    status,
    ...wordsOf(status, waitsForOthers ? sessionsViewText(sessionsOwnRequestWaitLabel(asking), sessions.names) : sessionsMemberStatusLabel(doing, status)),
    since
  };
};

const wordsOf = (status: SessionsWorkStatus, own?: string): Pick<SessionState, "words"> =>
  status === "idle" ? {} : { words: own ?? SESSIONS_WORK_STATUS_LABELS[status] };

const detailOf = ({ kind, runtime, participant }: Member): string =>
  sessionsMemberDetail({ provider: PLAN_USAGE_CLI_NAMES[kind], model: runtime?.model ?? participant?.model, effort: runtime?.effort, mode: runtime?.mode }, ", ");

/** Where it runs. */
export const placeOf = ({ homeMachineId, homeMachineName, cloudRun }: Partial<Member>): string =>
  homeMachineId ? homeMachineName ?? "Another machine" : cloudRun ? "Cloud run" : "This computer";
