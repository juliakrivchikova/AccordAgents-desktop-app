import type { AppBrowserToolName } from "../../../shared/appMcpToolContracts";
import type { AppMcpActor, ScriptApiContext } from "./types";

export type AppRosterChangeHandler = (actor: AppMcpActor, request: unknown) => Promise<unknown>;

export type AppRosterOptionsHandler = (actor: AppMcpActor) => Promise<unknown>;

export type AppRoleChangeHandler = (actor: AppMcpActor, request: unknown) => Promise<unknown>;

export type AppRoleOptionsHandler = (actor: AppMcpActor) => Promise<unknown>;

export type AppParticipantChangeHandler = (actor: AppMcpActor, request: unknown) => Promise<unknown>;

export type AppParticipantOptionsHandler = (actor: AppMcpActor) => Promise<unknown>;

export type AppPermissionChangeHandler = (actor: AppMcpActor, request: unknown) => Promise<unknown>;

export type AppToolPermissionHandler = (actor: AppMcpActor, request: unknown, signal?: AbortSignal) => Promise<unknown>;

/** A tool call that waits for the User: given a signal that aborts when the
 *  member's CLI gives up on the call. */
export type AppWaitingToolHandler = (actor: AppMcpActor, request: unknown, signal?: AbortSignal) => Promise<unknown>;

export type AppChatContextHandler = (actor: AppMcpActor) => Promise<unknown>;

export type AppChatParticipantsHandler = (actor: AppMcpActor) => Promise<unknown>;

export type AppChatParticipantActivityHandler = (actor: AppMcpActor, request?: unknown) => Promise<unknown>;

export type AppChatMessagesHandler = (actor: AppMcpActor, request: unknown) => Promise<unknown>;

export type AppChatAttachmentListHandler = (actor: AppMcpActor, request: unknown) => Promise<unknown>;

export type AppChatAttachmentReadHandler = (actor: AppMcpActor, request: unknown) => Promise<unknown>;

export type AppChatAttachmentExportHandler = (actor: AppMcpActor, request: unknown) => Promise<unknown>;

/** `abandoned`: the member's CLI gave up on the call (it cancelled it, its
 *  connection closed, the app's time limit passed). */
export type AppChatParticipantRequestHandler = (actor: AppMcpActor, request: unknown, abandoned?: AbortSignal) => Promise<unknown>;

export type AppChatCompactionRequestHandler = (actor: AppMcpActor, request: unknown) => Promise<unknown>;

export type AppChatParticipantRequestStatusHandler = (actor: AppMcpActor, request: unknown) => Promise<unknown>;

export type AppChatReactHandler = (actor: AppMcpActor, request: unknown) => Promise<unknown>;

export type AppChatSendMessageHandler = (actor: AppMcpActor, request: unknown) => Promise<unknown>;

export type AppChatSetTitleHandler = (actor: AppMcpActor, request: unknown) => Promise<unknown>;

export type AppChatDelegateTaskHandler = (actor: AppMcpActor, request: unknown) => Promise<unknown>;

export type AppChatStartAccordHandler = (actor: AppMcpActor, request: unknown) => Promise<unknown>;

/** The main session compacts another member (app_chat_compact_participant). */
export type AppChatCompactParticipantHandler = (actor: AppMcpActor, request: unknown) => Promise<unknown>;

/** The main session answers a member's approval card (app_chat_answer_approval)
 *  or stops a member (app_chat_stop_participant). */
export type AppChatMemberControlHandler = (actor: AppMcpActor, request: unknown) => Promise<unknown>;

export type AppArtifactToolHandler = (actor: AppMcpActor, toolName: string, request: unknown) => Promise<unknown>;

export type AppScriptToolHandler = (actor: AppMcpActor, toolName: string, request: unknown) => Promise<unknown>;
export type AppEnvironmentToolHandler = (actor: AppMcpActor, request: unknown) => Promise<unknown>;

export type AppMemoryToolHandler = (actor: AppMcpActor, toolName: string, request: unknown) => Promise<unknown>;

/** Messages to other chats' members, and new chats (shared/crossChat.ts). */
export type AppCrossChatToolHandler = (actor: AppMcpActor, toolName: string, request: unknown) => Promise<unknown>;

/** The User's comments, for the member they were sent to (shared/chatComments.ts). */
export type AppCommentToolHandler = (actor: AppMcpActor, toolName: string, request: unknown) => Promise<unknown>;

export type AppTaskToolHandler = (actor: AppMcpActor, toolName: string, request: unknown) => Promise<unknown>;

/** One piece of a browser tool's answer. */
export type AppToolPart = { type: "text"; text: string } | { type: "image"; data: string; mimeType: string };

/** `failed`: it was not all done, and the parts say what was. */
export interface AppToolAnswer {
  parts: AppToolPart[];
  failed: boolean;
}

/** The chat's browser, given to members where one is (the desktop app). */
export interface AppBrowserTools {
  /** The User lets members use it (Settings → General). */
  offered(): boolean;
  call(actor: AppMcpActor, toolName: AppBrowserToolName, request: unknown, signal?: AbortSignal): Promise<AppToolAnswer>;
}

export type AppUrgentAlertToolHandler = (actor: AppMcpActor, request: unknown) => Promise<unknown>;

/** Answers the plain-HTTP script API; a thrown error with a numeric
 *  `status` becomes that HTTP status. */
export type ScriptApiHandler = (context: ScriptApiContext, route: "messages", body: unknown) => Promise<unknown>;
