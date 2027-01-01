/**
 * App tool wiring shared by the desktop main process and the headless machine
 * runtime (machines transport, work item 2). Every machine serves the full App
 * MCP tool registry from its own copy, so the handler set must be identical
 * wherever ChatService and the documents (ArtifactClient, which writes every
 * change through the User's server) run.
 */

import { UrgentAlertOutbox, type UrgentAlertCardHost, type UrgentAlertOutboxStore, type UrgentAlertServerAccess } from "./services/urgentAlertTools";
import type { UrgentAlertView } from "../shared/urgentAlerts";
import { decisionCards, looseOptionsProblem } from "../shared/decisionCards";
import { documentWords } from "../shared/documentWords";
import { askedLockOf, lockedChangeAnswer } from "../shared/lockedChange";
import { lockedTextOf } from "../shared/lockedText";
import { missingPictures } from "../shared/paperFiles";
import { PAPER_NEXT_STEP } from "../shared/taskPapers";
import type {
  ArtifactDraftAudiencePolicyByAuthor,
  ArtifactResult,
  PublishArtifactSourceRequest,
  DecisionAnswer,
  PublishedArtifactReadResult
} from "../shared/types";
import type { ArtifactOperations } from "./services/artifactClient";
import { validateArtifactCreateToolRequest } from "./services/artifactToolRequest";
import { wholeRevision } from "./services/paperRevision";
import type { ChatService } from "./services/chat";
import { paperFileForTool } from "./services/chat/attachments/paperFiles";
import { callMemoryTool, memoryAccessNow, OtherChatReadError, readOtherChatArtifactsViaServer, type MemoryServerAccess, type OwnCliMemoryPlaces } from "./services/memoryTools";
import type { ChatArtifactsRequest } from "../shared/memory";
import { callTaskTool, isTaskChangeTool, taskAccessNow, type TaskServerAccess } from "./services/taskTools";
import { APP_MEMORY_WRITE_TOOL } from "../shared/appMcpToolContracts";
import {
  APP_ARTIFACT_ADD_FILE_TOOL,
  APP_ARTIFACT_CREATE_TOOL,
  APP_ARTIFACT_DRAFT_LIST_TOOL,
  APP_ARTIFACT_DRAFT_READ_TOOL,
  APP_ARTIFACT_DRAFT_REPLACE_TOOL,
  APP_ARTIFACT_DRAFT_SAVE_TOOL,
  APP_ARTIFACT_DRAFT_SET_ROSTER_TOOL,
  APP_ARTIFACT_DRAFT_SUBMIT_TOOL,
  APP_ARTIFACT_DRAFT_WITHDRAW_TOOL,
  APP_ARTIFACT_DIFF_TOOL,
  APP_ARTIFACT_LIST_TOOL,
  APP_ARTIFACT_PUBLISH_TOOL,
  APP_ARTIFACT_READ_FILE_TOOL,
  APP_ARTIFACT_READ_TOOL,
  APP_ARTIFACT_RENAME_TOOL,
  APP_ARTIFACT_REQUEST_CHANGE_TOOL,
  APP_ARTIFACT_REVISE_TOOL,
  APP_ARTIFACT_SET_ARCHIVED_TOOL,
  APP_ARTIFACT_SET_RATIONALE_TOOL,
  APP_ARTIFACT_SET_ACCESS_TOOL,
  APP_ARTIFACT_SIGN_TOOL,
  type AppMcpService
} from "./services/appMcp";

/** What the app itself knows about the call, never taken from the member's
 *  arguments: the chat message a new collection is started for. */
export interface ArtifactToolContext {
  originMessageId?: string;
  /** The subject of the Accord the collection is started for, word for word
   *  from its launch: it is the document's subject, whatever the member sent. */
  subject?: string;
}

export type ArtifactToolDispatcher = (
  member: string,
  conversationId: string,
  toolName: string,
  rawRequest: unknown,
  context?: ArtifactToolContext
) => Promise<unknown>;

/** Registers every chat-facing app tool handler on the App MCP service. */
export function wireChatAppToolHandlers(appMcpService: AppMcpService, chatService: ChatService): void {
  appMcpService.setRosterChangeHandler((actor, request) => chatService.requestRosterChangeFromTool(actor, request));
  appMcpService.setRosterOptionsHandler((actor) => chatService.describeRosterOptionsForTool(actor));
  appMcpService.setRoleChangeHandler((actor, request) => chatService.requestRoleChangeFromTool(actor, request));
  appMcpService.setRoleOptionsHandler((actor) => chatService.describeRoleOptionsForTool(actor));
  appMcpService.setParticipantChangeHandler((actor, request) => chatService.requestParticipantChangeFromTool(actor, request));
  appMcpService.setParticipantOptionsHandler((actor) => chatService.describeParticipantOptionsForTool(actor));
  appMcpService.setPermissionChangeHandler((actor, request) => chatService.requestPermissionChangeFromTool(actor, request));
  appMcpService.setToolPermissionHandler((actor, request, signal) => chatService.requestToolPermissionFromTool(actor, request, signal));
  appMcpService.setConnectorSignInHandler((actor, request, signal) => chatService.requestConnectorSignInFromTool(actor, request, signal));
  appMcpService.setChatContextHandler((actor) => chatService.describeChatContextForTool(actor));
  appMcpService.setChatParticipantsHandler((actor) => chatService.describeChatParticipantsForTool(actor));
  appMcpService.setChatParticipantActivityHandler((actor, request) => chatService.describeChatParticipantActivityForTool(actor, request));
  appMcpService.setChatMessagesHandler((actor, request) => chatService.readChatMessagesForTool(actor, request));
  appMcpService.setChatAttachmentListHandler((actor, request) => chatService.listChatAttachmentsForTool(actor, request));
  appMcpService.setChatAttachmentReadHandler((actor, request) => chatService.readChatAttachmentForTool(actor, request));
  appMcpService.setChatAttachmentExportHandler((actor, request) => chatService.exportChatAttachmentForTool(actor, request));
  appMcpService.setChatParticipantRequestHandler((actor, request, abandoned) => chatService.requestParticipantsFromTool(actor, request, abandoned));
  appMcpService.setChatCompactionRequestHandler((actor, request) => chatService.requestSelfCompactionFromTool(actor, request));
  appMcpService.setChatParticipantRequestStatusHandler((actor, request) => chatService.memberRequestFromTool("status", actor, request));
  appMcpService.setChatChangeRequestHandler((actor, request) => chatService.memberRequestFromTool("change", actor, request));
  appMcpService.setChatReactHandler((actor, request) => chatService.reactToMessageFromTool(actor, request));
  appMcpService.setChatSendMessageHandler((actor, request) => chatService.sendChatMessageFromTool(actor, request));
  appMcpService.setChatSetTitleHandler((actor, request) => chatService.setChatTitleFromTool(actor, request));
  appMcpService.setChatDelegateTaskHandler((actor, request) => chatService.delegateTaskFromTool(actor, request));
  appMcpService.setChatStartAccordHandler((actor, request) => chatService.startAccordFromTool(actor, request));
  appMcpService.setChatCompactParticipantHandler((actor, request) => chatService.compactParticipantFromTool(actor, request));
  appMcpService.setChatAnswerApprovalHandler((actor, request) => chatService.memberControlFromTool("answer", actor, request));
  appMcpService.setChatAskUserHandler((actor, request) => chatService.memberControlFromTool("ask", actor, request));
  appMcpService.setChatStopParticipantHandler((actor, request) => chatService.memberControlFromTool("stop", actor, request));
  appMcpService.setCommentToolHandler((actor, toolName, request) => chatService.comments.toolFromApp(actor, toolName, request));
  appMcpService.setCrossChatToolHandler((actor, toolName, request) => chatService.crossChat.toolFromApp(actor, toolName, request));
  appMcpService.setScriptToolHandler((actor, toolName, request) => chatService.scriptToolFromApp(actor, toolName, request));
  appMcpService.setEnvironmentToolHandler((actor, request) => chatService.environmentSaves.environmentToolFromApp(actor, request));
}

/** Registers members' memory tools (shared/memory.ts) and gives the chat
 *  service the same way to the server for the list shown at a session's
 *  start. `access` is read at each call: the link to the server may start
 *  after the tools are wired. */
export function wireMemoryToolHandler(
  appMcpService: AppMcpService,
  chatService: ChatService,
  access: () => MemoryServerAccess | undefined,
  /** Told when a member's note was written (the computer's usage signals). */
  onNoteWritten?: () => void,
  /** Where members' CLIs keep their own memory: their copies on the server
   *  are left out of their list of notes (CliMemorySync.ownMemoryPlaces). */
  ownCliMemory?: OwnCliMemoryPlaces,
  /** The app's own skills (appSkillsSourceRoot): the `memory` skill each
   *  member gets in its skills folder (MemberSkills). */
  skillsSourceRoot?: () => string | undefined
): void {
  appMcpService.setMemoryToolHandler(async (actor, toolName, request) => {
    const result = await callMemoryTool(memoryAccessNow(access), actor, toolName, request);
    if (onNoteWritten && toolName === APP_MEMORY_WRITE_TOOL && (result as { ok?: unknown } | undefined)?.ok === true) {
      try {
        onNoteWritten();
      } catch {
        // An observer never changes the tool's answer.
      }
    }
    return result;
  });
  chatService.setMemoryAccess(access, ownCliMemory, skillsSourceRoot);
}

/** Registers members' task tools (shared/tasks.ts). `access` is read at each
 *  call: the link to the server may start after the tools are wired.
 *  `onChanged`: told after a change the server took (the windows showing
 *  tasks are told). */
export function wireTaskToolHandler(
  appMcpService: AppMcpService,
  access: () => TaskServerAccess | undefined,
  onChanged?: () => void
): void {
  appMcpService.setTaskToolHandler(async (actor, toolName, request) => {
    const result = await callTaskTool(taskAccessNow(access), actor, toolName, request);
    if (onChanged && isTaskChangeTool(toolName, request) && (result as { ok?: unknown } | undefined)?.ok === true) {
      try {
        onChanged();
      } catch {
        // An observer never changes the tool's answer.
      }
    }
    return result;
  });
}

/** Registers members' urgent alert tool (shared/urgentAlerts.ts) and takes
 *  up the alerts its server has not taken yet. `access` is read at each
 *  call: the link to the server may start after wiring. `cards`: where this
 *  device shows the User a card itself (the computer; never a machine). */
export function wireUrgentAlertToolHandler(
  appMcpService: AppMcpService,
  options: {
    access: () => UrgentAlertServerAccess | undefined;
    store: UrgentAlertOutboxStore;
    cards?: UrgentAlertCardHost;
    /** Where the server's alert cards arrive on this device (its chats). */
    serverCards: { observeServerCards(observer: (conversationId: string, messageId: string, alert: UrgentAlertView) => void): void };
    log: (event: string, payload: Record<string, unknown>) => void;
  }
): UrgentAlertOutbox {
  const { serverCards, ...outboxOptions } = options;
  const outbox = new UrgentAlertOutbox(outboxOptions);
  appMcpService.setUrgentAlertToolHandler((actor, request) => outbox.raise(actor, request));
  serverCards.observeServerCards((conversationId, messageId, alert) => {
    void outbox.serverCardArrived(conversationId, messageId, alert).catch((error: unknown) => options.log("urgent-alert.outbox.server-card-failed", { message: error instanceof Error ? error.message : String(error) }));
  });
  outbox.start();
  return outbox;
}

/** Where a device keeps the alerts its server has not taken yet. */
export function urgentAlertOutboxStore(hub: { clientState(key: string): Promise<string | undefined>; setClientState(key: string, value: string): Promise<void> }): UrgentAlertOutboxStore {
  return { read: () => hub.clientState(URGENT_ALERT_OUTBOX_KEY), write: (value) => hub.setClientState(URGENT_ALERT_OUTBOX_KEY, value) };
}

const URGENT_ALERT_OUTBOX_KEY = "urgent-alerts.unsent";

/** Registers the artifact tool handler: resolves the acting member through the
 *  chat service, then dispatches to the artifact service. */
export function wireArtifactToolHandler(
  appMcpService: AppMcpService,
  chatService: ChatService,
  dispatch: ArtifactToolDispatcher,
  /** The User's server, for reading the documents of another chat of the
   *  project (read each call: the link may start after the tools are wired). */
  access?: () => MemoryServerAccess | undefined
): void {
  appMcpService.setArtifactToolHandler(async (actor, toolName, request) => {
    let member: string;
    try {
      member = await chatService.artifactActorMember(actor);
    } catch (error) {
      return {
        ok: false,
        error: { code: "access_denied", message: error instanceof Error ? error.message : String(error) }
      };
    }
    const args = request && typeof request === "object" && !Array.isArray(request) ? request as Record<string, unknown> : {};
    if (toolName === APP_ARTIFACT_ADD_FILE_TOOL) return chatService.paperFiles.addForTool(actor, member, args);
    if (toolName === APP_ARTIFACT_READ_FILE_TOOL) return chatService.paperFiles.readForTool(actor, member, args);
    // Another chat of this chat's project: its documents are read from the
    // User's server, which holds them all (the User, 2026-12-13); every other
    // action stays with the member's own chat.
    const other = otherChatArtifactRead(toolName, request, actor.conversationId);
    if (other) {
      try {
        return asMemberReads({ ok: true, value: await readOtherChatArtifactsViaServer(memoryAccessNow(access), actor, other) });
      } catch (error) {
        const code = error instanceof OtherChatReadError ? error.code : "server_unavailable";
        return { ok: false, error: { code: code === "not_found" || code === "access_denied" || code === "invalid_request" ? code : "server_unavailable", message: error instanceof Error ? error.message : String(error) } };
      }
    }
    // Only a new draft collection records where it was started: an Accord's
    // launch, when the member leads that Accord (its card shows the progress).
    // The main session gets none outside its launch (accordCollectionOrigin).
    const creatingCollection = toolName === APP_ARTIFACT_CREATE_TOOL && isCollectingCreate(request);
    const origin = creatingCollection ? await chatService.accordCollectionOrigin(actor) : {};
    if (origin.refusal) {
      return { ok: false, error: origin.refusal };
    }
    const originMessageId = origin.originMessageId;
    return dispatch(member, actor.conversationId, toolName, request, originMessageId
      ? { originMessageId, ...(origin.subject ? { subject: origin.subject } : {}) }
      : undefined);
  });
}

/** A list, read or compare that names a chat other than the member's own. */
function otherChatArtifactRead(
  toolName: string,
  request: unknown,
  ownConversationId: string
): (Omit<ChatArtifactsRequest, "chatId"> & { conversationId: string }) | undefined {
  const op = toolName === APP_ARTIFACT_LIST_TOOL ? "list" : toolName === APP_ARTIFACT_READ_TOOL ? "read" : toolName === APP_ARTIFACT_DIFF_TOOL ? "diff" : undefined;
  const args = request && typeof request === "object" && !Array.isArray(request) ? request as Record<string, unknown> : {};
  const conversationId = typeof args.conversationId === "string" ? args.conversationId.trim() : "";
  if (!op || !conversationId || conversationId === ownConversationId) return undefined;
  return {
    conversationId, op,
    artifactId: artifactToolString(args.artifactId), name: artifactToolString(args.name),
    version: artifactToolOptionalNumber(args.version), includeHistory: args.includeHistory === true,
    fromVersion: artifactToolOptionalNumber(args.fromVersion), toVersion: artifactToolOptionalNumber(args.toVersion)
  };
}

/** A subject as sent; the document rules refuse one that is not a string. */
function artifactToolSubject(subject: unknown): { subject?: string } {
  return subject === undefined || subject === null ? {} : { subject: subject as string };
}

function isCollectingCreate(request: unknown): boolean {
  return Boolean(request) && typeof request === "object" && (request as Record<string, unknown>).initialState === "collecting_drafts";
}

/** What a member gets of a paper besides its text: the locked text itself with
 *  what it asked to change in it, each question with what the User answered,
 *  and its files by their names, with the pictures the text names and has not. */
function asMemberReads(answer: unknown): unknown {
  const read = answer as ArtifactResult<Partial<PublishedArtifactReadResult> & { result?: unknown } | undefined>;
  if (!read.ok || !read.value) return answer;
  // A paper of another chat stands inside the answer about that chat.
  if (read.value.result) return { ...read, value: { ...read.value, result: (asMemberReads({ ok: true, value: read.value.result }) as { value: unknown }).value } };
  if (!read.value.version) return answer;
  const { locks, decisions, files, ...value } = read.value;
  const { content } = read.value.version;
  const document = locks && documentWords(content);
  const stateOf = (made: DecisionAnswer | undefined) => ({
    state: made ? "decided" : "open", ...(made ? { answer: made.option ?? made.words, inHerOwnWords: made.option === undefined, decidedAt: made.at } : {})
  });
  const inText = decisions?.filter(({ id }) => !askedLockOf(locks, { decisionId: id }));
  const missing = missingPictures(content, files);
  return { ok: true, value: {
    ...value,
    ...(document ? { lockedText: locks!.map((lock) => ({
      id: lock.id, text: lockedTextOf(document, lock.passage),
      ...(lock.asked ? { changeAsked: { newText: lock.asked.to, askedBy: lock.asked.by, ...stateOf(lockedChangeAnswer(lock, decisions)) } } : {})
    })) } : {}),
    ...(inText?.length ? { decisions: inText.map(({ id, question, answer }) => ({ id, question, ...stateOf(answer) })) } : {}),
    ...(files ? { files: files.map(paperFileForTool) } : {}),
    ...(missing.length ? { missingPictures: { names: missing, note: `The text names these pictures and the paper does not have them, so the User sees an empty place: add each with ${APP_ARTIFACT_ADD_FILE_TOOL} under this name.` } } : {})
  } };
}

/** The tools a member changes a paper with. */
const WRITES: readonly string[] = [APP_ARTIFACT_CREATE_TOOL, APP_ARTIFACT_REVISE_TOOL, APP_ARTIFACT_SET_RATIONALE_TOOL];

/** What a member gets once it changed a paper: how the paper stands now, without the text, which it has already. */
function asMemberWrote(answer: unknown): unknown {
  const wrote = asMemberReads(answer) as ArtifactResult<{ version?: { content?: string }; lockedText?: unknown } | undefined>;
  if (!wrote.ok || !wrote.value?.version) return wrote;
  const { version: { content: _content, ...version }, lockedText: _locked, ...value } = wrote.value;
  return { ok: true, value: { ...value, version } };
}

export function createArtifactToolDispatcher(artifactService: ArtifactOperations): ArtifactToolDispatcher {
  const dispatch = artifactToolCalls(artifactService);
  return async (member, conversationId, toolName, asked, context) => {
    const whole = toolName === APP_ARTIFACT_REVISE_TOOL ? await wholeRevision(artifactService, member, conversationId, asked) : { ok: true as const, value: asked };
    if (!whole.ok) return whole;
    const request = whole.value;
    const written = toolName === APP_ARTIFACT_CREATE_TOOL || toolName === APP_ARTIFACT_REVISE_TOOL ? artifactToolString((request as { content?: unknown } | null)?.content) ?? "" : "";
    const loose = looseOptionsProblem(written);
    if (loose) return { ok: false, error: { code: "invalid_request", message: loose } };
    const given = await dispatch(member, conversationId, toolName, request, context);
    const answer = WRITES.includes(toolName) ? asMemberWrote(given) : asMemberReads(given);
    // Said when the paper is there, before its text: read long before, it was forgotten.
    const asks = toolName === APP_ARTIFACT_CREATE_TOOL && (answer as { ok?: boolean }).ok === true && decisionCards(written).length > 0;
    return asks ? { next: PAPER_NEXT_STEP, ...answer as object } : answer;
  };
}

function artifactToolCalls(artifactService: ArtifactOperations): ArtifactToolDispatcher {
  return async (member, conversationId, toolName, rawRequest, context) => {
    const args = rawRequest && typeof rawRequest === "object" && !Array.isArray(rawRequest)
      ? rawRequest as Record<string, unknown>
      : {};
    const ref = {
      artifactId: artifactToolString(args.artifactId),
      name: artifactToolString(args.name)
    };
    switch (toolName) {
      case APP_ARTIFACT_LIST_TOOL:
        return artifactService.list(member, conversationId);
      case APP_ARTIFACT_READ_TOOL:
        return artifactService.read(member, {
          conversationId,
          ...ref,
          version: artifactToolOptionalNumber(args.version),
          includeHistory: args.includeHistory === true
        });
      case APP_ARTIFACT_DIFF_TOOL:
        return artifactService.diff(member, {
          conversationId,
          ...ref,
          fromVersion: artifactToolNumber(args.fromVersion),
          toVersion: artifactToolNumber(args.toVersion)
        });
      case APP_ARTIFACT_CREATE_TOOL: {
        const validationError = validateArtifactCreateToolRequest(args);
        if (validationError) {
          return { ok: false, error: { code: "invalid_request", message: validationError } };
        }
        return artifactService.create(member, isCollectingCreate(args) ? {
          conversationId,
          name: typeof args.name === "string" ? args.name : "",
          initialState: "collecting_drafts",
          contributors: artifactToolStringArray(args.contributors),
          labels: artifactToolStringArray(args.labels),
          allowedDraftAuthors: artifactToolStringArray(args.allowedDraftAuthors) ?? [],
          requiredDraftAuthors: artifactToolStringArray(args.requiredDraftAuthors) ?? [],
          audiencePolicyByAuthor: artifactToolAudiencePolicy(args.audiencePolicyByAuthor),
          operationId: typeof args.operationId === "string" ? args.operationId : "",
          ...artifactToolSubject(context?.subject ?? args.subject),
          ...(context?.originMessageId ? { originMessageId: context.originMessageId } : {})
        } : {
          conversationId,
          name: typeof args.name === "string" ? args.name : "",
          initialState: "published",
          content: typeof args.content === "string" ? args.content : "",
          note: artifactToolString(args.note),
          contributors: artifactToolStringArray(args.contributors),
          requiredSigners: artifactToolStringArray(args.requiredSigners),
          labels: artifactToolStringArray(args.labels),
          ...artifactToolSubject(args.subject)
        });
      }
      case APP_ARTIFACT_DRAFT_LIST_TOOL:
        return artifactService.listDrafts(member, { conversationId, ...ref });
      case APP_ARTIFACT_DRAFT_READ_TOOL:
        return artifactService.readDraft(member, {
          conversationId,
          ...ref,
          draftId: typeof args.draftId === "string" ? args.draftId : ""
        });
      case APP_ARTIFACT_DRAFT_SAVE_TOOL:
        return artifactService.saveDraft(member, {
          conversationId,
          ...ref,
          draftId: artifactToolString(args.draftId),
          expectedEditRevision: artifactToolNumber(args.expectedEditRevision),
          content: typeof args.content === "string" ? args.content : "",
          readers: artifactToolStringArray(args.readers) ?? [],
          operationId: typeof args.operationId === "string" ? args.operationId : ""
        });
      case APP_ARTIFACT_DRAFT_SUBMIT_TOOL:
        return artifactService.submitDraft(member, {
          conversationId,
          ...ref,
          draftId: typeof args.draftId === "string" ? args.draftId : "",
          expectedEditRevision: artifactToolNumber(args.expectedEditRevision),
          operationId: typeof args.operationId === "string" ? args.operationId : ""
        });
      case APP_ARTIFACT_DRAFT_REPLACE_TOOL:
        return artifactService.replaceDraft(member, {
          conversationId,
          ...ref,
          supersedesDraftId: typeof args.supersedesDraftId === "string" ? args.supersedesDraftId : "",
          content: typeof args.content === "string" ? args.content : "",
          readers: artifactToolStringArray(args.readers) ?? [],
          operationId: typeof args.operationId === "string" ? args.operationId : ""
        });
      case APP_ARTIFACT_DRAFT_WITHDRAW_TOOL:
        return artifactService.withdrawDraft(member, {
          conversationId,
          ...ref,
          draftId: typeof args.draftId === "string" ? args.draftId : "",
          operationId: typeof args.operationId === "string" ? args.operationId : ""
        });
      case APP_ARTIFACT_DRAFT_SET_ROSTER_TOOL:
        return artifactService.updateDraftRoster(member, {
          conversationId,
          ...ref,
          allowedDraftAuthors: artifactToolStringArray(args.allowedDraftAuthors) ?? [],
          requiredDraftAuthors: artifactToolStringArray(args.requiredDraftAuthors) ?? [],
          audiencePolicyByAuthor: artifactToolAudiencePolicy(args.audiencePolicyByAuthor),
          expectedDraftRosterRevision: artifactToolNumber(args.expectedDraftRosterRevision),
          operationId: typeof args.operationId === "string" ? args.operationId : ""
        });
      case APP_ARTIFACT_PUBLISH_TOOL:
        return artifactService.publish(member, {
          conversationId,
          ...ref,
          content: typeof args.content === "string" ? args.content : "",
          note: artifactToolString(args.note),
          requiredSigners: artifactToolStringArray(args.requiredSigners) ?? [],
          sources: artifactToolSources(args.sources),
          operationId: typeof args.operationId === "string" ? args.operationId : ""
        });
      case APP_ARTIFACT_REVISE_TOOL:
        return artifactService.revise(member, {
          conversationId,
          ...ref,
          baseVersion: artifactToolNumber(args.baseVersion),
          baseVersionEventId: artifactToolString(args.baseVersionEventId),
          baseContentHash: artifactToolString(args.baseContentHash),
          content: typeof args.content === "string" ? args.content : "",
          note: artifactToolString(args.note)
        });
      case APP_ARTIFACT_REQUEST_CHANGE_TOOL:
        return artifactService.askLockedChange(member, {
          conversationId,
          ...ref,
          lockId: artifactToolString(args.lockedTextId) ?? "",
          to: artifactToolString(args.newText),
          why: artifactToolString(args.reason),
          withdraw: args.withdraw === true
        });
      case APP_ARTIFACT_RENAME_TOOL:
        return artifactService.rename(member, {
          conversationId,
          ...ref,
          newName: typeof args.newName === "string" ? args.newName : ""
        });
      case APP_ARTIFACT_SIGN_TOOL:
        return artifactService.sign(member, {
          conversationId,
          ...ref,
          version: artifactToolOptionalNumber(args.version),
          versionEventId: artifactToolString(args.versionEventId),
          contentHash: artifactToolString(args.contentHash)
        });
      case APP_ARTIFACT_SET_ACCESS_TOOL:
        return artifactService.updateAccess(member, {
          conversationId,
          ...ref,
          owner: artifactToolString(args.owner),
          contributors: artifactToolStringArray(args.contributors),
          requiredSigners: artifactToolStringArray(args.requiredSigners),
          labels: artifactToolStringArray(args.labels)
        });
      case APP_ARTIFACT_SET_ARCHIVED_TOOL:
        return artifactService.setArchived(member, {
          conversationId,
          ...ref,
          archived: args.archived as boolean
        });
      case APP_ARTIFACT_SET_RATIONALE_TOOL:
        return artifactService.setRationale(member, {
          conversationId,
          ...ref,
          rationale: args.rationale as string
        });
      default:
        throw new Error(`Unknown paper tool: ${toolName}.`);
    }
  };
}

function artifactToolNumber(value: unknown): number {
  if (typeof value === "number") {
    return value;
  }
  if (typeof value === "string" && /^\d+$/.test(value.trim())) {
    return Number(value.trim());
  }
  return Number.NaN;
}

function artifactToolOptionalNumber(value: unknown): number | undefined {
  return value === undefined || value === null ? undefined : artifactToolNumber(value);
}

function artifactToolString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value : undefined;
}

function artifactToolStringArray(value: unknown): string[] | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : [];
}

function artifactToolAudiencePolicy(value: unknown): ArtifactDraftAudiencePolicyByAuthor {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return {};
  }
  return Object.fromEntries(Object.entries(value).map(([author, rawPolicy]) => {
    const policy = rawPolicy && typeof rawPolicy === "object" && !Array.isArray(rawPolicy)
      ? rawPolicy as Record<string, unknown>
      : {};
    return [author, {
      allowedReaders: artifactToolStringArray(policy.allowedReaders) ?? [],
      requiredReaders: artifactToolStringArray(policy.requiredReaders) ?? []
    }];
  }));
}

function artifactToolSources(value: unknown): PublishArtifactSourceRequest[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.flatMap((entry) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      return [];
    }
    const source = entry as Record<string, unknown>;
    const draftId = artifactToolString(source.draftId);
    const disposition = source.disposition === "considered" || source.disposition === "excluded"
      ? source.disposition
      : undefined;
    if (!draftId || !disposition) {
      return [];
    }
    return [{
      draftId,
      disposition,
      exclusionRationale: artifactToolString(source.exclusionRationale)
    }];
  });
}
