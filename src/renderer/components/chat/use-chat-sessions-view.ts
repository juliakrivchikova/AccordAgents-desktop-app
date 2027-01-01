import { useMemo, useRef } from "react";

import {
  buildSessionsViewIndex,
  isMainTimelineMemberChanges,
  isMainTimelineMessage,
  mainSessionParticipantId,
  sessionsAnsweredMemberOf,
  sessionsFormerMembers,
  sessionsTaskPlacement,
  sessionsViewLane,
  type SessionsFormerMember,
  type SessionsViewIndex,
  type SessionsViewLane
} from "../../../shared/mainSession";
import {
  isMainSessionDelegationRosterCard,
  latestTaskByMember,
  memberCardMessages,
  sessionsFormerMemberStatus,
  sessionsMemberActivity,
  sessionsMemberRows,
  sessionsMembersWaitingOnOwnRequests,
  sessionsMembersWaitingSince,
  sessionsMemberTitle,
  sessionsRunningCount,
  sessionsReplyEntry,
  titleTaskByMember,
  type SessionsMemberActivity,
  type SessionsMemberRow,
  type SessionsMemberTask,
  type SessionsOwnRequestWait,
  type SessionsReplyEntry,
  type SessionsWorkStatus
} from "../../../shared/mainSessionView";
import { sessionsTaskEntries, type SessionsTaskEntry } from "../../../shared/sessionsTaskEntries";
import { sessionsMentionText, sessionsViewNames, sessionsViewText } from "../../../shared/sessionsViewText";
import type { ChatAppToolApproval, ChatMessage, ChatParticipant, ChatViewMode, Conversation } from "../../../shared/types";
import type { ChatParticipantRosterStatus } from "./chat-roster-status";
import { isWaitingReply, waitingMessagesOfAll } from "../../../shared/waitingMessages";
import { chatWaitingLines, type ChatWaitingLine } from "./chat-waiting-message";
import { isChatMessageHiddenInSessions } from "./chat-thread-data";

export { useChatSessionsChrome } from "./use-chat-sessions-chrome";

/** A member no longer in the chat, listed read-only under "Removed". */
export interface SessionsFormerRow {
  member: SessionsFormerMember;
  title: string;
  status: SessionsWorkStatus;
  task?: SessionsMemberTask;
}

/** Everything the sessions view shows, worked out once per change of the
 *  loaded chat (docs/main-session.md, shared/mainSession.ts). */
export interface ChatSessionsView {
  mainSessionId: string;
  index: SessionsViewIndex;
  /** The main timeline's messages: the User and the main session, and
   *  members' choice cards, open or answered. The main session's tasks are inside
   *  the replies of the turns that gave them (workByReplyId); a task whose
   *  reply is not loaded is here on its own. */
  mainMessages: ChatMessage[];
  /** Members' messages on the main timeline only for their card: a choice,
   *  waiting or answered (it is in the member's session too), or a mention
   *  question still open. */
  cardMessageIds: ReadonlySet<string>;
  /** Members' finished turns on the main timeline only for the files they changed. */
  changesMessageIds: ReadonlySet<string>;
  /** The main session's answers to members' requests, each shown on the main
   *  timeline as a "Replied" row in place of its text, by the answer's id. */
  repliedByMessageId: ReadonlyMap<string, SessionsReplyEntry>;
  messagesById: ReadonlyMap<string, ChatMessage>;
  tasksByMember: ReadonlyMap<string, SessionsMemberTask>;
  /** Members a card waits on the User for: "Waiting for you" while they run. */
  waitingForUser: ReadonlySet<string>;
  /** When each of them began to wait. */
  waitingSince: ReadonlyMap<string, string>;
  /** Members whose task waits on requests they made, whom for. */
  ownRequestWaits: ReadonlyMap<string, SessionsOwnRequestWait>;
  activity: SessionsMemberActivity;
  /** The runs it reads as live (its rows' and the tasks' states agree). */
  liveRunIds?: ReadonlySet<string>;
  /** Each request message's tasks, by the message's id. */
  taskEntriesByMessageId: ReadonlyMap<string, readonly SessionsTaskEntry[]>;
  /** The tasks shown inside a reply of the main session, by the reply's id. */
  workByReplyId: ReadonlyMap<string, readonly SessionsTaskEntry[]>;
  memberRows: { current: SessionsMemberRow[]; previous: SessionsMemberRow[] };
  formerRows: SessionsFormerRow[];
  runningMemberCount: number;
  /** A member's (or former member's) title: the short title of the task
   *  it is named by (titleTaskByMember: its delegation's, else its first). */
  memberTitle: (participantId: string) => string;
  isFormerMember: (participantId: string) => boolean;
  laneOf: (message: ChatMessage) => SessionsViewLane;
  /** The messages not taken yet, by message id: a line for each member that
   *  has not taken one, saying who when it went to several. */
  waiting: ReadonlyMap<string, readonly ChatWaitingLine[]>;
  /** A card the sessions view does not show: the member a delegation added. */
  hidesApproval: (approval: ChatAppToolApproval) => boolean;
}

const NO_ENTRIES: readonly SessionsTaskEntry[] = [];
const NO_WAITING: ReadonlyMap<string, string> = new Map();
const NO_OWN_REQUEST_WAITS: ReadonlyMap<string, SessionsOwnRequestWait> = new Map();

export interface SignatureCache<T> {
  getOrCompute: (key: string, signature: string, value: () => T) => T;
  retain: (activeKeys: ReadonlySet<string>) => void;
  clear: () => void;
  size: () => number;
}

/** Keeps each value's identity while its signature is the same, pruned to
 *  active keys via retain() so deleted/paged-out entries are released. */
export function createSignatureCache<T>(): SignatureCache<T> {
  const map = new Map<string, { signature: string; value: T }>();
  return {
    getOrCompute: (key, signature, value) => {
      const known = map.get(key);
      if (known && known.signature === signature) {
        return known.value;
      }
      const next = value();
      map.set(key, { signature, value: next });
      return next;
    },
    retain: (activeKeys) => {
      for (const key of map.keys()) {
        if (!activeKeys.has(key)) {
          map.delete(key);
        }
      }
    },
    clear: () => {
      map.clear();
    },
    size: () => map.size
  };
}

function useSignatureCache<T>(): SignatureCache<T> {
  const cache = useRef<SignatureCache<T> | undefined>();
  if (!cache.current) {
    cache.current = createSignatureCache<T>();
  }
  return cache.current;
}

function replySignature(entry: SessionsReplyEntry): string {
  return [entry.participantId, entry.title, entry.kind, entry.status, entry.since, entry.durationMs, entry.line, entry.lineMuted].join("\u0001");
}

function entriesSignature(entries: readonly SessionsTaskEntry[]): string {
  return entries.map((entry) =>
    [entry.messageId, entry.item.targetParticipantId, entry.item.replyMessageId, entry.title, entry.messageText, entry.status, entry.since, entry.durationMs, entry.line, entry.followUpLine].join("\u0001")
  ).join("\u0002");
}

export function useChatSessionsView(input: {
  conversation: Conversation;
  view: ChatViewMode;
  participants: ChatParticipant[];
  participantStatusById: ReadonlyMap<string, ChatParticipantRosterStatus>;
  /** The runs this computer holds live (activeRunSummaryForConversation):
   *  a member's reply of any other run is not the one it works on now. */
  liveRunIds?: readonly string[];
}): ChatSessionsView | undefined {
  const { conversation, view, participants, participantStatusById } = input;
  const mainId = view === "sessions" ? mainSessionParticipantId(conversation.metadata) : undefined;
  const cached = useSignatureCache<readonly SessionsTaskEntry[]>();
  const cachedReply = useSignatureCache<SessionsReplyEntry>();
  const cachedWaiting = useSignatureCache<readonly ChatWaitingLine[]>();

  const placement = useMemo(() => {
    if (!mainId) return undefined;
    const messages = conversation.messages;
    const index = buildSessionsViewIndex(messages, mainId);
    // A reply that has not started has no row: the message it answers says so.
    const shown = (message: ChatMessage): boolean => !isChatMessageHiddenInSessions(conversation, message) && !isWaitingReply(message);
    const cards = memberCardMessages(messages, index).filter(shown);
    const cardMessageIds = new Set(cards.map((message) => message.id));
    // A member's urgent alert and the main session's "Replied" rows stand here too (isMainTimelineMessage),
    // and a member's finished turn that changed files, as its card.
    // A member's card, or an alert, wins: it is what she has to answer, or
    // what she answered (its row keeps the turn's changed files under it).
    const changesMessageIds = new Set<string>();
    const lane: ChatMessage[] = [];
    const messagesById = new Map<string, ChatMessage>();
    const requestMessages: ChatMessage[] = [];
    for (const message of messages) {
      messagesById.set(message.id, message);
      if (message.metadata?.participantRequest) {
        requestMessages.push(message);
      }
      if (cardMessageIds.has(message.id)) {
        lane.push(message);
        continue;
      }
      const mainTimeline = isMainTimelineMessage(message, index);
      if (mainTimeline) {
        if (shown(message)) {
          lane.push(message);
        }
        continue;
      }
      if (isMainTimelineMemberChanges(message, index) && shown(message)) {
        changesMessageIds.add(message.id);
        lane.push(message);
      }
    }
    const tasks = sessionsTaskPlacement(lane, index);
    const mainMessages = lane.filter((message) => !tasks.placedTaskIds.has(message.id));
    const answeredMemberById = new Map<string, string>();
    for (const message of mainMessages) {
      const answered = sessionsAnsweredMemberOf(message, index);
      if (answered) answeredMemberById.set(message.id, answered);
    }
    return {
      index,
      mainMessages,
      tasks,
      cardMessageIds,
      changesMessageIds,
      answeredMemberById,
      waiting: waitingMessagesOfAll(messages),
      messagesById,
      tasksByMember: latestTaskByMember(messages),
      titleTasksByMember: titleTaskByMember(messages),
      requestMessages
    };
  }, [conversation.messages, mainId]);

  // Its own memo: the chat's metadata is a new object on every update, and
  // only this reads the approvals.
  const approvals = conversation.metadata.pendingAppToolApprovals;
  // By value: the summary is new on every update of the chat's metadata.
  const liveRunKey = input.liveRunIds?.join("\u0000");
  const liveRunIds = useMemo(
    () => (liveRunKey === undefined ? undefined : new Set(liveRunKey ? liveRunKey.split("\u0000") : [])),
    [liveRunKey]
  );
  const activity = useMemo(
    () => (mainId ? sessionsMemberActivity(conversation.messages, liveRunIds) : undefined),
    [conversation.messages, liveRunIds, mainId]
  );
  const waitingSince = useMemo(
    () => (mainId ? sessionsMembersWaitingSince(conversation.messages, Array.isArray(approvals) ? approvals as ChatAppToolApproval[] : undefined, liveRunIds) : NO_WAITING),
    [approvals, conversation.messages, liveRunIds, mainId]
  );
  const waitingForUser = useMemo(() => new Set(waitingSince.keys()), [waitingSince]);
  const ownRequestWaits = useMemo(
    () => (mainId ? sessionsMembersWaitingOnOwnRequests(conversation.messages) : NO_OWN_REQUEST_WAITS),
    [conversation.messages, mainId]
  );

  const former = useMemo(
    () => (mainId ? sessionsFormerMembers(conversation.messages, participants, mainId) : []),
    [conversation.messages, mainId, participants]
  );

  return useMemo(() => {
    if (!mainId || !placement || !activity) {
      cached.clear();
      cachedReply.clear();
      cachedWaiting.clear();
      return undefined;
    }
    const byId = new Map(participants.map((participant) => [participant.id, participant]));
    const formerById = new Map(former.map((member) => [member.id, member]));
    const memberTitle = (participantId: string): string => {
      const task = placement.titleTasksByMember.get(participantId)?.item;
      return sessionsMemberTitle(byId.get(participantId) ?? formerById.get(participantId), task);
    };
    const names = sessionsViewNames(
      byId.get(mainId)?.handle,
      [...former.map((member) => [member.handle, memberTitle(member.id)] as const),
        ...participants.filter((participant) => participant.id !== mainId).map((participant) => [participant.handle, memberTitle(participant.id)] as const)]
    );
    const appText = (text: string): string => sessionsViewText(text, names);
    const wordsText = (text: string): string => sessionsMentionText(text, names);
    const taskEntriesByMessageId = new Map<string, readonly SessionsTaskEntry[]>();
    const usedTaskKeys = new Set<string>();
    for (const message of placement.requestMessages) {
      const batch = message.metadata!.participantRequest!;
      const entries = sessionsTaskEntries(message, batch, participantStatusById, activity, placement.messagesById, memberTitle, appText, wordsText, waitingForUser);
      usedTaskKeys.add(message.id);
      taskEntriesByMessageId.set(message.id, cached.getOrCompute(message.id, entriesSignature(entries), () => entries));
    }
    const repliedByMessageId = new Map<string, SessionsReplyEntry>();
    const usedReplyKeys = new Set<string>();
    for (const [messageId, participantId] of placement.answeredMemberById) {
      const message = placement.messagesById.get(messageId);
      if (!message) continue;
      const kind = byId.get(participantId)?.kind ?? formerById.get(participantId)?.kind;
      const entry = sessionsReplyEntry(message, { id: participantId, title: memberTitle(participantId), ...(kind ? { kind } : {}) }, appText, wordsText);
      if (!entry) continue;
      usedReplyKeys.add(messageId);
      repliedByMessageId.set(messageId, cachedReply.getOrCompute(messageId, replySignature(entry), () => entry));
    }
    const workByReplyId = new Map<string, readonly SessionsTaskEntry[]>();
    for (const [replyId, tasks] of placement.tasks.tasksByReplyId) {
      const entries = tasks.flatMap((task) => taskEntriesByMessageId.get(task.id) ?? NO_ENTRIES);
      const replyKey = `reply:${replyId}`;
      usedTaskKeys.add(replyKey);
      workByReplyId.set(replyId, cached.getOrCompute(replyKey, entriesSignature(entries), () => entries));
    }
    cached.retain(usedTaskKeys);
    cachedReply.retain(usedReplyKeys);
    // The same lines keep their identity, so a waiting message's row is not
    // drawn again on every update while members work.
    const waiting = new Map<string, readonly ChatWaitingLine[]>();
    for (const [messageId, lines] of chatWaitingLines(placement.waiting, (id) => placement.messagesById.get(id), memberTitle, mainId)) {
      waiting.set(messageId, cachedWaiting.getOrCompute(messageId, JSON.stringify(lines), () => lines));
    }
    cachedWaiting.retain(new Set(waiting.keys()));
    const index = placement.index;
    const memberRows = sessionsMemberRows(participants, mainId, participantStatusById, placement.tasksByMember, activity.finishedAt, waitingForUser, ownRequestWaits);
    return {
      mainSessionId: mainId,
      index,
      mainMessages: placement.mainMessages,
      cardMessageIds: placement.cardMessageIds,
      changesMessageIds: placement.changesMessageIds,
      repliedByMessageId,
      waiting,
      messagesById: placement.messagesById,
      tasksByMember: placement.tasksByMember,
      waitingForUser,
      waitingSince,
      ownRequestWaits,
      activity,
      ...(liveRunIds ? { liveRunIds } : {}),
      taskEntriesByMessageId,
      workByReplyId,
      memberRows,
      formerRows: former.map((member) => {
        const task = placement.tasksByMember.get(member.id);
        return { member, title: memberTitle(member.id), status: sessionsFormerMemberStatus(task?.item), ...(task ? { task } : {}) };
      }),
      runningMemberCount: sessionsRunningCount(memberRows),
      memberTitle,
      isFormerMember: (participantId: string) => formerById.has(participantId),
      laneOf: (message: ChatMessage) => sessionsViewLane(message, index),
      hidesApproval: (approval: ChatAppToolApproval) => isMainSessionDelegationRosterCard(approval, mainId)
    };
  }, [activity, former, liveRunIds, mainId, ownRequestWaits, participantStatusById, participants, placement, waitingForUser, waitingSince]);
}
