import { URGENT_ALERT_SERVER_WRITER, urgentAlertOpen, type UrgentAlertView } from "../../shared/urgentAlerts";
import type {
  ChatMessage,
  ChatParticipant,
  ChatParticipantRequestBatch,
  ChatParticipantRequestStatus,
  ChatProviderKind,
  ChatRequestAnswer,
  ChatTurnFinishedNoteMetadata,
  ChatViewMode,
  Conversation
} from "../../shared/types";
import { answeredThroughGoOnLines, chatImportedAtMs, chatMessageAddressees, chatViewFor, sessionsCompactionLineOf } from "../../shared/mainSession";
import { remoteRunStreamingStartedAt } from "../../shared/remoteRunStreaming";
import { firstTextLine, sessionsTaskTitle } from "../../shared/mainSessionView";
import { compactingInTurn } from "../../shared/chatRosterStatus";
import { APP_CHAT_SEND_MESSAGE_TOOL } from "../../shared/appMcpToolContracts";
import { commentedPicture, commentPlaceName } from "../../shared/chatComments";
import { chatInterimPostsOf } from "../../shared/interimPosts";
import { shownRequestText } from "../../shared/lockedChangeWords";
import { canTakeBack } from "../../shared/paperStatus";
import { phoneLiveOrder, phoneWorkedOrder, type PhoneLiveOrder, type PhoneWorkedPiece } from "../../shared/liveReplyOrder";
import { replyCardsOfMessage, withReplyCardEvents } from "../../shared/replyCards";
import type { ChatComment, ChatMessageMetadata, CommentedPicture, OpenSignRequest } from "../../shared/types";
import { chatProcessingTranscriptView, chatProcessingTranscriptViewHasHidden } from "../../shared/processingTranscript";
import { isClaudeMember, phoneSessionsActivity, type PhoneActivityRow } from "../../shared/sessionsActivity";
import { turnFinishedNoteOf } from "../../shared/turnFinishedNoteSource";
import { timelinePlacedAt } from "../../shared/timelineBottom";
import { isGoingOnCompacted } from "../../shared/accordLaunchGoesOn";
import { accordClosedLaunchId, accordClosedLineTitle } from "../../shared/accordProgress";
import {
  chatMessageHiddenFromTimeline,
  chatMessageVisualThreadRootId,
  chatParticipantRequestReplyRootMap
} from "../../shared/chatParticipantRequestThreads";
import type { MobileControlCard } from "../../shared/mobileControlCards";
import { isChatProviderKind } from "../../shared/chatProviders";
import { runningReplyText } from "../../shared/runningReply";
import { noticedParticipantId, serverNoticeUserText } from "../../shared/serverNotices";

/**
 * What the phone reads of the chats, as the User's server answers it: the
 * chat list, a chat's timeline rows (projected from the server's copy the
 * same way the desktop renders them), and the composer's options.
 */

export interface MobileChatListItem {
  id: string;
  /** Papers in it she is asked to sign, whether or not a task's card asks it too. */
  signRequests?: OpenSignRequest[];
  /** The Accords folded into the chat (her server's record over the whole
   *  chat): the phone does not pin their cards. */
  accordClosed?: string[];
  title: string;
  group: string;
  snippet: string;
  who?: string;
  updatedAt: string;
  /** Its last message (else its creation): the time the list shows. */
  lastMessageAt?: string;
  /** For a chat with a main session: when it last had something for the User
   *  (chatNewsAtOf), and its newest turns that ended with nothing new. */
  newsAt?: string;
  endedSilently?: string[];
  running: boolean;
  participants: string[];
  members?: MobileChatMember[];
  /** What Activity shows for this chat (phoneActivityEvents): runs going on
   *  and members' replies of the last week, without the phone reading the
   *  chat's pages. Absent when there is none. */
  activity?: MobileTimelineEvent[];
  /** The cards still waiting for the User in this chat, as the server holds
   *  them now. The phone drops a pending card it holds that is not here: the
   *  batch that closed it can be lost, and nothing else would ever say so. */
  pendingCards?: MobileControlCard[];
  /** Pinned by the User, and when: the phone lists it under Pinned. */
  pinned?: boolean;
  pinnedAt?: string;
  /** A member's choice card in it waits for the User's answer. */
  waitingChoice?: boolean;
  /** Its work is all held up by her cards (the desktop's
   *  chatWorkWaitsForUser): every member at work waits for her answer, so
   *  the list shows it waiting for her, not working. `running` still says
   *  a turn is live. */
  waitsForUser?: boolean;
  /** The chat's main session (docs/main-session.md), while it is a member:
   *  only such a chat is shown in the sessions view. */
  mainSessionParticipantId?: string;
  /** The view the chat is shown in (shared/mainSession.ts chatViewFor), for
   *  a chat with a main session; every other chat is classic. */
  chatView?: ChatViewMode;
}

export interface MobileChatMember {
  id: string;
  handle: string;
  mentionHandle: string;
  displayName: string;
  roleLabel: string;
  kind: "claude-code" | "codex-cli" | "gemini-cli" | "grok-cli";
  avatarId?: string;
  /** The chat assistant, which shows the app mark rather than a member avatar. */
  isAssistant?: boolean;
  /** The machine this member runs on, when it is not this desktop. Carried so
   *  the phone can reach that machine itself with the desktop closed. */
  homeMachineId?: string;
  /** That machine's name, as Settings shows it, for the phone's member list. */
  homeMachineName?: string;
  /** A Cloud run member whose machine is not chosen yet: not local. */
  cloudRun?: boolean;
  /** The member's role, which the phone resolves a draft's administrator by. */
  roleConfigId?: string;
  /** The title its delegation gave it (ChatParticipant.taskTitle): its name
   *  in the sessions view, however much of the chat the phone has. */
  taskTitle?: string;
  /** The member record a machine needs to run a turn. Sent only for members
   *  with a home machine, so the list does not grow for every local member. */
  participant?: ChatParticipant;
  /** Its model, effort and mode as its line in the sessions view names them
   *  on the computer (src/shared/memberEffectiveRuntime.ts memberRuntimeLine). */
  runtime?: { model?: string; effort?: string; mode?: string };
}

export interface MobileTimelinePage {
  events: MobileTimelineEvent[];
  /** Whether the desktop holds messages before this page. */
  hasMoreBefore: boolean;
  /** The oldest message of this page, visible on the phone or not. The next
   *  page is asked before it; asking before the oldest *visible* row could
   *  return the same page forever when the page had nothing to show. */
  beforeMessageId?: string;
}

export interface MobileTimelineAttachment {
  id: string;
  kind?: "image" | "file";
  filename: string;
  mimeType: string;
  sizeBytes: number;
  width?: number;
  height?: number;
}

export interface MobileTimelineEvent {
  id: string;
  role: "you" | "participant" | "system";
  /** A scheduled task's post (shown as a participant named after its
   *  task): the shared rules read it as the desktop does, a message its
   *  members take (shared/waitingMessages.ts isTakeableMessage). */
  script?: true;
  participantLabel?: string;
  content: string;
  attachments?: MobileTimelineAttachment[];
  status: "pending" | "done" | "error";
  /** An ended reply its member did not finish because it was stopped (a
   *  Stop, the User quitting the app): the phone says Stopped, as the
   *  computer does, not Error. */
  stopped?: true;
  createdAt: string;
  /** A running reply still waiting behind its member's turn before it. */
  queued?: true;
  /** When a running reply's own turn began, when not when it was made (a
   *  run on a machine); its "Working for …" counts from it. */
  startedAt?: string;
  /** When the turn its message joined began: its member's row counts from
   *  then (ChatMessageMetadata.turnBeganAt). */
  turnBeganAt?: string;
  runId?: string;
  messageId?: string;
  mobileEventId?: string;
  /** Id of the message this one is filed under, so the phone can collapse
   *  replies exactly the way the desktop does. Absent on main-timeline rows. */
  threadRootId?: string;
  /** A member's message the desktop keeps off its timeline (a waiting status,
   *  an inferred request carrier). It still travels because it can be the end
   *  of a run: the phone settles the run's pending row on it and stores no
   *  bubble. Internal system and user rows are not sent at all. */
  hidden?: true;
  /** A member's post during its turn (its reply tool). The turn goes on, so
   *  the post ends no run on the phone: the turn's own message is still the
   *  one in progress. */
  midTurn?: true;
  /** The member that wrote it, so the phone resolves an unaddressed draft to
   *  the last member that spoke, as the desktop does. */
  participantId?: string;
  /** The message's own thread (the desktop's reply context). */
  threadId?: string;
  /** A member's message: the message its turn answers. With the run id and
   *  the member it names the turn on the server, which a Stop names. */
  sourceMessageId?: string;
  /** The requests its turn answers besides that one, which stand where it took them. */
  combinedRequestMessageIds?: string[];
  /** The message it answers, when that source is a line the member went on
   *  from after a compaction, which the phone is not sent. */
  answersMessageId?: string;
  /** On the main session's reply: whose message it handles. */
  handledMemberIds?: string[];
  /** The User's message: each member it asked a turn of, and where that turn
   *  stands on the server (the phone shows a member's waiting row until the
   *  member's own device took it). */
  turns?: MobileTimelineTurn[];
  /** A turn-finished note (system): the member's reply it leads back to.
   *  Its content is the reply's first line. */
  finishedNote?: ChatTurnFinishedNoteMetadata;
  /** An urgent alert a member raised (shared/urgentAlerts.ts), as the server
   *  keeps it: the phone shows the same red card, with its cross. */
  urgentAlert?: UrgentAlertView;
  /** An artifact note (system) filed under an Accord: the launch message
   *  whose card shows it (accordProgress.ts). */
  accordLaunchMessageId?: string;
  /** The line a closed Accord leaves in the chat (accordProgress.ts). */
  accordClosed?: { launchMessageId: string; title?: string };
  /** Who leads that Accord and who is in it (the card without its launch). */
  accordLaunch?: { facilitator: string; members: string[] };
  /** The line a finished compaction left (shared/mainSession.ts
   *  sessionsCompactionLineOf): the member compacted and the CLI that did
   *  it. The sessions view shows it in that member's session, in the CLI's
   *  words; the classic view shows none. Its content travels empty: the
   *  phone words the line itself, and a phone shell from before drops an
   *  event with no words instead of drawing the stored sentence. */
  compaction?: { participantId: string; cli?: ChatProviderKind };
  /** A task's notice the User's server wrote for a member (a comment under
   *  the task, its move): the member it woke. The sessions view shows it in
   *  that member's session, and waiting there while the member's turn runs,
   *  as the desktop does; the classic view shows it on the timeline. */
  taskNotice?: { participantId: string };
  /** The hidden line of a message taken back before its member took it. */
  takenBack?: { participantId: string; messageId: string };
  /** The User's message: the members it was addressed to where it was
   *  written (shared/mainSession.ts chatMessageAddressees), which the
   *  sessions view places it by. */
  addressees?: string[];
  /** The User's queued message: how the members' devices answered her edit
   *  of it from the phone (ChatMessageMetadata.queueEdit). */
  queueEdit?: NonNullable<ChatMessageMetadata["queueEdit"]>;
  /** The User's message that carries comments: each with its place, in
   *  place of `content`, which says the same with the lines quoted. */
  comments?: MobileComment[];
  /** It published, signed or changed a paper: it is not taken back from the queue (canTakeBack). */
  staysSent?: true;
  /** A member's request to other members, as the sessions view's task card
   *  and the members list show it. */
  participantRequest?: MobileTaskBatch;
  /** An Accord launch the chat's main session wrote (app_chat_start_accord):
   *  read as an Accord card like the User's own (accordLaunchCard.ts). */
  accordLaunchByMainSession?: true;
  /** A member's finished turn: how long it worked (its "Worked for …"). */
  workedMs?: number;
  /** A part of a turn the User's next message joined: no "Worked for" of its
   *  own, its steps open (ChatMessageMetadata.turnContinues). */
  turnContinues?: true;
  /** A member's reply that ended for its member's own compaction, after
   *  which it goes on (ChatMessageMetadata.selfCompaction). */
  goesOnCompacted?: true;
  /** A member's reply its member took after it was made (it waited in the
   *  queue): where it stands in the timeline, and the User's message it
   *  answers with it (shared/timelineBottom.ts timelinePlacedAt). */
  placedAt?: string;
  /** A member's reply: how it stands to the request its turn answered
   *  (ChatMessageMetadata.requestAnswer): the sessions view's "Waiting for
   *  @y" and a task's follow-up line read it, as the desktop does. */
  requestAnswer?: ChatRequestAnswer;
  /** A member's reply: what it posted during its turn, shown inside the
   *  reply above its final text (shared/interimPosts.ts). Their pictures are
   *  among the reply's attachments. */
  interimPosts?: MobileInterimPost[];
  /** A member's reply: its newest steps as the sessions view's rows show
   *  them (shared/sessionsActivity.ts), short; how many earlier ones there
   *  were besides. */
  activity?: PhoneActivityRow[];
  activityMore?: number;
  /** How many steps those rows stand for, where that differs from their count. */
  activitySteps?: number;
  /** A running Claude Code reply: what its newest fold came to so far (that
   *  row names the step in progress). */
  activityLiveSummary?: string;
  /** A running reply whose member compacts its context now (compactingInTurn). */
  compacting?: true;
  /** A running reply's words, steps, notices and posts in the order they
   *  came (shared/liveReplyOrder.ts): each run folded where it was made, the
   *  newest the live line at the bottom (the User, 2026-11-28). */
  activityOrder?: PhoneLiveOrder;
  /** A finished member's reply: the words it wrote before its final text,
   *  and between them its steps, in the order they came
   *  (shared/liveReplyOrder.ts phoneWorkedOrder): each block of steps is one
   *  folded row of its own (the User, 2026-12-13). Absent when it made none
   *  and wrote none before its final text. */
  workedOrder?: PhoneWorkedPiece[];
}

export interface MobileComment {
  id: string;
  /** "chatExport.ts, lines 23-26". */
  place: string;
  text: string;
  /** The picture it is on, shown in the place of `place`; `messageId`: of a reply, else of the paper of this name. */
  picture?: CommentedPicture & { messageId?: string; paper?: string };
  /** The pictures she attached to it, among the message's `attachments`. */
  attachmentIds?: string[];
}

export interface MobileInterimPost {
  id: string;
  content: string;
  createdAt: string;
  attachmentIds?: string[];
}

/**
 * A member request as the phone's sessions view needs it: who asked, and per
 * member the task's first line, where it stands and which reply answered it.
 * The whole task is the message's own text, which travels anyway; a reply's
 * line is read from the reply the phone holds, as the desktop reads it.
 */
export interface MobileTaskBatch {
  id: string;
  requesterParticipantId: string;
  requesterHandle: string;
  /** False: the requester does not wait for the answers. */
  resumeRequester: boolean;
  autoResumeMessageId?: string;
  /** Its requester is not to be resumed with the answers (a task waiting on
   *  it ends then). */
  requesterResumeEnded?: ChatParticipantRequestBatch["requesterResumeEnded"];
  /** The task its member was made for (ChatParticipantRequestBatch.delegation). */
  delegation?: true;
  items: MobileTaskItem[];
}

export interface MobileTaskItem {
  targetParticipantId: string;
  targetHandle: string;
  /** The task's first line (PHONE_TASK_LINE_CHARS at most). */
  prompt: string;
  /** The task's short title (shared/mainSessionView.ts sessionsTaskTitle):
   *  the main session's, else made from the whole task as the desktop makes
   *  it. */
  title: string;
  /** The main session gave the title (app_chat_delegate_task), rather than it
   *  being made from the task's text: only such a title names the member
   *  (shared titleTaskByMember), so a follow-up never renames it. A server
   *  from before says nothing. */
  titled: boolean;
  status: ChatParticipantRequestStatus;
  createdAt: string;
  /** When its status last changed: how long an ended task took. */
  updatedAt?: string;
  replyMessageId?: string;
  /** The replies before it that did not end the task: how long it took. */
  earlierReplyMessageIds?: string[];
  /** The run it waits as on the device that asked (ChatParticipantRequestItem.waitsAsRunId). */
  waitsAsRunId?: string;
  /** Why it failed, its first line. */
  error?: string;
  /** The member's provider when the task was given: its logo stays once the
   *  member has left the chat. */
  targetKind?: ChatProviderKind;
  /** What the member added after it answered (its follow-ups), newest last. */
  followUpReplyMessageIds?: string[];
}

/** The members of one request the phone is told of at most. */
export const PHONE_TASK_ITEMS_MAX = 24;
/** A task's or an error's line as the phone gets it. */
export const PHONE_TASK_LINE_CHARS = 160;
/** The addressees of one message the phone is told of at most. */
export const PHONE_ADDRESSEES_MAX = 16;

export interface MobileTimelineTurn {
  participantId: string;
  runId: string;
  state: "requested" | "claimed" | "stopped" | "finished";
}

/** How far back a finished reply still counts as activity on the phone. */
export const PHONE_ACTIVITY_DONE_MS = 7 * 24 * 60 * 60_000;
/** A reply's text as Activity shows it (the page holds the whole). */
export const PHONE_ACTIVITY_CONTENT_CHARS = 880;
/** At most this many of a chat's messages travel for Activity, the newest. */
export const PHONE_ACTIVITY_PER_CHAT = 8;

/**
 * What the phone's Activity shows for a chat, from the newest messages the
 * chat list already reads (no page of any chat is read for it): each run
 * still going, each member's newest finished reply of the last week, the
 * reply a member's open question belongs to, and every urgent alert that
 * stands open, whatever its member wrote since. Members' messages only,
 * never hidden ones; text cut short, but an alert's whole: it is answered
 * from here; no pictures; the newest few.
 */
export function phoneActivityEvents(conversation: Conversation, now = Date.now()): MobileTimelineEvent[] {
  const threadRoots = chatParticipantRequestReplyRootMap(conversation);
  const pendingByRun = new Map<string, MobileTimelineEvent>();
  const doneByMember = new Map<string, MobileTimelineEvent>();
  const askingByMember = new Map<string, MobileTimelineEvent>();
  const alerts: MobileTimelineEvent[] = [];
  // An imported chat's history happened in the CLI, before it came here.
  const importedAtMs = chatImportedAtMs(conversation.metadata);
  for (const message of conversation.messages) {
    if (message.role !== "participant" || !messageTravelsToPhone(conversation, message) || messageIsHiddenOnPhone(conversation, message)) continue;
    if (Date.parse(message.createdAt) < importedAtMs) continue;
    const status = message.status ?? "done";
    if (status === "done" && !(now - Date.parse(message.createdAt) <= PHONE_ACTIVITY_DONE_MS)) continue;
    if ((status !== "pending" && status !== "done") || message.metadata?.nothingNew || !messageIsVisibleOnPhone(message)) continue;
    // Activity shows the text: no pictures, no task card or addressees, no
    // posts made during the turn (the chat's page carries them), and no
    // Accord launch mark or working time.
    const { attachments: _attachments, participantRequest: _request, addressees: _addressees, interimPosts: _posts, accordLaunchByMainSession: _launch, workedMs: _worked, turnContinues: _continues, goesOnCompacted: _compacted,
      activity: _activity, activityMore: _activityMore, activitySteps: _activitySteps, activityLiveSummary: _activityLiveSummary, activityOrder: _order, workedOrder: _workedOrder, ...event } =
      timelineEventFromMessage(message, message.id, conversation, threadRoots);
    const short = { ...event, content: event.content.slice(0, PHONE_ACTIVITY_CONTENT_CHARS) };
    // Messages are oldest first: a later one of the same run or member wins.
    const member = message.participantId ?? message.participantLabel ?? short.id;
    // A reply that asks the User something is listed with its card (as the
    // desktop does), so it travels as well as the member's previous reply,
    // which stays its finished one.
    const asking = (message.metadata?.pendingChoice as { status?: unknown } | undefined)?.status === "pending";
    if (status === "pending") pendingByRun.set(short.runId ?? short.id, short);
    else if (short.urgentAlert && urgentAlertOpen(short.urgentAlert)) alerts.push(event);
    else if (asking) askingByMember.set(member, short);
    else doneByMember.set(member, short);
  }
  const byTime = (left: MobileTimelineEvent, right: MobileTimelineEvent) => left.createdAt.localeCompare(right.createdAt);
  // A turn in progress always travels, however many newer replies there are:
  // a long turn starts before the replies around it, and the newest few
  // alone dropped it, so the phone took the turn for over while it went on.
  const pending = [...pendingByRun.values()].sort(byTime).slice(-PHONE_ACTIVITY_PER_CHAT);
  const others = [...askingByMember.values(), ...doneByMember.values()].sort(byTime);
  const room = PHONE_ACTIVITY_PER_CHAT - pending.length;
  return [...pending, ...alerts, ...(room > 0 ? others.slice(-room) : [])].sort(byTime);
}

export function timelineEventsFromSnapshot(conversation: Conversation, limit = 40): MobileTimelineEvent[] {
  const threadRoots = chatParticipantRequestReplyRootMap(conversation);
  return conversation.messages
    .filter((message) => message.role !== "summary" && messageTravelsToPhone(conversation, message))
    .slice(-limit)
    .map((message) => timelineEventFromMessage(message, message.id, conversation, threadRoots));
}

/** Waiting for the first token is visible work, just like an image without a
 *  caption is still a message. Both must survive a timeline reload. */
function messageIsVisibleOnPhone(message: ChatMessage): boolean {
  return Boolean(message.content.trim()) || timelineAttachmentsFromMessage(message).length > 0 ||
    (message.role === "participant" && (message.status === "pending" || chatInterimPostsOf(message).length > 0));
}

/** What the desktop keeps off its timeline — internal system triggers such as
 *  "Auto-resumed @x after member request", control text, waiting statuses,
 *  inferred request carriers — is off the phone's too, by the same rule; only
 *  artifact notes and turn-finished notes among system messages are the
 *  User's to see (and, for the sessions view only, the line a finished
 *  compaction left: messageTravelsToPhone lets it through). A hidden
 *  member message still travels, flagged: it can be the message that ends a
 *  run, and without it the phone's pending row for that run never settles. */
export function messageIsHiddenOnPhone(
  conversation: Pick<Conversation, "messages">,
  message: ChatMessage,
  options: { showsSteps?: boolean } = {}
): boolean {
  // The flag is honoured on its own as well: the shared rule lets an inferred
  // request carrier's hidden-ness depend on its trigger being in the message
  // list, and the phone's projections read pages, so at a page boundary the
  // same carrier would otherwise flip between hidden and shown.
  return message.metadata?.hiddenFromTimeline === true || chatMessageHiddenFromTimeline(conversation, message) ||
    // A part of a turn her next message joined (ChatMessageMetadata.turnContinues)
    // shows its steps, open, even with no words, where steps are drawn.
    (isEmptyFinishedTurn(message) && !(options.showsSteps && message.metadata?.turnContinues === true &&
      (message.metadata.activityEvents?.length ?? 0) > 0));
}

/** Whose message a reply of the main session handles, as its row says it. */
export function handledMembersOf(message: ChatMessage): Pick<MobileTimelineEvent, "handledMemberIds"> {
  const ids = message.metadata?.handledMemberIds;
  return ids?.length ? { handledMemberIds: ids } : {};
}

/** A turn drawn as its "Worked for ..." line even with no words: it had
 *  nothing new to say, or handled a member's message (isEmptyFinishedReply). */
function keepsWorkLine(message: ChatMessage): boolean {
  return message.role === "participant" && (message.metadata?.nothingNew === true || Boolean(message.metadata?.handledMemberIds?.length));
}

/** A member's turn that ended with nothing to show (all it had to say went
 *  out as posts during the turn). It has no bubble, but it is the end of the
 *  turn: without it the phone's row for the turn would stay running. */
function isEmptyFinishedTurn(message: ChatMessage): boolean {
  return !keepsWorkLine(message) && message.role === "participant" && message.status !== "pending" &&
    typeof message.metadata?.runId === "string" && Boolean(message.metadata.runId) &&
    message.metadata?.appMessageSource !== APP_CHAT_SEND_MESSAGE_TOOL &&
    !message.content.trim() && timelineAttachmentsFromMessage(message).length === 0 &&
    chatInterimPostsOf(message).length === 0;
}

function messageTravelsToPhone(conversation: Pick<Conversation, "messages">, message: ChatMessage): boolean {
  // The line a finished compaction left, for the sessions view (the desktop's
  // isChatMessageHiddenInSessions); a line the desktop hid stays home.
  if (sessionsCompactionLineOf(message)) {
    return message.metadata?.hiddenFromTimeline !== true;
  }
  // A provider switch's line is the desktop's until the phone can show it in
  // that member's session without handles (decisions-for-review.md, 9).
  if (message.metadata?.providerSwitch) return false;
  if (!messageIsVisibleOnPhone(message) && !keepsWorkLine(message) && !isEmptyFinishedTurn(message)) {
    return false;
  }
  // A message taken back leaves its member's queue on the phone too, by this
  // mark: it travels as a hidden member message does.
  return message.role === "participant" || Boolean(message.metadata?.takenBack) || !messageIsHiddenOnPhone(conversation, message);
}

function mobileComment(comment: ChatComment): MobileComment {
  const { id, place, images } = comment;
  const picture = commentedPicture(place);
  const of = place.kind === "reply" ? { messageId: place.messageId } : place.kind === "artifact" ? { paper: place.name } : {};
  return {
    id, place: commentPlaceName(place), text: shownRequestText(comment), ...(picture ? { picture: { ...picture, ...of } } : {}),
    ...(images?.length ? { attachmentIds: images.map((image) => image.id) } : {})
  };
}

export function timelineAttachmentsFromMessage(message: ChatMessage): MobileTimelineAttachment[] {
  const result: MobileTimelineAttachment[] = [];
  const images = message.metadata?.imageAttachments;
  if (Array.isArray(images)) {
    for (const attachment of images) {
      if (!attachment || typeof attachment.id !== "string" || !attachment.id.trim()) continue;
      // storageKey stays on the desktop: it is a local path, and the phone has no
      // use for one.
      result.push({
        id: attachment.id,
        filename: attachment.filename,
        mimeType: attachment.mimeType,
        sizeBytes: attachment.sizeBytes,
        width: attachment.width,
        height: attachment.height
      });
    }
  }
  const files = message.metadata?.fileAttachments;
  if (Array.isArray(files)) {
    for (const attachment of files) {
      if (!attachment || typeof attachment.id !== "string" || !attachment.id.trim()) continue;
      result.push({
        id: attachment.id,
        kind: "file",
        filename: attachment.filename,
        mimeType: attachment.mimeType,
        sizeBytes: attachment.sizeBytes
      });
    }
  }
  return result;
}

function timelineEventFromMessage(
  message: ChatMessage,
  fallbackRunId: string,
  conversation?: Conversation,
  threadRoots?: ReturnType<typeof chatParticipantRequestReplyRootMap>
): MobileTimelineEvent {
  const runId = typeof message.metadata?.runId === "string" ? message.metadata.runId : fallbackRunId;
  const mobileEventId = mobileEventIdFromMessage(message, runId) ?? mobileEventIdFromSourceMessage(message, conversation);
  // Same helper the desktop renders with, so the two cannot drift apart.
  const threadRootId = conversation
    ? chatMessageVisualThreadRootId(conversation, message, threadRoots)
    : undefined;
  const attachments = timelineAttachmentsFromMessage(message);
  // A reply's step rows are the sessions view's (docs/main-session.md); a
  // classic chat's phone shows none, as its desktop does.
  const showsSteps = Boolean(conversation) && chatViewFor(conversation!.metadata) === "sessions";
  const hidden = conversation && (message.role === "participant" || message.metadata?.takenBack) && messageIsHiddenOnPhone(conversation, message, { showsSteps });
  const midTurn = message.role === "participant" && message.status === "done" &&
    message.metadata?.appMessageSource === APP_CHAT_SEND_MESSAGE_TOOL;
  const finishedNote = turnFinishedNoteOf(message);
  const compaction = sessionsCompactionLineOf(message);
  const notice = serverNoticeUserText(message);
  const addressees = message.role === "user" ? chatMessageAddressees(message).slice(0, PHONE_ADDRESSEES_MAX) : [];
  const request = message.role === "participant" && !hidden ? mobileTaskBatch(message.metadata?.participantRequest) : undefined;
  const interimPosts = message.role === "participant" && !hidden ? mobileInterimPosts(message) : [];
  // A running reply's steps in either view: its one live line opens to them
  // (the User, 2026-11-27).
  const activity = message.role === "participant" && !hidden && !midTurn && (showsSteps || message.status === "pending")
    ? phoneSessionsActivity(message.metadata?.activityEvents, {
        claude: isClaudeMember(conversation!.metadata.participants, message.participantId), live: message.status === "pending"
      }) : undefined;
  // Its answered cards, each where its turn asked it (replyCards.ts).
  const turnCards = activity ? replyCardsOfMessage(conversation!, message.id) : undefined;
  // Its words and steps in the order they came, where it is still written.
  // The phone trims the row's text: the offsets are in the trimmed text.
  const liveText = message.content.trim();
  const order = activity && message.status === "pending"
    ? phoneLiveOrder(liveText, withReplyCardEvents(message.metadata?.activityEvents ?? [], turnCards), chatInterimPostsOf(message), {
        claude: isClaudeMember(conversation!.metadata.participants, message.participantId),
        offset: liveText ? message.content.length - message.content.trimStart().length : 0
      }) : undefined;
  // A finished reply's words before its final text, and each block of its
  // steps between them, in the order they came: each block is one folded row
  // of its own on the phone, as on the computer (the User, 2026-12-13).
  const transcript = message.metadata?.processingTranscript;
  const workedView = transcript ? chatProcessingTranscriptView(transcript.content, message.content, {
    retainedStart: transcript.retainedStart,
    truncated: transcript.truncated,
    omittedActivityEventCount: transcript.omittedActivityEventCount
  }) : undefined;
  const workedEvents = message.metadata?.activityEvents;
  const worked = activity && message.role === "participant" && message.status !== "pending" && showsSteps
    ? phoneWorkedOrder(workedView && chatProcessingTranscriptViewHasHidden(workedView, workedEvents ?? []) ? workedView : undefined, withReplyCardEvents(workedEvents ?? [], turnCards), {
        claude: isClaudeMember(conversation!.metadata.participants, message.participantId)
      }) : undefined;
  const turnTiming = message.role === "participant" && message.status === "pending" ? phoneTurnTiming(message) : {};
  const answersMessageId = message.role === "participant" && conversation ? answeredThroughGoOnLines(conversation.messages, message) : undefined;
  return {
    id: message.id,
    ...(threadRootId && threadRootId !== message.id ? { threadRootId } : {}),
    ...(hidden ? { hidden: true as const } : {}),
    ...(midTurn ? { midTurn: true as const } : {}),
    ...(finishedNote ? { finishedNote } : {}),
    ...(message.role === "participant" && message.metadata?.urgentAlert && message.metadata.serverWriter === URGENT_ALERT_SERVER_WRITER
      ? { urgentAlert: message.metadata.urgentAlert } : {}),
    ...(message.role === "system" && typeof message.metadata?.accordLaunchMessageId === "string" && message.metadata.accordLaunchMessageId
      ? { accordLaunchMessageId: message.metadata.accordLaunchMessageId } : {}),
    // The line a closed Accord left: the phone draws the Accord's card there.
    ...(accordClosedLaunchId(message)
      ? { accordClosed: { launchMessageId: accordClosedLaunchId(message) as string, ...(accordClosedLineTitle(message) ? { title: accordClosedLineTitle(message) } : {}) } }
      : {}),
    ...(message.role === "system" && message.metadata?.accordLaunch ? { accordLaunch: message.metadata.accordLaunch } : {}),
    ...(compaction ? { compaction } : {}),
    ...(notice !== undefined ? { taskNotice: { participantId: noticedParticipantId(message)! } } : {}),
    ...(message.metadata?.takenBack ? { takenBack: message.metadata.takenBack } : {}),
    ...(addressees.length ? { addressees } : {}),
    ...(message.role === "user" && message.metadata?.queueEdit ? { queueEdit: message.metadata.queueEdit } : {}),
    ...(message.role === "user" && message.metadata?.comments
      ? { comments: message.metadata.comments.map(mobileComment) } : {}),
    ...(message.role === "user" && !canTakeBack(message) ? { staysSent: true as const } : {}),
    ...(request ? { participantRequest: request } : {}),
    ...(message.role === "participant" && message.metadata?.accordLaunchByMainSession === true ? { accordLaunchByMainSession: true as const } : {}),
    ...(message.role === "participant" && message.status !== "pending" && typeof message.metadata?.workedMs === "number" &&
      Number.isFinite(message.metadata.workedMs) && message.metadata.workedMs >= 0 ? { workedMs: Math.round(message.metadata.workedMs) } : {}),
    ...(message.role === "participant" && message.status === "done" && message.metadata?.turnContinues === true ? { turnContinues: true as const } : {}),
    ...(message.role === "participant" && isGoingOnCompacted(message) ? { goesOnCompacted: true as const } : {}),
    ...(message.role === "participant" && timelinePlacedAt(message) !== message.createdAt ? { placedAt: timelinePlacedAt(message) } : {}),
    ...(message.role === "participant" && message.metadata?.requestAnswer ? { requestAnswer: mobileRequestAnswer(message.metadata.requestAnswer) } : {}),
    // A scheduled script's message is not the User's: the phone has no script
    // author, so it shows as an author named after the script.
    role: message.role === "participant" || message.role === "script" ? "participant" : message.role === "system" ? "system" : "you",
    ...(message.role === "script" ? { script: true as const } : {}),
    ...(message.participantLabel ? { participantLabel: message.participantLabel } : {}),
    ...(message.role === "participant" && message.participantId ? { participantId: message.participantId } : {}),
    ...(typeof message.metadata?.threadId === "string" && message.metadata.threadId !== message.id ? { threadId: message.metadata.threadId } : {}),
    ...(message.role === "participant" && typeof message.metadata?.sourceMessageId === "string" && message.metadata.sourceMessageId
      ? { sourceMessageId: message.metadata.sourceMessageId } : {}),
    ...phoneCombinedRequests(message),
    ...(answersMessageId ? { answersMessageId } : {}),
    ...handledMembersOf(message),
    // A task's notice, or a message from another chat, reads to the User as
    // its card does on the desktop, without what the app tells the member in it.
    content: notice ?? (compaction ? "" : message.content.trim() || message.role !== "participant" || message.status !== "pending"
      ? message.content
      : runningReplyText(message.participantLabel)),
    ...(attachments.length > 0 ? { attachments } : {}),
    ...(interimPosts.length > 0 ? { interimPosts } : {}),
    ...(activity ?? {}),
    ...(order ? { activityOrder: order } : {}),
    ...(message.role === "participant" && message.status === "pending" && compactingInTurn(message.metadata?.activityEvents) ? { compacting: true as const } : {}),
    ...(worked ? { workedOrder: worked } : {}),
    ...turnTiming,
    status: message.status ?? "done",
    ...(message.role === "participant" && message.status === "error" && message.metadata?.terminalReason === "user-stopped" ? { stopped: true as const } : {}),
    createdAt: message.createdAt,
    runId,
    messageId: message.id,
    ...(mobileEventId ? { mobileEventId } : {})
  };
}

/**
 * When a running reply's own turn began, for its "Working for …": while it
 * waits behind the member's turn before it, it is only queued (the desktop
 * shows "Queued" and no time); a run on a machine counts from when that run
 * started, as the desktop's remoteRunStreamingStartedAt reads it. The live
 * copy (hub/hubPhoneState.ts liveTimelineEvents) says the same.
 */
export function phoneTurnTiming(
  message: Pick<ChatMessage, "createdAt" | "metadata">,
  remoteRunStatus = message.metadata?.remoteRunStatus
): { queued?: true; startedAt?: string; turnBeganAt?: string } {
  // Queued on its device (queuedBehind) or, read from the User's server,
  // by the shared word of it (turnQueued).
  if (message.metadata?.queuedBehind || message.metadata?.turnQueued) return { queued: true };
  // A reply that waited in the queue counts from its own turn's start.
  const startedAt = remoteRunStreamingStartedAt(message.metadata?.turnStartedAt ?? message.createdAt, remoteRunStatus);
  const turnBeganAt = message.metadata?.turnBeganAt;
  return { ...(startedAt && startedAt !== message.createdAt ? { startedAt } : {}), ...(turnBeganAt ? { turnBeganAt } : {}) };
}

/** The requests a member's reply answers besides its own (ChatMessageMetadata.combinedRequestMessageIds). */
export function phoneCombinedRequests({ role, metadata }: Pick<ChatMessage, "role" | "metadata">): { combinedRequestMessageIds?: string[] } {
  const ids = role === "participant" ? metadata?.combinedRequestMessageIds : undefined;
  return Array.isArray(ids) && ids.length > 0 ? { combinedRequestMessageIds: ids } : {};
}

/** A reply's posts as the phone draws them: the words and which of the
 *  reply's pictures each carries. The live copy of a running reply carries
 *  them too (hubPhoneState.ts liveTimelineEvents). */
export function mobileInterimPosts(message: ChatMessage): MobileInterimPost[] {
  return chatInterimPostsOf(message).map((post) => ({
    id: post.id,
    content: post.content,
    createdAt: post.createdAt,
    ...(post.attachmentIds?.length ? { attachmentIds: [...post.attachmentIds] } : {})
  }));
}

/** A request's batch, cut to what the task card and the members list show:
 *  a line per task instead of the whole task (the message's text carries it
 *  already), no reasons. A batch the phone cannot read is not sent. */
export function mobileTaskBatch(batch: ChatParticipantRequestBatch | undefined): MobileTaskBatch | undefined {
  if (!batch || typeof batch !== "object" || typeof batch.id !== "string" || typeof batch.requesterParticipantId !== "string" ||
    !Array.isArray(batch.items)) {
    return undefined;
  }
  const items: MobileTaskItem[] = [];
  for (const item of batch.items) {
    if (items.length >= PHONE_TASK_ITEMS_MAX) break;
    if (!item || typeof item.targetParticipantId !== "string" || !item.targetParticipantId) continue;
    const error = typeof item.error === "string" ? firstTextLine(item.error, PHONE_TASK_LINE_CHARS) : "";
    items.push({
      targetParticipantId: item.targetParticipantId,
      targetHandle: typeof item.targetHandle === "string" ? item.targetHandle : "",
      prompt: firstTextLine(typeof item.prompt === "string" ? item.prompt : "", PHONE_TASK_LINE_CHARS),
      title: sessionsTaskTitle(item),
      // The main session's title only: an inferred request's is the app's.
      titled: batch.source !== "inferred" && typeof item.title === "string" && item.title.trim().length > 0,
      status: item.status,
      createdAt: typeof item.createdAt === "string" ? item.createdAt : batch.createdAt,
      ...(typeof item.updatedAt === "string" && item.updatedAt ? { updatedAt: item.updatedAt } : {}),
      ...(typeof item.replyMessageId === "string" && item.replyMessageId ? { replyMessageId: item.replyMessageId } : {}),
      ...(Array.isArray(item.earlierReplyMessageIds) && item.earlierReplyMessageIds.length > 0
        ? { earlierReplyMessageIds: item.earlierReplyMessageIds.slice(-PHONE_TASK_ITEMS_MAX) } : {}),
      ...(typeof item.waitsAsRunId === "string" && item.waitsAsRunId ? { waitsAsRunId: item.waitsAsRunId } : {}),
      ...(error ? { error } : {}),
      ...(isChatProviderKind((item as { targetKind?: unknown }).targetKind) ? { targetKind: (item as { targetKind: ChatProviderKind }).targetKind } : {}),
      ...(Array.isArray(item.followUpReplyMessageIds) && item.followUpReplyMessageIds.length > 0
        ? { followUpReplyMessageIds: item.followUpReplyMessageIds.slice(-PHONE_TASK_ITEMS_MAX) } : {})
    });
  }
  if (items.length === 0) return undefined;
  return {
    id: batch.id,
    requesterParticipantId: batch.requesterParticipantId,
    requesterHandle: typeof batch.requesterHandle === "string" ? batch.requesterHandle : "",
    resumeRequester: batch.resumeRequester !== false,
    ...(typeof batch.autoResumeMessageId === "string" && batch.autoResumeMessageId ? { autoResumeMessageId: batch.autoResumeMessageId } : {}),
    ...(batch.delegation ? { delegation: true as const } : {}),
    ...(batch.requesterResumeEnded ? { requesterResumeEnded: { reason: batch.requesterResumeEnded.reason, at: batch.requesterResumeEnded.at } } : {}),
    items
  };
}

/** A reply's mark as the phone gets it: the requests it waits on, at most
 *  PHONE_TASK_ITEMS_MAX of them. */
function mobileRequestAnswer(answer: ChatRequestAnswer): ChatRequestAnswer {
  return {
    requestMessageId: answer.requestMessageId,
    state: answer.state,
    ...(Array.isArray(answer.waitingOn) ? { waitingOn: answer.waitingOn.slice(0, PHONE_TASK_ITEMS_MAX) } : {}),
    ...(answer.reason ? { reason: answer.reason } : {})
  };
}

function mobileEventIdFromMessage(message: ChatMessage, runId: string): string | undefined {
  const explicit = message.metadata?.mobileEventId;
  if (typeof explicit === "string" && explicit.trim()) {
    return explicit.trim();
  }
  const sourceMessageId = message.metadata?.sourceMessageId;
  if (typeof sourceMessageId === "string" && sourceMessageId.trim() && runId === `mobile-${sourceMessageId.trim()}`) {
    return sourceMessageId.trim();
  }
  return undefined;
}

/** A participant answer to a phone-sent message runs under a fresh fan-out
 *  run id the phone has never heard of, while the phone's in-progress
 *  placeholder row is keyed by the ingest run (`mobile-<eventId>`) and the
 *  mobile event id. The answer's terminal must therefore carry the source
 *  message's mobile event id, or the placeholder outlives the answer — a
 *  "Thinking" row that never clears. Terminals only: a pending event
 *  carrying the id would let the phone's superseded-pending filter eat the
 *  live row it belongs to. */
function mobileEventIdFromSourceMessage(message: ChatMessage, conversation?: Conversation): string | undefined {
  if (message.role !== "participant" || (message.status ?? "done") === "pending" || !conversation) {
    return undefined;
  }
  const sourceMessageId = typeof message.metadata?.sourceMessageId === "string" ? message.metadata.sourceMessageId.trim() : "";
  if (!sourceMessageId) {
    return undefined;
  }
  const source = conversation.messages.find((candidate) => candidate.id === sourceMessageId);
  if (!source) {
    return undefined;
  }
  const sourceRunId = typeof source.metadata?.runId === "string" ? source.metadata.runId : "";
  return mobileEventIdFromMessage(source, sourceRunId);
}
