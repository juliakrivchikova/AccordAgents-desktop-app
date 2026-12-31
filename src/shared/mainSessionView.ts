// What the sessions view shows about the main session's tasks and the chat's
// other members (docs/main-session.md): the status of each task card, its one
// line of result and the members panel's rows. Pure
// rules over the loaded messages, shared so the phone can show the same.

import { isPendingReply, isWaitingChoice } from "./chatActiveRuns";
import { stripChatControlBlocks } from "./chatControlBlocks";
import type { ChatParticipantRosterStatus } from "./chatParticipantStatus";
import { sessionsViewLane, type SessionsViewIndex } from "./mainSession";
import { isChatMessageHiddenFromTimeline } from "./chatTimelineVisibility";
import { withChatReferenceWords } from "./markdownInline";
import { remoteRunStreamingStartedAt } from "./remoteRunStreaming";
import { overRunningReplies } from "./timelineBottom";
import {
  APP_CHAT_ASK_USER_TOOL, APP_CHAT_REQUEST_COMPACTION_TOOL, APP_CONNECTOR_SIGN_IN_TOOL, APP_PARTICIPANTS_REQUEST_CHANGE_TOOL, APP_TOOL_PERMISSION_TOOL
} from "./appMcpToolContracts/toolNames";
import { taskBlockOf } from "./taskCards";
import { requestsLeftQueue } from "./waitingMessages";
import type { ChatAppToolApproval, ChatMessage, ChatParticipant, ChatParticipantRequestBatch, ChatParticipantRequestItem, ChatProviderKind } from "./types";
import { type AppText, appSentence } from "./i18n/appText";

/** The ordinary member's role: the sessions view names no role for it. */
const GENERIC_MEMBER_ROLE_ID = "generic-participant";

/** A task's or a member's state as the sessions view names it. */
export type SessionsWorkStatus = "running" | "waiting" | "done" | "failed" | "stopped" | "idle";

export const SESSIONS_WORK_STATUS_LABELS: Record<SessionsWorkStatus, AppText> = {
  running: "Running",
  waiting: "Waiting for you",
  done: "Done",
  failed: "Failed",
  stopped: "Stopped",
  idle: "Idle"
};

/** Roster states in which a member is still working. */
function isMemberWorking(status: ChatParticipantRosterStatus | undefined): boolean {
  return status === "running" || status === "compacting" || status === "background";
}

/** Whether the member's stopped or failed state is about this task: it comes
 *  from the member's newest finished message, which may be the end of an
 *  earlier turn while this task waits in its queue or its machine prepares.
 *  Only a message written since the task was given speaks for it. */
function endedSinceTask(item: Pick<ChatParticipantRequestItem, "createdAt">, memberFinishedAt: string | undefined): boolean {
  return memberFinishedAt !== undefined && memberFinishedAt >= item.createdAt;
}

/** The state of one task the main session gave, from the task's own status
 *  and what its member is doing now. `memberFinishedAt`: when the member's
 *  newest finished message was written (sessionsMemberActivity). */
export function sessionsTaskStatus(
  item: Pick<ChatParticipantRequestItem, "status" | "createdAt">,
  memberStatus?: ChatParticipantRosterStatus,
  memberFinishedAt?: string
): Exclude<SessionsWorkStatus, "idle"> {
  switch (item.status) {
    case "pending_approval":
      return "waiting";
    case "running":
      if (memberStatus === "pending") return "waiting";
      if (memberStatus === "stopped" && endedSinceTask(item, memberFinishedAt)) return "stopped";
      if (memberStatus === "error" && endedSinceTask(item, memberFinishedAt)) return "failed";
      return "running";
    case "answered":
    case "resuming_requester":
    case "completed":
      return "done";
    case "failed":
    case "denied":
      return "failed";
    case "interrupted":
    default:
      return "stopped";
  }
}

/** A task whose member's turn ended while requests it made answering it will
 *  resume it (its reply's mark says interim): whom it waits for, members
 *  working on them or the User's decision on their card. */
export interface SessionsOwnRequestWait {
  /** The oldest task it waits in: its line says whom it waits for there. */
  requestMessageId: string;
  /** Every task it waits in, oldest first: its Stop stops them all. */
  requestMessageIds: string[];
  handles: string[];
  decision: boolean;
}

export function sessionsTaskWaitsOn(
  item: Pick<ChatParticipantRequestItem, "status" | "replyMessageId">,
  messagesById: ReadonlyMap<string, Pick<ChatMessage, "metadata">>
): Omit<SessionsOwnRequestWait, "requestMessageId" | "requestMessageIds"> | undefined {
  if (item.status !== "running" || !item.replyMessageId) return undefined;
  const answer = messagesById.get(item.replyMessageId)?.metadata?.requestAnswer;
  // On cards that block its task it waits for the User (sessionsMembersWaitingSince) or its answer is on the way.
  if (answer?.state !== "interim" || answer.onTaskCards) return undefined;
  const handles: string[] = [];
  let decision = false;
  for (const id of answer.waitingOn ?? []) {
    const batch = messagesById.get(id)?.metadata?.participantRequest;
    if (!batch || batch.requesterResumeEnded) continue;
    for (const asked of batch.items) {
      if (asked.status === "pending_approval") decision = true;
      else if (asked.status === "running" && !handles.includes(asked.targetHandle)) handles.push(asked.targetHandle);
    }
  }
  return { handles, decision };
}

/** The members whose tasks wait on requests they made (sessionsTaskWaitsOn):
 *  whom each waits for in the oldest of them, and all of them. */
export function sessionsMembersWaitingOnOwnRequests(messages: readonly ChatMessage[]): Map<string, SessionsOwnRequestWait> {
  const byId = new Map(messages.map((message) => [message.id, message] as const));
  const waits = new Map<string, SessionsOwnRequestWait>();
  for (const message of messages) {
    for (const item of message.metadata?.participantRequest?.items ?? []) {
      const wait = sessionsTaskWaitsOn(item, byId);
      if (!wait) continue;
      const known = waits.get(item.targetParticipantId);
      if (known) {
        if (!known.requestMessageIds.includes(message.id)) known.requestMessageIds.push(message.id);
      } else {
        waits.set(item.targetParticipantId, { requestMessageId: message.id, requestMessageIds: [message.id], ...wait });
      }
    }
  }
  return waits;
}

/** What a member waiting on its own requests waits for, in its line (the
 *  User, 2026-11-28): "Waiting for @y", "Waiting for your decision". */
export function sessionsOwnRequestWaitLabel(wait: Pick<SessionsOwnRequestWait, "handles" | "decision">): AppText {
  const members = wait.handles.map((handle) => `@${handle}`).join(", ");
  if (wait.decision) return members ? appSentence(`Waiting for ${members} and your decision`) : "Waiting for your decision";
  return members ? appSentence(`Waiting for ${members}`) : "Waiting";
}

/** A member's state in the members panel: what it does now, else how its
 *  latest task ended. A stopped or failed turn from before its latest task
 *  was given does not hide that task. */
export function sessionsMemberStatus(
  memberStatus: ChatParticipantRosterStatus | undefined,
  task: Pick<ChatParticipantRequestItem, "status" | "createdAt"> | undefined,
  memberFinishedAt?: string,
  /** A card of its waits for the User (sessionsMembersWaitingForUser): it
   *  waits for her even while its run is live, blocked on her answer. */
  waitsForUser = false,
  /** Its turn is over and its task waits on requests it made
   *  (sessionsMembersWaitingOnOwnRequests). */
  waitsOnOwnRequests = false
): SessionsWorkStatus {
  if (waitsForUser || memberStatus === "pending") return "waiting";
  if (isMemberWorking(memberStatus)) return "running";
  if (waitsOnOwnRequests) return "waiting";
  const stale = task !== undefined && !endedSinceTask(task, memberFinishedAt);
  if (memberStatus === "stopped" && !stale) return "stopped";
  if (memberStatus === "error" && !stale) return "failed";
  return task ? sessionsTaskStatus(task, memberStatus, memberFinishedAt) : "idle";
}

/** What each member is doing, as far as the loaded chat says: its reply in
 *  progress, from when it started, and when its newest finished message was
 *  written. */
export interface SessionsMemberActivity {
  runningSince: ReadonlyMap<string, string>;
  finishedAt: ReadonlyMap<string, string>;
  /** The reply each member is working on now (its steps, its "since"). */
  runningReply: ReadonlyMap<string, ChatMessage>;
}

/** A member's turns run one after another: the reply in progress is the
 *  first started of its pending ones, never one waiting behind it (as
 *  runningMessageForParticipant picks it), and it runs from when its own
 *  turn began, not from when it was queued. `liveRunIds`: the runs the
 *  computer holds live (activeRunIdsForConversation); a reply of another
 *  run is over, whatever its copy says. */
export function sessionsMemberActivity(messages: readonly ChatMessage[], liveRunIds?: ReadonlySet<string>): SessionsMemberActivity {
  const runningReply = runningRepliesByMember(messages, undefined, liveRunIds);
  const finishedAt = new Map<string, string>();
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]!;
    if (message.role !== "participant" || !message.participantId || isPendingReply(message)) continue;
    if (!finishedAt.has(message.participantId)) finishedAt.set(message.participantId, message.createdAt);
  }
  const runningSince = new Map<string, string>();
  for (const [participantId, message] of runningReply) runningSince.set(participantId, turnBeganAt(message));
  return { runningSince, finishedAt, runningReply };
}

/** Each member's reply in progress (sessionsMemberActivity's rule), by
 *  member; `participantId`: only that member's. */
function runningRepliesByMember(
  messages: readonly ChatMessage[],
  participantId?: string,
  liveRunIds?: ReadonlySet<string>
): Map<string, ChatMessage> {
  const running = new Map<string, ChatMessage>();
  // A reply still marked running is over once its member finished a later
  // turn (the phone's Activity reads it so), whatever this copy missed; one
  // her message overtook, which finished first, still runs.
  const over = overRunningReplies(messages);
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]!;
    if (message.role !== "participant" || !message.participantId || (participantId !== undefined && message.participantId !== participantId)) continue;
    const runId = typeof message.metadata?.runId === "string" ? message.metadata.runId.trim() : "";
    if (!isPendingReply(message)) continue;
    if (message.metadata?.queuedBehind || message.metadata?.turnQueued) continue;
    if (liveRunIds && (!runId || !liveRunIds.has(runId))) continue;
    if (isChatMessageHiddenFromTimeline(message)) continue;
    if (over.has(message.id)) continue;
    const current = running.get(message.participantId);
    // Read newest first: a reply earlier in the chat started no later.
    if (!current || startedNoLater(message, current)) running.set(message.participantId, message);
  }
  return running;
}

/** When a reply's own turn began: once it waited behind its member's turn
 *  before it, not when it was made; on a machine, when its run there began
 *  (as its bubble counts it, remoteRunStreamingStartedAt). */
export function sessionsReplyStartedAt(message: Pick<ChatMessage, "createdAt" | "metadata">): string {
  const started = message.metadata?.turnStartedAt;
  return remoteRunStreamingStartedAt(typeof started === "string" && started ? started : message.createdAt, message.metadata?.remoteRunStatus);
}

/** When the turn a reply is part of began: a reply to a message its member
 *  took mid-turn counts its own time (sessionsReplyStartedAt), and the member
 *  works on since before it. */
function turnBeganAt(reply: Pick<ChatMessage, "createdAt" | "metadata">): string {
  return reply.metadata?.turnBeganAt || sessionsReplyStartedAt(reply);
}

/** An unknown start time cannot claim to be first; on a tie the one earlier
 *  in the chat (the candidate, read newest first) started first. */
function startedNoLater(candidate: ChatMessage, current: ChatMessage): boolean {
  const candidateTime = Date.parse(candidate.createdAt);
  const currentTime = Date.parse(current.createdAt);
  if (!Number.isFinite(candidateTime)) return false;
  return !Number.isFinite(currentTime) || candidateTime <= currentTime;
}

/** The first line of a text worth showing in one row: control blocks (a
 *  `User choice:` block) and markdown markers left out. */
export function firstTextLine(text: string | undefined, maxLength = 160): string {
  const lines = stripChatControlBlocks(text ?? "").split("\n");
  for (const raw of lines) {
    const line = withChatReferenceWords(raw)
      // Every quote mark, then a heading's or an item's ("> ## Review" reads "Review").
      .replace(/^\s*(?:>\s*)*(?:#{1,6}\s+|[-*+]\s+|\d+[.)]\s+)?/, "")
      // A markdown link or image shows its text only ("[the resolution](#artifact:…)").
      .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/\*\*|__|`/g, "")
      .trim();
    if (!line) continue;
    return line.length > maxLength ? `${line.slice(0, maxLength - 1).trimEnd()}…` : line;
  }
  return "";
}

/** One line of the member's reply to a task, once it answered. */
export function sessionsTaskReplyLine(
  item: Pick<ChatParticipantRequestItem, "replyMessageId">,
  messagesById: ReadonlyMap<string, ChatMessage>
): string | undefined {
  const reply = item.replyMessageId ? messagesById.get(item.replyMessageId) : undefined;
  if (!reply || reply.status === "pending") return undefined;
  return firstTextLine(reply.content) || undefined;
}

/** The longest a task's title made from its text runs, "…" included. */
export const SESSIONS_TASK_TITLE_MAX_CHARS = 40;
/** The longest a title the main session gave is kept. */
export const SESSIONS_TASK_GIVEN_TITLE_MAX_CHARS = 80;

/** A text cut at a word boundary to `max` characters at most, "…" included
 *  when it was cut. */
export function shortenAtWord(text: string, max: number): string {
  if (text.length <= max) return text;
  const room = text.slice(0, Math.max(1, max - 1));
  const space = room.lastIndexOf(" ");
  const cut = (space > 0 ? room.slice(0, space) : room).replace(/[\s,;:.!?—–-]+$/u, "");
  return `${cut || room}…`;
}

/** A task's short title, as T3 Code titles a thread ("Спросить у Claude, как
 *  дела"): the one the main session gave it (app_chat_delegate_task), else
 *  the task's first sentence without its full stop, cut at a word to
 *  SESSIONS_TASK_TITLE_MAX_CHARS; a handle in it without its "@"
 *  (sessionsTitleWithoutHandles). Empty for a task without text. */
export function sessionsTaskTitle(item: Pick<ChatParticipantRequestItem, "prompt"> & { title?: unknown; targetHandle?: string }): string {
  const given = typeof item.title === "string" ? sessionsTitleWithoutHandles(item.title.replace(/\s+/g, " ").trim()) : "";
  if (given) return shortenAtWord(given, SESSIONS_TASK_GIVEN_TITLE_MAX_CHARS);
  // A task the app made from a reply that mentioned the member, before such
  // tasks were titled when made: titled from the reply's words it quotes.
  const excerpt = inferredTaskExcerpt(item.prompt);
  if (excerpt !== undefined) return sessionsMentionSentenceTitle(excerpt, item.targetHandle, { excerpt: true });
  const line = firstTextLine(typeof item.prompt === "string" ? item.prompt : "", Number.MAX_SAFE_INTEGER);
  const sentence = /^.+?[.!?…](?=\s|$)/u.exec(line)?.[0] ?? line;
  const plain = sentence.replace(/[\s.,;:]+$/u, "") || sentence;
  return shortenAtWord(sessionsTitleWithoutHandles(plain), SESSIONS_TASK_TITLE_MAX_CHARS);
}

/** The title of a task with no words of its own left once its @-names are
 *  gone (sessionsMentionSentenceTitle). */
export const SESSIONS_UNNAMED_TASK_TITLE = "Agent";

/** The most of a sentence read for a title: far more than a title keeps, so
 *  a sentence of any length costs the same (a very long reply line must not
 *  stall the app). */
const MENTION_SENTENCE_MAX_CHARS = 400;

/** An `@handle` of anybody (letters, digits, "_" and "-") as a word, not
 *  inside an e-mail address, a path or a package name such as `@types/node`;
 *  a possessive "'s" after it goes with it. */
const ANY_MENTION_PATTERN = /(^|[^A-Za-z0-9_@./\\-])@[A-Za-z0-9_-]+(?:['’]s)?(?![A-Za-z0-9_\-/])/g;

function escapeForPattern(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** A known member's `@handle` wherever it stands (after a dot, a slash or a
 *  dash too, as a reply mentions it), not inside a longer word or an e-mail
 *  address; a possessive "'s" after it goes with it. */
function knownMentionPattern(handle: string): RegExp {
  return new RegExp(`(^|[^A-Za-z0-9_])@${escapeForPattern(handle)}(?:['’]s)?(?![A-Za-z0-9_-])`, "gi");
}

/** The words a task the app made from a member's reply quotes from it
 *  (inferredParticipantRequestPrompt: its first line says who
 *  appeared to ask, the next one quotes the reply); undefined for any other
 *  task. */
function inferredTaskExcerpt(prompt: unknown): string | undefined {
  if (typeof prompt !== "string" || !prompt.startsWith("@")) return undefined;
  const firstEnd = prompt.indexOf("\n");
  if (firstEnd < 0) return undefined;
  if (!/^@[A-Za-z0-9_-]{1,32} appeared to request your input in this chat reply\.$/.test(prompt.slice(0, firstEnd).trim())) return undefined;
  const secondEnd = prompt.indexOf("\n", firstEnd + 1);
  const quoted = /^Relevant excerpt: ?(.*)$/s.exec(prompt.slice(firstEnd + 1, secondEnd < 0 ? undefined : secondEnd));
  return quoted ? quoted[1]! : undefined;
}

/**
 * The title of a task the app made because a member's reply mentioned
 * another member (an inferred request): the reply's first sentence that
 * mentions `@targetHandle`, with no @-names, since the sessions view names
 * nobody by handle (the User, 2026-11-22). Its words stay as written (inline
 * code as its text); what removing a name leaves empty (brackets, emphasis,
 * a table cell) goes too. Cut at a word to SESSIONS_TASK_TITLE_MAX_CHARS, as
 * a task's own first sentence is; SESSIONS_UNNAMED_TASK_TITLE when no words
 * remain.
 *
 * `at`: where the mention the request was made from starts (its "@"), when
 * known; otherwise the first mention of `targetHandle`, else of anybody.
 * `handles`: the chat's members' handles, removed wherever they stand.
 * `excerpt`: the text is a quote that may start inside a word (a task made
 * before such tasks were titled), so a sentence that starts with the quote
 * drops its first, possibly cut, word.
 */
export function sessionsMentionSentenceTitle(
  reply: string,
  targetHandle?: string,
  options: { at?: number; handles?: readonly string[]; excerpt?: boolean } = {}
): string {
  const text = typeof reply === "string" ? reply : "";
  const wanted = targetHandle?.trim().replace(/^@/, "");
  let at = typeof options.at === "number" && options.at >= 0 && options.at < text.length ? options.at : -1;
  if (at < 0 && wanted) {
    const found = new RegExp(`@${escapeForPattern(wanted)}(?![A-Za-z0-9_-])`, "i").exec(text);
    if (found) at = found.index;
  }
  if (at < 0) {
    ANY_MENTION_PATTERN.lastIndex = 0;
    const found = ANY_MENTION_PATTERN.exec(text);
    ANY_MENTION_PATTERN.lastIndex = 0;
    at = found ? found.index + found[1]!.length : 0;
  }
  // Its sentence: from the end of the one before (or the line's start) to
  // its own end; a dot inside a word or a number ends none.
  let start = -1;
  for (let index = at - 1; index >= 0; index -= 1) {
    const char = text[index]!;
    if (char === "\n" || (/[.!?…]/u.test(char) && /\s/u.test(text[index + 1] ?? ""))) {
      start = index + 1;
      break;
    }
  }
  if (start < 0) {
    start = 0;
    if (options.excerpt && at >= 100) {
      const space = text.search(/\s/u);
      if (space >= 0 && space < at) start = space + 1;
    }
  }
  let end = text.length;
  for (let index = at; index < text.length; index += 1) {
    const char = text[index]!;
    if (char === "\n") {
      end = index;
      break;
    }
    if (/[.!?…]/u.test(char) && (index + 1 === text.length || /\s/u.test(text[index + 1]!))) {
      end = index + 1;
      break;
    }
  }
  let sentence = text.slice(start, Math.min(end, start + MENTION_SENTENCE_MAX_CHARS)).replace(/[\u200B-\u200D\uFEFF]/gu, "");
  const known = [...new Set([...(options.handles ?? []), ...(wanted ? [wanted] : [])].map((handle) => handle.trim().replace(/^@/, "")).filter(Boolean))]
    .sort((left, right) => right.length - left.length);
  for (const handle of known) sentence = sentence.replace(knownMentionPattern(handle), "$1");
  const plain = firstTextLine(sentence.replace(ANY_MENTION_PATTERN, "$1"), Number.MAX_SAFE_INTEGER)
    .replace(/~~|\*/g, "")
    .replace(/<(\w+)[^>]*>\s*<\/\1>|\(\s*\)|\[\s*\]|\{\s*\}/g, "")
    .replace(/\|(?:\s*\|)+/g, "|")
    .replace(/\s+/g, " ")
    .replace(/\s+([,;:.!?…)\]])/gu, "$1")
    .replace(/([(\[])\s+/gu, "$1")
    .replace(/^[\s,;:.!?…—–|/-]+/u, "")
    .replace(/[\s.,;:—–|/-]+$/u, "")
    .trim();
  if (!/[\p{L}\p{N}]/u.test(plain)) return SESSIONS_UNNAMED_TASK_TITLE;
  return shortenAtWord(plain, SESSIONS_TASK_TITLE_MAX_CHARS);
}

/** What the sessions view calls a member with no task to be named by. */
export const SESSIONS_UNTITLED_MEMBER = "Agent";

/** An `@` before a word in a title (a handle: letters, digits, "_" and
 *  "-"), not inside an e-mail address or after a path's "/" ("src/@x"). */
const TITLE_HANDLE_PATTERN = /(^|[^A-Za-z0-9_@./\\-])@([A-Za-z0-9_-]+)/g;

/** A title as the sessions view shows it: a handle it names (a title the
 *  main session gave, "First, ask @main to confirm", or a task's first line,
 *  "@y run the tests") loses its "@", since the view shows no handles (the
 *  User, 2026-11-21); the word stays, as the view's sentences have always
 *  quoted a title (sessionsViewText). */
export function sessionsTitleWithoutHandles(title: string): string {
  return typeof title === "string" && title.includes("@") ? title.replace(TITLE_HANDLE_PATTERN, "$1$2") : title;
}

/** A member's title in the sessions view (as in T3 Code): the title its
 *  delegation gave it, kept with the member (ChatParticipant.taskTitle),
 *  else the title of the task it is named by among the loaded messages
 *  (titleTaskByMember: the newest titled one, else its first;
 *  sessionsTaskTitle); "Agent" while it has none, never its handle. */
export function sessionsMemberTitle(
  member: { handle?: string; taskTitle?: unknown } | undefined,
  task?: Pick<ChatParticipantRequestItem, "prompt" | "targetHandle"> & { title?: unknown }
): string {
  const kept = typeof member?.taskTitle === "string" ? member.taskTitle.replace(/\s+/g, " ").trim() : "";
  if (kept) return shortenAtWord(sessionsTitleWithoutHandles(kept), SESSIONS_TASK_GIVEN_TITLE_MAX_CHARS);
  // Never a handle (the User: the sessions view shows none): a member with
  // no task to be named by is "Agent", and a handle in its title is a word.
  return (task ? sessionsTaskTitle(task) : "") || SESSIONS_UNTITLED_MEMBER;
}

/** The line under a member's title: its provider, model, optional effort and
 *  mode, and role (the role only when it is not the ordinary member's). */
export function sessionsMemberDetail(parts: {
  provider?: string;
  model?: string;
  effort?: string;
  mode?: string;
  roleLabel?: string;
  roleConfigId?: string;
}, separator = " · "): string {
  const role = parts.roleConfigId && parts.roleConfigId !== GENERIC_MEMBER_ROLE_ID ? parts.roleLabel : undefined;
  return [parts.provider, parts.model, parts.effort, parts.mode, role].map((part) => part?.trim()).filter(Boolean).join(separator);
}

/** Over what another member asked of the one whose session it is: who asks
 *  (the User, 2026-12-26). None: the main session. */
export function sessionsRequestTitle(requester?: { title?: string }, say: (text: AppText) => string = (text) => text): string {
  if (!requester) return say("Message from the main session");
  return requester.title ? say(appSentence(`Message from “${requester.title}”`)) : say("Message from another session");
}

/** The summary heading the delegations inside a reply's "Worked for …". */
export function sessionsDelegationSummary(count: number): string {
  return `Delegated ${count} ${count === 1 ? "task" : "tasks"}`;
}

/** One task of a request as the sessions view shows it: whom it went to, its
 *  title, its state, since when it runs, how long it took and one line of
 *  its result or error. Worked out once per change of the loaded chat. */
export interface SessionsTaskEntry {
  messageId: string;
  item: ChatParticipantRequestItem;
  title: string;
  status: Exclude<SessionsWorkStatus, "idle">;
  /** While it runs: when its member's work on it started. */
  since?: string;
  /** Once it ended: how long it took. */
  durationMs?: number;
  /** One line of the member's reply, or of why it failed; "Stopped" for a
   *  stopped task. */
  line?: string;
  /** The line is a state, not words of the member (shown muted). */
  lineMuted?: true;
  /** What its member wrote on it on its own after it answered (a background
   *  command finished), under its first answer (the User, 2026-11-28). */
  followUpLine?: string;
}

/** How a follow-up's line starts, under the task's first answer. */
export const SESSIONS_FOLLOW_UP_PREFIX = "Follow-up: ";

/** The sessions view's words for a member no longer in the chat. */
export const SESSIONS_REMOVED_MEMBER_DETAIL = "Removed from the chat";

export function sessionsTaskEntries(
  message: Pick<ChatMessage, "id">,
  batch: Pick<ChatParticipantRequestBatch, "items">,
  statusById: ReadonlyMap<string, ChatParticipantRosterStatus>,
  activity: SessionsMemberActivity,
  messagesById: ReadonlyMap<string, ChatMessage>,
  /** The sessions view's words for what the app wrote (why a task failed),
   *  without handles (sessionsViewText). */
  appText: (text: string) => string = (text) => text,
  /** The view's reading of a member's own words (its reply's line), by its
   *  mention rule (sessionsMentionText). */
  wordsText: (text: string) => string = (text) => text,
  /** Members held up by the User (sessionsMembersWaitingForUser): a task
   *  of theirs that runs waits for her, as their row in the side panel. */
  waitingForUser?: ReadonlySet<string>
): SessionsTaskEntry[] {
  return batch.items.map((item) => {
    const memberId = item.targetParticipantId;
    const taskStatus = sessionsTaskStatus(item, statusById.get(memberId), activity.finishedAt.get(memberId));
    const ownWait = taskStatus === "running" ? sessionsTaskWaitsOn(item, messagesById) : undefined;
    const status = taskStatus === "running" && (waitingForUser?.has(memberId) || ownWait) ? "waiting" : taskStatus;
    const running = activity.runningSince.get(memberId);
    const durationMs = sessionsTaskDurationMs(item, messagesById);
    const replyLine = status === "done" ? sessionsTaskReplyLine(item, messagesById) : undefined;
    const followUpId = status === "done" ? item.followUpReplyMessageIds?.at(-1) : undefined;
    const followUpText = followUpId ? sessionsTaskReplyLine({ replyMessageId: followUpId }, messagesById) : undefined;
    const line = status === "done" ? (replyLine ? wordsText(replyLine) : replyLine)
      : status === "failed" ? appText(firstTextLine(item.error)) || undefined
        : status === "stopped" ? SESSIONS_WORK_STATUS_LABELS.stopped
          : ownWait ? sessionsOwnRequestWaitLabel(ownWait) : undefined;
    return {
      messageId: message.id,
      item,
      title: sessionsMemberTitle(undefined, item),
      status,
      ...(status === "running" ? { since: running && running >= item.createdAt ? running : item.createdAt } : {}),
      ...(status !== "running" && status !== "waiting" && durationMs !== undefined ? { durationMs } : {}),
      ...(line ? { line } : {}),
      ...(status === "stopped" ? { lineMuted: true as const } : {}),
      ...(followUpText ? { followUpLine: `${SESSIONS_FOLLOW_UP_PREFIX}${wordsText(followUpText)}` } : {})
    };
  });
}

/** The main session's answer to a member's request as the main timeline
 *  shows it (the User, 2026-11-27): a row like a task's under "Replied", the
 *  member's logo with a dot for the answer's state, the member's title, one
 *  line of the answer and its time; it opens the member's session at the
 *  answer, whose whole text is there. */
export interface SessionsReplyEntry {
  messageId: string;
  participantId: string;
  title: string;
  /** The member's provider (a member removed since: the one its tasks
   *  named), for its logo. */
  kind?: ChatProviderKind;
  status: Extract<SessionsWorkStatus, "running" | "done" | "failed" | "stopped">;
  /** While it is written: when its turn began. */
  since?: string;
  /** Once written: how long its turn worked. */
  durationMs?: number;
  /** Its first line; why it failed; "Stopped". */
  line?: string;
  lineMuted?: true;
}

/** The line over the answers ("Replied", her word: no count). */
export const SESSIONS_REPLIED_SUMMARY = "Replied";

/** `member`: the member it answered (sessionsAnsweredMemberOf), by its
 *  title (sessionsMemberTitle) and provider. The answer's words
 *  are read by the view's mention rule (`wordsText`), a failure's by the
 *  app's (`appText`), as a task's row reads them. None for a finished part
 *  of a turn another message joined (turnContinues) that wrote nothing: it
 *  answered no one, so only its steps are drawn. */
export function sessionsReplyEntry(
  message: Pick<ChatMessage, "id" | "role" | "status" | "content" | "createdAt" | "metadata">,
  member: { id: string; title: string; kind?: ChatProviderKind },
  appText: (text: string) => string = (text) => text,
  wordsText: (text: string) => string = (text) => text
): SessionsReplyEntry | undefined {
  if (message.status === "done" && message.metadata?.turnContinues && !message.content.trim()) return undefined;
  // A part of a turn a message delivered now joined is not stopped: the
  // turn goes on in that message's reply, as in the CLI, where a message
  // typed mid-turn stops nothing.
  const status: SessionsReplyEntry["status"] = isPendingReply(message) ? "running"
    : message.metadata?.terminalReason === "user-stopped" ? "stopped"
      : message.status === "error" ? "failed" : "done";
  const first = firstTextLine(message.content);
  const line = status === "stopped" ? SESSIONS_WORK_STATUS_LABELS.stopped
    : status === "failed" ? appText(first)
      : first ? wordsText(first) : "";
  const workedMs = message.metadata?.workedMs;
  return {
    messageId: message.id,
    participantId: member.id,
    title: member.title,
    ...(member.kind ? { kind: member.kind } : {}),
    status,
    ...(status === "running" ? { since: sessionsReplyStartedAt(message) } : {}),
    ...(status !== "running" && typeof workedMs === "number" && Number.isFinite(workedMs) ? { durationMs: workedMs } : {}),
    ...(line ? { line } : {}),
    ...(status === "stopped" ? { lineMuted: true as const } : {})
  };
}

/** From this many minutes on, hours are whole ("12h"), as T3 Code says them. */
const WHOLE_HOURS_FROM_MINUTES = 600;

/** A duration as T3 Code's agent row says it: "5s", "8m", "1.5h", "12h";
 *  the side panel's rows, desktop and phone. */
export function sessionsCompactDuration(ms: number): AppText {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  if (seconds < 60) return appSentence(`${seconds}s`);
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return appSentence(`${minutes}m`);
  if (minutes >= WHOLE_HOURS_FROM_MINUTES) return appSentence(`${Math.floor(minutes / 60)}h`);
  // Tenths of an hour, rounded down: 90 minutes is "1.5h".
  return appSentence(`${Math.floor(minutes / 6) / 10}h`);
}

/** How long the turn a finished reply ended worked, with its parts before
 *  this one (each counts its own time, turnContinues). */
export function turnWorkedMs({ createdAt, metadata }: Pick<ChatMessage, "createdAt" | "metadata">): number | undefined {
  const { workedMs, turnBeganAt: began, turnStartedAt } = metadata ?? {};
  return workedMs === undefined || !began ? workedMs : Date.parse(turnStartedAt ?? createdAt) - Date.parse(began) + workedMs;
}

/** How long a task took, once it ended: the time its reply worked, with the
 *  parts of that turn before it (each counts its own time, turnContinues),
 *  else from when it was given to its last change; none when neither reads. */
export function sessionsTaskDurationMs(
  item: Pick<ChatParticipantRequestItem, "replyMessageId" | "earlierReplyMessageIds" | "createdAt" | "updatedAt">,
  messagesById: ReadonlyMap<string, ChatMessage>
): number | undefined {
  const workedMs = (id: string | undefined): number | undefined => {
    const worked = id ? messagesById.get(id)?.metadata?.workedMs : undefined;
    return typeof worked === "number" && Number.isFinite(worked) ? worked : undefined;
  };
  const last = workedMs(item.replyMessageId);
  const worked = last === undefined ? undefined : (item.earlierReplyMessageIds ?? [])
    .filter((id) => messagesById.get(id)?.metadata?.turnContinues)
    .reduce((sum, id) => sum + (workedMs(id) ?? 0), last);
  const elapsed = item.updatedAt ? Date.parse(item.updatedAt) - Date.parse(item.createdAt) : NaN;
  const duration = worked ?? elapsed;
  return Number.isFinite(duration) && duration >= 0 ? duration : undefined;
}

/** When the member's work on a task started: its reply in progress (the turn
 *  it runs now), else the time the task was given. */
export function sessionsTaskRunningSince(
  item: Pick<ChatParticipantRequestItem, "targetParticipantId" | "createdAt">,
  messages: readonly ChatMessage[]
): string {
  // The reply it works on now (never one queued behind it), if made for
  // this task; one from before is an earlier turn the task waits behind.
  const running = runningRepliesByMember(messages, item.targetParticipantId).get(item.targetParticipantId);
  if (!running || running.createdAt < item.createdAt) return item.createdAt;
  const began = turnBeganAt(running);
  return began >= item.createdAt ? began : sessionsReplyStartedAt(running);
}

/** When a member's reply in progress began, if it is answering now
 *  (sessionsMemberActivity's rule). */
export function memberRunningSince(participantId: string, messages: readonly ChatMessage[]): string | undefined {
  const running = runningRepliesByMember(messages, participantId).get(participantId);
  return running ? turnBeganAt(running) : undefined;
}

export interface SessionsMemberTask {
  messageId: string;
  batch: ChatParticipantRequestBatch;
  item: ChatParticipantRequestItem;
}

/** Each member's latest task: the newest request item that names it. One it
 *  was never given (taken back, withdrawn) says nothing of the member while it
 *  has another: its row stood "Stopped" after a × on a request that waited. */
export function latestTaskByMember(messages: readonly ChatMessage[]): Map<string, SessionsMemberTask> {
  const given = new Map<string, SessionsMemberTask>();
  const left = new Map<string, SessionsMemberTask>();
  const leftQueue = new Map<string, ReadonlySet<string>>();
  for (const message of messages) {
    const batch = message.metadata?.participantRequest;
    if (!batch) continue;
    for (const item of batch.items) {
      const id = item.targetParticipantId;
      if (!leftQueue.has(id)) leftQueue.set(id, requestsLeftQueue(messages, id));
      const tasks = leftQueue.get(id)!.has(message.id) ? left : given;
      const current = tasks.get(id);
      if (!current || current.item.createdAt <= item.createdAt) tasks.set(id, { messageId: message.id, batch, item });
    }
  }
  return new Map([...left, ...given]);
}

/** The task each member is named by (sessionsMemberTitle), as T3 Code
 *  titles a thread once: the newest task the main session titled (the
 *  delegation that made the member, app_chat_delegate_task), else its first
 *  task. A later task without a title of its own ("Two additions to your
 *  task …"), or with the app's (an inferred request), never renames the
 *  member; its state still follows its latest task (latestTaskByMember). */
export function titleTaskByMember(messages: readonly ChatMessage[]): Map<string, SessionsMemberTask> {
  const titled = new Map<string, SessionsMemberTask>();
  const first = new Map<string, SessionsMemberTask>();
  for (const message of messages) {
    const batch = message.metadata?.participantRequest;
    if (!batch) continue;
    for (const item of batch.items) {
      const task = { messageId: message.id, batch, item };
      const earliest = first.get(item.targetParticipantId);
      if (!earliest || item.createdAt < earliest.item.createdAt) first.set(item.targetParticipantId, task);
      // A task the app made from a reply's mention (an inferred request) has
      // the app's title, not the main session's: it names a member only as
      // a first task would.
      if (batch.source === "inferred" || typeof item.title !== "string" || !item.title.trim()) continue;
      const newest = titled.get(item.targetParticipantId);
      if (!newest || newest.item.createdAt <= item.createdAt) titled.set(item.targetParticipantId, task);
    }
  }
  for (const [participantId, task] of titled) first.set(participantId, task);
  return first;
}

/** A member's message asking the User whether to bring in the members it
 *  mentioned, not yet answered (here or on her server). */
export function isWaitingMentionApproval(message: Pick<ChatMessage, "id" | "role" | "metadata">): boolean {
  const answered = message.metadata?.serverCard?.state === "answered" && message.metadata.serverCard.cardId === `mention:${message.id}`;
  return message.role === "participant" && !answered &&
    (message.metadata?.pendingMentions ?? []).some((mention) => mention.status === "pending");
}

/** Members' messages with a card that still waits for the User (a choice,
 *  or whether to bring in the members it mentioned): they stay on the main
 *  timeline although the message is in the member's session. */
export function openMemberCardMessages(messages: readonly ChatMessage[], index: SessionsViewIndex): ChatMessage[] {
  return messages.filter((message) =>
    (isWaitingChoice(message) || isWaitingMentionApproval(message)) && sessionsViewLane(message, index).kind === "member");
}

/** Members' messages that stand on the main timeline for their card, as well
 *  as in the member's session: one still waiting (openMemberCardMessages) and
 *  a choice no longer asking, answered in either place (the User,
 *  2026-12-18: «Всё в обоих», every card of a member in both). */
export function memberCardMessages(messages: readonly ChatMessage[], index: SessionsViewIndex): ChatMessage[] {
  return messages.filter((message) =>
    (isWaitingMentionApproval(message) || (message.role === "participant" && message.metadata?.pendingChoice !== undefined)) &&
    sessionsViewLane(message, index).kind === "member");
}

/** Requests whose member's turn stops until the User answers: its CLI's
 *  permission prompt for a tool, a connector sign-in, and a question whose
 *  answer comes as the member's next message (it waits for it, as for a
 *  choice). A Codex approval says so by naming the run it holds
 *  (resumeContext). Every other request a member makes (a script, a role, a
 *  member, a permission for later) returns at once and its member works on. */
const BLOCKING_APPROVAL_TOOLS: ReadonlySet<string> = new Set([APP_TOOL_PERMISSION_TOOL, APP_CONNECTOR_SIGN_IN_TOOL, APP_CHAT_ASK_USER_TOOL]);

/** Members held up by the User: a request of theirs that stops their turn
 *  until she answers (BLOCKING_APPROVAL_TOOLS, or one that names its run;
 *  `approvals`: the chat's pendingAppToolApprovals), or an open choice or
 *  mention question of theirs once their turn is over. Such a
 *  member is "Waiting for you", not running, even while its run is live
 *  (Codex's "Needs input"). */
export function sessionsMembersWaitingForUser(
  messages: readonly ChatMessage[],
  approvals?: readonly SessionsWaitingApproval[]
): Set<string> {
  return new Set(sessionsMembersWaitingSince(messages, approvals).keys());
}

/** sessionsMembersWaitingForUser with when each began to wait (its oldest
 *  card that still holds it up): how long it worked before is its row's
 *  time while it waits. */
export function sessionsMembersWaitingSince(
  messages: readonly ChatMessage[],
  approvals?: readonly SessionsWaitingApproval[],
  liveRunIds?: ReadonlySet<string>
): Map<string, string> {
  const waiting = new Map<string, string>();
  const note = (participantId: string, at: string | undefined): void => {
    const known = waiting.get(participantId);
    const when = typeof at === "string" ? at : "";
    if (known === undefined || (when && (!known || when < known))) waiting.set(participantId, when);
  };
  // When each member's turn in progress started: a card from before it is
  // one the member went on from (the main session answered it, a new task).
  const turnStartedAt = new Map<string, string>();
  const turnRunId = new Map<string, string>();
  for (const [participantId, message] of runningRepliesByMember(messages, undefined, liveRunIds)) {
    turnStartedAt.set(participantId, turnBeganAt(message));
    if (typeof message.metadata?.runId === "string") turnRunId.set(participantId, message.metadata.runId);
  }
  // A choice or mention question holds its member once its turn is over: one
  // posted mid-turn leaves the member working on, and one before its turn
  // in progress is one it went on from. Without the live runs (the phone's
  // copy) a reply marked running may be a dead turn's: a question after it
  // still holds.
  for (const message of messages) {
    if (message.role !== "participant" || !message.participantId || !(isWaitingChoice(message) || isWaitingMentionApproval(message))) continue;
    const started = turnStartedAt.get(message.participantId);
    if (started === undefined || (!liveRunIds && started <= message.createdAt)) note(message.participantId, message.createdAt);
  }
  for (const approval of Array.isArray(approvals) ? approvals : []) {
    if (approval?.status !== "pending" || typeof approval.requesterParticipantId !== "string") continue;
    // A card that blocks a task holds the member whose work it is, whoever
    // raised it, and only between that member's turns.
    const block = taskBlockOf(approval);
    if (block) {
      if (!turnStartedAt.has(block.participantId)) note(block.participantId, approval.createdAt);
      continue;
    }
    if (approval.holdsTurn !== true && !approvalHoldsTurn(approval)) continue;
    // A card raised before its member's turn in progress began is one the
    // member went on from, as a choice is (a question answered by its next
    // message, when a new task came first), unless it names that turn's run.
    const started = turnStartedAt.get(approval.requesterParticipantId);
    const runId = approval.resumeContext?.runId;
    const ofThisTurn = typeof runId === "string" && (runId === turnRunId.get(approval.requesterParticipantId) || liveRunIds?.has(runId) === true);
    if (started !== undefined && typeof approval.createdAt === "string" && approval.createdAt < started && !ofThisTurn) continue;
    note(approval.requesterParticipantId, approval.createdAt);
  }
  return waiting;
}

/** A card that may hold its member's turn, as sessionsMembersWaitingSince
 *  reads it: a chat's pending approval, or the phone's card for one, which
 *  says by itself that it holds the turn (`holdsTurn`, approvalHoldsTurn). */
export type SessionsWaitingApproval = Partial<Pick<ChatAppToolApproval, "status" | "requesterParticipantId" | "toolName" | "resumeContext" | "createdAt">> & {
  /** What it asks: read for the task it blocks (taskBlockOf). */
  request?: unknown;
  holdsTurn?: boolean;
};

/** Whether a member's request stops its turn until the User answers
 *  (BLOCKING_APPROVAL_TOOLS, or a request that names the run it holds). */
export function approvalHoldsTurn(approval: Partial<Pick<ChatAppToolApproval, "toolName" | "resumeContext">>): boolean {
  // A compaction card names the turn the member goes on from, which has ended.
  return BLOCKING_APPROVAL_TOOLS.has(approval.toolName ?? "") ||
    (approval.toolName !== APP_CHAT_REQUEST_COMPACTION_TOOL && typeof approval.resumeContext?.runId === "string");
}

export interface SessionsMemberRow {
  participant: ChatParticipant;
  status: SessionsWorkStatus;
  /** Its state in words where its status's name says too little. */
  statusLabel?: AppText;
  task?: SessionsMemberTask;
}

/** A running member that compacts its context, by /compact or inside its
 *  turn, reads "Compacting", as its CLI says it (the User, 2026-12-18). */
export function sessionsMemberStatusLabel(memberStatus: ChatParticipantRosterStatus | undefined, status: SessionsWorkStatus): AppText | undefined {
  return memberStatus === "compacting" && status === "running" ? "Compacting" : undefined;
}

/** The members panel: every member but the main session; while some member
 *  is running or waits for the User, those that worked and ended (their
 *  latest task done, failed or stopped) under "Previous". With nobody at
 *  work, every member is listed as it is, so the panel is never a lone
 *  folded group. */
export function sessionsMemberRows(
  participants: readonly ChatParticipant[],
  mainSessionId: string,
  statusById: ReadonlyMap<string, ChatParticipantRosterStatus>,
  tasks: ReadonlyMap<string, SessionsMemberTask>,
  finishedAt?: ReadonlyMap<string, string>,
  /** Members a card waits on the User for (sessionsMembersWaitingForUser). */
  waitingForUser?: ReadonlySet<string>,
  /** Members whose task waits on requests they made
   *  (sessionsMembersWaitingOnOwnRequests). */
  ownRequestWaits?: ReadonlyMap<string, unknown>
): { current: SessionsMemberRow[]; previous: SessionsMemberRow[] } {
  const rows: SessionsMemberRow[] = participants.flatMap((participant) => {
    if (participant.id === mainSessionId) return [];
    const task = tasks.get(participant.id);
    const status = sessionsMemberStatus(statusById.get(participant.id), task?.item, finishedAt?.get(participant.id), waitingForUser?.has(participant.id) === true,
      ownRequestWaits?.has(participant.id) === true);
    const statusLabel = sessionsMemberStatusLabel(statusById.get(participant.id), status);
    return [{ participant, status, ...(statusLabel ? { statusLabel } : {}), ...(task ? { task } : {}) }];
  });
  if (!rows.some((row) => row.status === "running" || row.status === "waiting")) {
    return { current: rows, previous: [] };
  }
  const finished = (row: SessionsMemberRow): boolean =>
    Boolean(row.task) && (row.status === "done" || row.status === "failed" || row.status === "stopped");
  return { current: rows.filter((row) => !finished(row)), previous: rows.filter(finished) };
}

/** How many of the listed members run (not waiting for the User): the side
 *  panel's "Agents · N running" and the count on its icon, desktop and phone. */
export function sessionsRunningCount(rows: { current: readonly Pick<SessionsMemberRow, "status">[] }): number {
  return rows.current.filter((row) => row.status === "running").length;
}

/** "N tasks · K running" for a task card that gave several tasks. */
export function sessionsTaskGroupLabel(statuses: readonly SessionsWorkStatus[]): string {
  const running = statuses.filter((status) => status === "running").length;
  const tasks = `${statuses.length} ${statuses.length === 1 ? "task" : "tasks"}`;
  return running > 0 ? `${tasks} · ${running} running` : tasks;
}

/** A former member's row (shared/mainSession.ts sessionsFormerMembers): how
 *  its latest task ended; nothing while that task still says it runs. */
export function sessionsFormerMemberStatus(task: Pick<ChatParticipantRequestItem, "status" | "createdAt"> | undefined): SessionsWorkStatus {
  if (!task) return "idle";
  const status = sessionsTaskStatus(task);
  return status === "running" || status === "waiting" ? "idle" : status;
}

/** A member the main session added for a task, applied without a card (its
 *  delegation, docs/main-session.md): the sessions view does not show the
 *  "member added" card, the task already says it. A card that waits for the
 *  User, or any other change, stays. */
export function isMainSessionDelegationRosterCard(
  approval: Pick<ChatAppToolApproval, "status" | "toolName" | "requesterParticipantId" | "request">,
  mainSessionId: string
): boolean {
  if (approval.status !== "auto-applied" || approval.toolName !== APP_PARTICIPANTS_REQUEST_CHANGE_TOOL || approval.requesterParticipantId !== mainSessionId) {
    return false;
  }
  const operations = (approval.request as { operations?: Array<{ type?: unknown }> } | undefined)?.operations;
  return Array.isArray(operations) && operations.length > 0 &&
    operations.every((operation) => operation?.type === "add_new_participant_to_chat" || operation?.type === "add_existing_participant_to_chat");
}

/** The longest handle a member can have. */
export const SESSIONS_MENTION_HANDLE_MAX_CHARS = 32;

/** A piece of text as the sessions view shows it: as written, or a member's
 *  `@handle` (as written, without the "@"), shown as that member's chip. */
export type SessionsMentionPiece = { text: string; handle?: undefined } | { handle: string; text?: undefined };

/**
 * A member's handle in a message, in the sessions view (docs/main-session.md):
 * one rule for the desktop and the phone, inside code and outside it. Only an
 * exact `@handle` of a member of the chat or a former one (`isMember`, given
 * the handle in lower case) is that member's chip: at most 32 characters, not
 * part of a longer word, an e-mail address, a path or a package name such as
 * `@types/node`. The main session's handle (`isMainSession`) is shown as a
 * plain word without its "@" (the sessions view has no handles, the User,
 * 2026-11-20). Everything else, handles of nobody included, stays as written.
 */
export function sessionsMentionPieces(
  text: string,
  isMember: (handle: string) => boolean,
  isMainSession: (handle: string) => boolean = () => false
): SessionsMentionPiece[] {
  const source = typeof text === "string" ? text : "";
  const pattern = /(^|[^A-Za-z0-9_@./\\-])@([A-Za-z0-9][A-Za-z0-9_-]*)(?![A-Za-z0-9_\-/])/g;
  const pieces: SessionsMentionPiece[] = [];
  let cursor = 0;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(source)) !== null) {
    const handle = match[2]!;
    if (handle.length > SESSIONS_MENTION_HANDLE_MAX_CHARS) continue;
    const main = isMainSession(handle.toLowerCase());
    if (!main && !isMember(handle.toLowerCase())) continue;
    const start = match.index + match[1]!.length;
    if (start > cursor) pieces.push({ text: source.slice(cursor, start) });
    pieces.push(main ? { text: handle } : { handle });
    cursor = start + 1 + handle.length;
  }
  if (cursor < source.length) pieces.push({ text: source.slice(cursor) });
  return pieces;
}
