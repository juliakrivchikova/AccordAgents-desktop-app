import type { ChatProviderKind } from "./providers";

export interface ChatParticipantRequestInput {
  target: string;
  prompt: string;
  /** `now`: a busy target takes it at once (ChatParticipantRequestItem.deliver). */
  deliver?: "now";
  /** Its short title, set by the app only: an inferred request's is the
   *  reply's sentence that mentions the member (sessionsMentionSentenceTitle). */
  title?: string;
  reason?: string;
  /** The task on the board it works on (app_chat_delegate_task), set by the app only. */
  taskId?: string;
  /** It works on a part of that task, the main session being its assignee (set by the app only). */
  taskPart?: boolean;
}

export interface ChatParticipantRequestApprovalRequest {
  reason?: string;
  requests: ChatParticipantRequestInput[];
  resumeRequester?: boolean;
  source?: ChatParticipantRequestSource;
  requestMessageId?: string;
  batchId?: string;
}

export type ChatParticipantRequestSource = "mcp" | "inferred";

export type ChatParticipantRequestStatus =
  | "pending_approval"
  | "running"
  | "answered"
  | "resuming_requester"
  | "completed"
  | "failed"
  | "denied"
  | "interrupted";

export interface ChatParticipantRequestItem {
  targetParticipantId: string;
  targetHandle: string;
  /** The target's provider when it was asked: a member removed later keeps
   *  its logo in the sessions view (sessionsFormerMembers). */
  targetKind?: ChatProviderKind;
  prompt: string;
  /** The main session's short title for its task (app_chat_delegate_task),
   *  as T3 Code titles a thread: the sessions view names the member by it.
   *  Without one the task's first sentence stands in (sessionsTaskTitle). */
  title?: string;
  reason?: string;
  /** The task on the board this request works on (app_chat_delegate_task):
   *  the main session's resume says where that task went meanwhile. */
  taskId?: string;
  /** The target works on a part of that task (the task is split, the main
   *  session its assignee): it moves its part, not the task. */
  taskPart?: boolean;
  status: ChatParticipantRequestStatus;
  /** Asked with `deliver: "now"`: the target takes it at once even when it
   *  is busy, as a message typed into its CLI mid-turn (into its running
   *  turn, or its running turn is cut and it goes on with it in the same
   *  session). */
  deliver?: "now";
  /** While it waits for its target's turn on the device that asked: the run
   *  it waits as. Every device offers Send now and × by it (waitingRequests). */
  waitsAsRunId?: string;
  replyMessageId?: string;
  /** What it wrote before, when it compacted its context in between and went
   *  on (replyMessageId is the last of them). */
  earlierReplyMessageIds?: string[];
  /** It went out with another request in one turn of its target (TurnQueue
   *  takeCombinableTurns): it ends as that request's item for the same
   *  target ends, with its reply (updateParticipantRequestBatch);
   *  `replyMessageId` is the reply of that turn, which it reads as well. */
  answeredWith?: { requestMessageId: string; replyMessageId?: string };
  /** What its member wrote on this request after it answered it, on its
   *  own (a background command it left running finished, as Claude Code
   *  then notifies the parent again): each woke the requester once. */
  followUpReplyMessageIds?: string[];
  /** Those of them nobody could be woken with here (the chat archived, its
   *  requester gone or on another device): not woken now nor after, and no
   *  line in the chat says so. */
  unwokenFollowUpIds?: string[];
  createdAt: string;
  updatedAt: string;
  error?: string;
}

export interface ChatParticipantRequestBatch {
  id: string;
  requesterParticipantId: string;
  requesterHandle: string;
  source: ChatParticipantRequestSource;
  resumeRequester: boolean;
  status: ChatParticipantRequestStatus;
  depth: number;
  requesterDepth?: number;
  chainRootId?: string;
  createdAt: string;
  updatedAt: string;
  triggerMessageId?: string;
  /** The requester's turn that asked (its turnSegmentId): its own messages
   *  of that turn are not "going on" when a restart weighs resuming it. */
  requesterTurnSegmentId?: string;
  completedInToolCall?: boolean;
  /** An inline request (resumeRequester false) whose call returned before
   *  all its answers came (its timeoutMs passed, its CLI gave up on the call,
   *  a target waited for approval): its requester went on with its turn.
   *  While its call waits, the requester's turn is held as long as the
   *  members it asked are (chatWorkWaitsForUser). */
  inlineWaitEndedAt?: string;
  autoResumeMessageId?: string;
  /** The main session's task to a member it made for it
   *  (app_chat_delegate_task): how the member started. Such a request is not
   *  counted toward the per-turn count of app_chat_request_participants calls.
   *  `turnId`: the main-session turn that gave it; the tasks of one turn
   *  resume the main session once, when all of them have ended. */
  delegation?: { start: "clean" | "fork"; turnId?: string };
  /** The request its requester was answering when it asked this one (its
   *  device writes it when the request is made): the requester's turn with
   *  these answers answers that request too. */
  servesRequestId?: string;
  /** The requester's run that asked. */
  requesterRunId?: string;
  /** Its requester is not resumed with these answers (its device writes it):
   *  the request it served ended, its run was stopped, or the resume could
   *  not be made. */
  requesterResumeEnded?: { reason: "stopped" | "archived" | "failed" | "not-made"; at: string };
  items: ChatParticipantRequestItem[];
  error?: string;
}

/** How a member's reply stands to the request it answers, written by the
 *  member's device when its turn ends (RequestAnswers): only the device that
 *  wrote the request ends it, by this mark. A reply without one (an older
 *  machine runtime) is its answer. */
export interface ChatRequestAnswer {
  requestMessageId: string;
  /** `interim`: its turn ended while requests it made answering this one
   *  (`waitingOn`), or answers to the cards that block its task
   *  (`onTaskCards`), will resume it; `final`: its answer; `ended`: its turn
   *  ended without one; `follow-up`: written on its own after it answered. */
  state: "interim" | "final" | "ended" | "follow-up";
  waitingOn?: string[];
  onTaskCards?: true;
  /** ended: a Stop, a failure, or cut short (a quit, a restart) with no
   *  turn to go on in after its own compaction. */
  reason?: "stopped" | "failed" | "interrupted";
}

/** The User's Stop of members waiting, their turns over, on requests they
 *  made in tasks (RequestSettling.stopWaitingTasks): one task of one member
 *  (`requestMessageId` and `participantId`), every task a member waits in
 *  (`participantId`), or every such member of the chat (neither). */
export interface StopWaitingTaskRequest {
  conversationId: string;
  requestMessageId?: string;
  participantId?: string;
}
