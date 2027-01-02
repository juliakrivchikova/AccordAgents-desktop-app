import type { DeviceEventBlobReference } from "../deviceEventBlobs";
import type { UrgentAlertView } from "../urgentAlerts";
import type { DeclinedRequest, LockedChangeOutcome } from "./artifacts";
import type { ChatCardRefusal, ChatPendingChoice, ChatPendingMention, ChatServerCardMark } from "./cards";
import type { ChatImportNotice } from "./cliImport";
import type { ChatParticipantRequestBatch, ChatRequestAnswer } from "./memberRequests";
import type { ChatMessageSessionCut, ChatStaleRunRecovery } from "./members";
import type { ChatProviderKind } from "./providers";
import type { RepoFileMention } from "./repositories";
import type { ChatRosterChangeOutcome } from "./rosterChanges";
import type { ChatSkillMention } from "./skills";

export type ChatReactionActorKind = "user" | "participant";

export interface ChatReactor {
  actorId: string;
  actorLabel: string;
  actorKind: ChatReactionActorKind;
  at: string;
}

export type ChatMessageReactions = Record<string, ChatReactor[]>;

/** One background task a member left running (Claude Code
 *  `run_in_background`): its name and when it started (ISO). The start is
 *  missing from a machine on an older runtime, which sends names only. */
export interface ChatBackgroundTask {
  label: string;
  startedAt?: string;
  /** The member's reply whose turn started it (its task is that reply's). */
  messageId?: string;
}

/** A chat member's live background work; an empty list means none is
 *  running any more. */
export interface ChatBackgroundTasksEvent {
  conversationId: string;
  participantId: string;
  tasks: ChatBackgroundTask[];
  /** The member's process still runs with the environment variables it
   *  started with: Settings → Environment changed, and it restarts with the
   *  new ones (resuming the same conversation) once these tasks finish. */
  environmentPending?: boolean;
  /** An empty list because the member's CLI process went away with them
   *  still running (a quit, a crash, a kill, a restart): stopped, not
   *  finished. Not set when the CLI said they ended. */
  lost?: boolean;
}

/** What a member wrote during its turn with app_chat_send_message, kept in
 *  its running reply (shared/interimPosts.ts): shown inside the reply, in
 *  order, like the text a CLI writes between its tool calls. */
export interface ChatInterimPost {
  id: string;
  content: string;
  createdAt: string;
  /** Where the turn's streamed text stood when it was posted (its length),
   *  and the newest activity of the turn then, so a running reply shows the
   *  post in order with them. */
  afterContentLength?: number;
  afterActivitySequence?: number;
  /** Its pictures, among the reply's imageAttachments. */
  attachmentIds?: string[];
}

/** The reply a turn-finished note points at, and the member who wrote it. */
export interface ChatTurnFinishedNoteMetadata {
  messageId: string;
  participantId: string;
  participantLabel: string;
}

/** Where the work a reply stopped for its member's own compaction stands:
 *  waiting for the User's card, compacting (or behind another turn), gone on,
 *  or ended there, with why. It only moves down this list. */
export interface ChatSelfCompactionMark {
  state: "card" | "waiting" | "ended" | "resumed";
  /** ended: a Stop; cut short (a quit, a restart); its next turn could not
   *  start (`error`); or there was nothing to go on with any more. */
  reason?: "stopped" | "interrupted" | "failed" | "not-continued";
  error?: string;
}

/** A scheduled task's link to the request its creator made it for
 *  (ChatMessageMetadata.scriptFollowUpOf). */
export interface ChatScriptFollowUpLink {
  requestMessageId: string;
  /** The member that created the task: only its replies follow it up. */
  participantId: string;
}

export interface ChatMessageMetadata {
  /** The launch of an Accord the chat's main session started
   *  (app_chat_start_accord, docs/main-session.md): written as its message,
   *  read as an Accord card like the User's own launch (accordLaunchCard.ts). */
  accordLaunchByMainSession?: boolean;
  /** An urgent alert a member raised (shared/urgentAlerts.ts): the User's
   *  server writes this message and keeps the alert's state in it. */
  urgentAlert?: UrgentAlertView;
  /** A machine member could not start because the machine's copy of the
   *  project is gone: the computer that made the copy forgets it, so the
   *  next message copies it again. */
  missingProjectCopy?: { machineId: string; sourcePath: string };
  /** A reply that ended for the compaction its member asked for
   *  (app_chat_request_compaction): the member goes on by itself after it, in
   *  a turn of its own (SelfCompactionResumes.continueAfterSelfCompaction). Written by
   *  the member's device and read by the one that waits for its answer. */
  selfCompaction?: ChatSelfCompactionMark;
  /** How this reply stands to the request it answers (ChatRequestAnswer). */
  requestAnswer?: ChatRequestAnswer;
  /** The line that wakes a requester with a follow-up to its request
   *  (RequestSettling): which one; `ran` once its turn ran to its end here
   *  (written with that turn's replies; a Stop of the User's in it too),
   *  `notRun` when it ended without running (a Stop before it began). A line
   *  with neither was cut by a quit or a crash, or its turn did not start:
   *  the next start wakes it. */
  followUpWake?: { requestMessageId: string; replyMessageId: string; ran?: true; notRun?: true };
  /** The member's own plan as its CLI left it at this reply (shared/taskPlan.ts):
   *  its next turn goes on from it, and its task on the board shows it. */
  plan?: import("../taskPlan").PlanStep[];
  /** The line that woke the chat's main session because a member doing its
   *  task waits on an approval card (MainApprovals): once per card. */
  approvalWake?: { approvalId: string; participantId: string };
  /** The line a member goes on with after a restart of the app cut its turns
   *  (CutMembers): the run it goes on in, the runs it goes on from, and how
   *  many times in a row that happened to this work. */
  goesOnAfterRestart?: { participantId: string; runId: string; cutRunIds: string[]; times: number };
  /** The line that told the chat's main session a task got to a blocked or
   *  done column (ChatTasks): once per move. */
  taskWake?: { taskId: string; columnSeq: number; column: string; movedBy: string };
  /** On a line that woke a requester or the main session: the members whose
   *  answer, follow-up, card, comment or move of a task it is about. */
  fromMemberIds?: string[];
  /** On the main session's reply to such a line: whose message it handles
   *  ("Handled message from …"). */
  handledMemberIds?: string[];
  /** The main session ended a turn the User did not ask for with nothing new
   *  for her (shared/nothingNew.ts), or a member ended the turn on her own
   *  message without a word: only "Worked for …" is drawn, nobody is
   *  notified, and the chat keeps its place in the lists. */
  nothingNew?: true;
  /** A comment under a task the member works on or follows, or its move to
   *  a blocked or done column (shared/tasks.ts TaskNotice): written into the
   *  member's chat by the User's server alone, with the turn that wakes it. */
  taskNotice?: import("../tasks").TaskNotice | import("../taskCards").TaskCardNotice;
  /** A message a member of another chat of the project sent this one
   *  (shared/crossChat.ts CrossChatNotice), written the same way. */
  crossChat?: import("../crossChat").CrossChatNotice;
  /** What the User did to a paper that ends something a member asked of her
   *  there (shared/paperNotices.ts), written the same way, never shown. */
  paperNotice?: import("../paperNotices").PaperNotice;
  /** The chat's main session stopped or killed a member
   *  (app_chat_stop_participant): shown in the chat, desktop and phone. */
  memberStop?: ChatMemberStopNote;
  /** The line a member's provider switch left: shown, in that member's session in the sessions view. */
  providerSwitch?: { participantId: string };
  /** The message's place in the User's server's order (agreement Д1): set
   *  by the server when it accepted the message, the same on every device. */
  serverSeq?: number;
  /** The device that wrote the message on the server, the only one that may
   *  change it (agreement Д2). */
  serverWriter?: string;
  /** This device's view of the turns the message asked for, by member (who
   *  took each, whether it was asked to stop). Never sent to the server. */
  serverTurns?: Record<string, { runId: string; state: "requested" | "claimed" | "stopped" | "finished"; executorDeviceId?: string; stopRequested?: boolean; outcome?: "done" | "error" | "stopped" | "interrupted" | "withdrawn" }>;
  /** A bubble shown here for a member that runs on another device, until that
   *  device writes the real one. Never sent to the server. */
  serverPlaceholder?: boolean;
  /** The User's server refused this message, with its reason (agreement Д3:
   *  shown instead of "sent"). Never sent to the server. */
  serverRejected?: string;
  /** This device's view of a card the message's member waits on that runs
   *  on another device: answered (from any device), and not applied there
   *  yet. Shown as answered and waiting; never sent to the server. */
  serverCard?: ChatServerCardMark;
  /** Answers to this message's mention approvals its device could not apply
   *  (the last few), shown with the card asked again. */
  mentionCardRefusals?: ChatCardRefusal[];
  rosterChange?: ChatRosterChangeOutcome;
  /** Machines transport, Rule 2: a Stop was requested but the member's
   *  machine has not confirmed it yet (shown honestly instead of "stopped");
   *  kept apart from the content so delivered text is never overwritten. */
  stopPending?: { machineName: string; at: string };
  machinePending?: { machineName: string; at: string; reason?: string };
  /** Machines transport: this member's turn never left the desktop (stopped
   *  while preparing, or refused before it was sent), so the desktop, not the
   *  member's home machine, settles the bubble. */
  machineTurnNotSent?: boolean;
  cloudRunPreparation?: import("../cloudRunPreparation").CloudRunPreparationProgress;
  /** Machines transport: the result already folded into this bubble
   *  (identified by the machine's finishedAt), so a redelivery of the same
   *  result is applied once while a real result still replaces a provisional
   *  desktop-side outcome such as a timeout. */
  machineOutcome?: { runId: string; status: string; finishedAt?: string; receiptId?: string };
  threadId?: string;
  parentMessageId?: string;
  chatThreadRootId?: string;
  reactions?: ChatMessageReactions;
  staleRunRecovery?: ChatStaleRunRecovery;
  /** "stop-unconfirmed": machines transport, Rule 2 — a Stop the member's
   *  machine never confirmed; shown as such, never as "stopped by user". */
  terminalReason?: "user-stopped" | "stop-unconfirmed";
  /** "user-stopped" by the User's quit, not her Stop. */
  endedByQuit?: true;
  mentions?: string[];
  skillMentions?: ChatSkillMention[];
  repoFileMentions?: RepoFileMention[];
  imageAttachments?: ChatImageAttachment[];
  fileAttachments?: ChatFileAttachment[];
  pendingMentions?: ChatPendingMention[];
  pendingChoice?: ChatPendingChoice;
  participantRequest?: ChatParticipantRequestBatch;
  hiddenFromTimeline?: boolean;
  sourceMessageId?: string;
  requesterParticipantId?: string;
  requesterContinuationRequested?: boolean;
  approvedContinuation?: boolean;
  syncedThroughMessageId?: string;
  runId?: string;
  mobileEventId?: string;
  turnSegmentId?: string;
  participantRequestDepth?: number;
  participantRequestBatchId?: string;
  participantRequestChainRootId?: string;
  /** A reply to requests from other members, or to scheduled tasks' posts,
   *  that waited for the member while it was busy and went out with its
   *  trigger in one turn: their messages' ids (the trigger's own is
   *  sourceMessageId). Each of them is answered by this reply. */
  combinedRequestMessageIds?: string[];
  nativeCommand?: {
    name: "goal";
    objective: string;
  };
  compaction?: {
    triggeredBy: "user" | "agent";
    participantId: string;
    outcome: "completed" | "failed" | "no-active-session";
    instructionsProvided: boolean;
    /** The main session that compacted this member (`app_chat_compact_participant`). */
    requestedByParticipantId?: string;
    /** The CLI that compacted it, whose words its line in the sessions view
     *  uses. Absent on lines from before 2026-11-26 and from a machine on an
     *  older runtime: the member's current CLI is used then. */
    cli?: ChatProviderKind;
  };
  /** A machine's hidden answer to a `session.export` turn: where it put the
   *  member's session on the User's server for its move. */
  memberSessionExport?: import("../memberSessionMove").MemberSessionExportReport;
  /** A machine's hidden word that it took the session its member was handed. */
  memberSessionTaken?: import("../memberSessionMove").MemberSessionTakenReport;
  /** The computer's hidden word that a move it asked a machine for was not
   *  made: the machine lets the member's held turns go. */
  memberMoveCancelled?: { participantId: string; runId: string };
  workedMs?: number;
  /** Not the end of its turn: its member took the next message in the middle
   *  of it, and the turn went on in that message's reply. As in the CLI's
   *  transcript its steps stay open; each part has a "Worked for" of its own
   *  (the User, 2026-12-26; a part from before that has none, and its turn's
   *  last part counts the whole turn). */
  turnContinues?: true;
  /** A reply to a message delivered now (Send now, a request with `deliver:
   *  "now"`): the runs of its member's turn that were running when it was
   *  delivered. One of them that ends as a turn that goes on (turnContinues)
   *  goes on in this reply, so a request it answered gets the answer this
   *  turn ends with, as in the CLI, where a message typed mid-turn stops
   *  nothing. */
  continuesRunIds?: string[];
  /** A member's reply that ended a turn: where its CLI session stood then,
   *  so Fork to new chat copies the session up to it. Written by the device
   *  that ran the turn, when its CLI said (Claude Code's stream, Codex's
   *  turn). */
  sessionCut?: ChatMessageSessionCut;
  /** The line that opens a chat imported from a CLI thread: where its
   *  history comes from (src/shared/types/cliImport.ts). Shown on every
   *  device, though it is a system line. */
  importNotice?: ChatImportNotice;
  queuedBehind?: { handle: string };
  /** The reply waits behind its member's turn before it: the shared word
   *  of `queuedBehind` (which stays on the device), so the phone shows it
   *  queued, with no clock. */
  turnQueued?: true;
  /** The User took a waiting message back before its member took it: on the
   *  reply that never began, or on the line that stands in its place. No
   *  later turn is given that message (chat/turns/takenBackMessages.ts). */
  takenBack?: { participantId: string; messageId: string };
  /** Her queued message's text was edited then (the queue's pencil): the
   *  latest edit is its text in every copy (mergeStoredChat.ts). */
  editedAt?: string;
  /** Her edit of this queued message asked from another device: how each
   *  member's device answered it (only her server writes this; turn.edit). */
  queueEdit?: { editId: string; states: Record<string, "refused" | "saved">; reason?: string };
  /** What came of the changes of locked text its answers (`comments`) let
   *  through, by the answer's id: the server made them as it took the message
   *  in, and only it writes this (hub/hubOps/allowedChanges.ts). */
  lockedChanges?: Record<string, LockedChangeOutcome>;
  /** The requests about locked text its answers declined, by the answer's id:
   *  the server's too, which gives them back to the paper when the message is
   *  taken out of the queue (hub/hubOps/declinedRequests.ts). */
  declinedRequests?: Record<string, DeclinedRequest>;
  /** When a reply that waited behind its member's turn before it began its
   *  own turn: its "Working for …" counts from here, not from when it was
   *  queued (desktop and phone). */
  turnStartedAt?: string;
  /** When the turn a message joined began, on that message's reply (its own
   *  clock starts at turnStartedAt): the member's row counts from here. */
  turnBeganAt?: string;
  /** When its member took the message a queued reply answers: the moment a
   *  Claude Code member took it mid-turn, or its own turn began. The reply, and a message
   *  of the User's it answers, stand there in the timeline
   *  (shared/timelineBottom.ts). */
  takenAt?: string;
  appMessageSource?: string;
  /** Set on messages a scheduled script posted. */
  scriptId?: string;
  scriptName?: string;
  /** On a scheduled task's message: the member that created the task and its
   *  chat, whose rights and approvals there decide on the server whom a task
   *  on a machine may wake. */
  scriptOwner?: { conversationId: string; participantId: string };
  /** On the computer's line about a scheduled task that moved with its
   *  member: the task, and the members it wakes. A machine it moved to goes
   *  on waking them (hubMachineScope machineTaskMayWake). */
  scriptMoved?: { scriptId: string; participantIds: string[] };
  /** On a scheduled task's message that wakes the member which created the
   *  task while it answered a request: that request. Every reply of a turn
   *  it wakes that member in is a follow-up of it, as a background command's
   *  result is (requests/requestAnswers.ts, addedAnswerFor). */
  scriptFollowUpOf?: ChatScriptFollowUpLink;
  artifactEventId?: string;
  /** An artifact note: the Accord launch message its document belongs to, so
   *  that Accord's card shows the step instead of a card of its own. */
  accordLaunchMessageId?: string;
  /** Who leads that Accord and who is in it, as its launch names them, so the
   *  Accord's card can be drawn when the launch itself is not loaded. */
  accordLaunch?: { facilitator: string; members: string[] };
  /** On the line a closed Accord leaves in the chat (appMessageSource
   *  ACCORD_CLOSED_SOURCE): the launch message of the Accord it folds. */
  accordClosed?: { launchMessageId: string; title?: string };
  /** On a turn-finished note (appMessageSource TURN_FINISHED_NOTE_SOURCE): the
   *  member's reply it points at, which had other messages below it when the
   *  turn ended. */
  turnFinishedNote?: ChatTurnFinishedNoteMetadata;
  /** A member's reply: what it posted during its turn, oldest first. */
  interimPosts?: ChatInterimPost[];
  /** A User's message: the comments it carries, each with its place
   *  (shared/chatComments.ts); its text says the same in words. */
  comments?: import("./chatComments").ChatComment[];
  /** She sent with it all she had on a paper, or on files and replies (Send all), not one comment by itself; "goes-on": more than one message takes, the rest is in the next. */
  sentAll?: true | "goes-on";
  /** The papers it publishes and signs, as she sent it, and what came of each: that, only the server writes. */
  papersSent?: import("./papers").PaperSent[];
  paperOutcomes?: Record<string, import("./papers").PaperSentOutcome>;
  /** A member's reply: the comments that turn took off as done, by id. */
  commentsDone?: string[];
  /** A member's reply that ended a turn: the files that turn changed, as
   *  its CLI reported its edits (shared/fileChanges.ts). */
  fileChanges?: import("./fileChanges").ChatFileChanges;
  /** The sites its member opened in a browser during the turn
   *  (shared/openedSites.ts). */
  openedSites?: ChatOpenedSite[];
  activityEvents?: ChatAgentActivityEvent[];
  processingTranscript?: ChatProcessingTranscript;
  remoteRunStatus?: ChatRemoteRunStatus;
  executionLease?: ChatExecutionLeaseMetadata;
  executionLeaseSuperseded?: boolean;
  accordResolution?: ChatAccordResolutionMetadata;
  autoWatchTrigger?: {
    participantId: string;
    reason: string;
    messageIds: string[];
  };
  /** A User's message: every member it asks, as the device it was written on
   *  resolved them, including those that device asks itself later (a cloud
   *  member whose machine still gets the project, an Accord's facilitator).
   *  A member watching the chat is not woken for it: its own turn answers it.
   *  Unlike deliveryTargets it asks the server for nothing. */
  askedParticipantIds?: string[];
}

export interface ChatExecutionLeaseMetadata {
  conversationId: string;
  participantId: string;
  participantSessionId: string;
  leaseId: string;
  holderId: string;
  generation: number;
  status: "active" | "released" | "reclaimed" | "conflict";
  acquiredAt: string;
  heartbeatAt: string;
  expiresAt: string;
  releasedAt?: string;
}

export type ChatRemoteRunPhase =
  | "preparing-worker"
  | "syncing-files"
  | "launching-session"
  | "waiting-for-runner"
  | "waiting-for-response"
  | "processing-request"
  | "waiting-for-approval"
  | "terminal";

export interface ChatRemoteRunStatus {
  phase: ChatRemoteRunPhase;
  label: string;
  detail?: string;
  startedAt: string;
  updatedAt: string;
  processingStartedAt?: string;
}

/** `warning`: a CLI's own warning ("⚠ …" in Codex's terminal), a notice about the run like `status`. */
export type ChatAgentActivityKind = "tool" | "command" | "file-edit" | "web" | "approval" | "status" | "warning";

export interface ChatAgentActivityEvent {
  id: string;
  sequence: number;
  itemId?: string;
  kind: ChatAgentActivityKind;
  label: string;
  detail?: string;
  createdAt: string;
  status?: "started" | "completed" | "failed";
  afterContentLength?: number;
}

/** `pane`: the app's built-in browser; `chrome`: the User's Chrome;
 *  `browser`: one a member's tool runs by itself (Playwright). */
export interface ChatOpenedSite {
  url: string;
  via: "pane" | "chrome" | "browser";
}

export interface ChatProcessingTranscript {
  content: string;
  capturedAt: string;
  originalLength: number;
  retainedStart?: number;
  truncated?: boolean;
  omittedActivityEventCount?: number;
}

export interface ChatLastMessageByParticipantEntry {
  messageId: string;
  sequence: number;
  // ISO timestamp of the pointed message. This — not `sequence` — is the authoritative
  // recency key: the array index is window-relative under pagination and not comparable
  // across opens, so ordering by it froze pointers on stale messages.
  createdAt?: string;
  threadRootId?: string;
}

export type ChatLastMessageByParticipant = Record<string, ChatLastMessageByParticipantEntry>;

export interface ChatPromptContextPointerEntry {
  messageId: string;
  sequence: number;
  createdAt?: string;
  /** Its place in the server's order, once the server took it: the order the
   *  chat is read in (sortByServerOrder), which the devices' clocks may not keep. */
  serverSeq?: number;
  /** The newest post of a reply still being written that the member has
   *  read (pendingReplyPostsForPromptContext), when newer than the message
   *  above: its next turn reads only posts made after it. */
  postsReadThrough?: string;
  /** Messages before it that a turn left to turns of their own, which waited
   *  then (messagesOfOwnTurns): one whose turn ended before the member had it
   *  is given with the next turn. */
  leftIds?: string[];
  /** When this device wrote the pointer: a member's context that started
   *  over (forgottenAt) keeps only pointers written after it. */
  committedAt?: string;
}

export type ChatPromptContextPointerScope =
  | { type: "timeline" }
  | { type: "thread"; threadRootId: string };

export interface ChatPromptContextPointerAdvance {
  scope: ChatPromptContextPointerScope;
  entry: ChatPromptContextPointerEntry;
}

export interface ChatPromptContextParticipantPointers {
  timeline?: ChatPromptContextPointerEntry;
  threads?: Record<string, ChatPromptContextPointerEntry>;
  /** The member's chat context started over at this time (its session
   *  started clean): a pointer to a message from before it, held by a copy
   *  of the chat read earlier, is not taken back when copies are merged. */
  forgottenAt?: string;
}

export type ChatPromptContextPointers = Record<string, ChatPromptContextParticipantPointers>;

// Lightweight, optional metadata a facilitator can attach to a canonical /accord
// resolution message for verification/debugging. This is NOT an app-state decision
// engine — approval authority remains the `✅` reactor set on the canonical message.
export interface ChatAccordResolutionMetadata {
  version?: number;
  sourceMessageId?: string;
  selectedParticipantIds?: string[];
  requiredApproverIds?: string[];
  supersedesMessageId?: string;
  status?: string;
}

export type ChatImageMimeType = "image/png" | "image/jpeg" | "image/webp";

export interface ChatImageInput {
  filename?: string;
  mimeType: string;
  dataBase64: string;
}

export interface ChatImageAttachment {
  id: string;
  filename: string;
  mimeType: ChatImageMimeType;
  sizeBytes: number;
  width: number;
  height: number;
  storageKey: string;
  createdAt: string;
  /** The picture's bytes on the User's server, put there by the device that
   *  made it (the phone, the computer or a machine) before its message, so
   *  every other device reads it from there. Absent on pictures made before
   *  devices put their pictures on the server. */
  hubBlob?: DeviceEventBlobReference;
}

export interface ChatFileInput {
  filename?: string;
  mimeType?: string;
  dataBase64: string;
}

export interface ChatFileAttachment {
  id: string;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  storageKey: string;
  createdAt: string;
  /** The file's bytes on the User's server, put there by the device that
   *  made it before its message, so every other device reads it from there. */
  hubBlob?: DeviceEventBlobReference;
}

export type ChatAttachment = ChatImageAttachment | ChatFileAttachment;

/** What the User attaches to a text of hers, as she picked it. */
export interface AttachedInputs {
  imageAttachments?: ChatImageInput[];
  fileAttachments?: ChatFileInput[];
}

/** What she sends from this device: what she attached to it is not among its files yet. */
export type Given<T> = T & { inputs?: AttachedInputs };

/** What she attached, once it is among the chat's files. */
export interface Attached {
  imageAttachments?: ChatImageAttachment[];
  fileAttachments?: ChatFileAttachment[];
}

export interface ReviewProgress {
  runId: string;
  phase: "initial" | "extract" | "arbiter" | "decisions" | "debate" | "summary" | "done" | "cancelled" | "error";
  message: string;
  participantLabel?: string;
  agentProgress?: AgentRunProgress;
  findingTitle?: string;
  completed?: number;
  total?: number;
  /** A member's restart: the members list shows it (and a machine's wait)
   *  on that member's row until it ends. */
  memberRestart?: { participantId: string; waiting?: boolean };
  createdAt: string;
}

export interface AgentRunProgress {
  participantId?: string;
  participantLabel: string;
  state: "running" | "finished";
  activity?: string;
  activityEvents?: ChatAgentActivityEvent[];
  /** The member's own plan as it stands now (persisted in metadata.plan on completion). */
  plan?: import("../tasks").TaskPlanStep[];
  /** When the CLI last stated or updated `plan` (ISO timestamp), so later text/tool
   *  frames carrying the same plan do not bump task sync timestamps. */
  planAt?: string;
  messageId?: string;
  partialContent?: string;
  remoteRunStatus?: ChatRemoteRunStatus;
  /** The mobile event id of the phone-sent message this run is answering.
   *  The phone keys its in-progress row by this id while the run itself gets
   *  a fresh id, so live frames must carry it or a watcher can never bind
   *  them to the row it follows. */
  mobileEventId?: string;
}

export interface ChatMessage {
  id: string;
  /** "script": posted by a scheduled script the User approved; its name is
   *  in participantLabel and metadata.scriptName. */
  role: "user" | "participant" | "system" | "summary" | "script";
  participantId?: string;
  participantLabel?: string;
  content: string;
  createdAt: string;
  status?: "pending" | "done" | "error";
  progressPhase?: ReviewProgress["phase"];
  metadata?: ChatMessageMetadata;
}

/** What the main session's Stop of a member came to, as its line says it. */
export interface ChatMemberStopNote {
  byParticipantId: string;
  byHandle: string;
  participantId: string;
  handle: string;
  /** stopped: nothing of it runs any more; killed: its processes were
   *  killed; running: something of it still runs. */
  outcome: "stopped" | "killed" | "running";
  reason?: string;
}
