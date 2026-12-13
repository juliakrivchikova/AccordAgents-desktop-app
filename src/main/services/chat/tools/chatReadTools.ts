import { open as openFile } from "node:fs/promises";
import { isKnownBinaryChatAttachment } from "../../../../shared/chatAttachments";
import { isMainSessionChat, isMainSessionParticipant } from "../../../../shared/mainSession";
import type { AgentHealth, ChatAttachment, ChatParticipantActivitySnapshot, ChatProviderKind } from "../../../../shared/types";
import { reasoningEffortOptionsForProvider } from "../../../../shared/reasoningEffort";
import { normalizeChatAgentMode, normalizeChatAgentPermissions } from "../../../../shared/agentPermissions";
import { normalizeChatAppToolCapabilities } from "../../../../shared/appTools";
import { buildChatParticipantActivitySnapshot } from "../../../../shared/chatParticipantActivity";
import { preservedRemoteExecution } from "../../../../shared/chatParticipantHome";
import {
  APP_CHAT_GET_CONTEXT_TOOL, APP_CHAT_GET_PARTICIPANT_ACTIVITY_TOOL, APP_CHAT_GET_PARTICIPANTS_TOOL,
  APP_CHAT_LIST_ATTACHMENTS_TOOL, APP_CHAT_READ_ATTACHMENT_TOOL, APP_CHAT_READ_MESSAGES_TOOL
} from "../../appMcp";
import { readinessForProvider } from "../../../../shared/cliReadiness";
import { normalizeChatAttachmentListRequest, normalizeChatAttachmentReadRequest } from "../attachments/exportTargets";
import {
  chatAttachmentForTool, decodeUtf8Prefix, isChatImageAttachment, isReadableTextAttachment,
  MAX_INLINE_TEXT_TOOL_BYTES, visibleAttachmentRecords
} from "../attachments/fileRecords";
import { CHAT_ADMINISTRATOR_ROLE_ID, CHAT_CONTEXT_READ_DEFAULT_LIMIT } from "../constants";
import { chatParticipants, isUserOnlyMessage, messageAuthor, normalizeBehaviorRuleIds, roleLabelForParticipant } from "../members/identity";
import { rosterParticipantSummary, rosterParticipantWithoutRoles } from "../members/rosterRequests";
import { chatMessageForTool, historyFilePaths } from "../store/historyText";
import { CHAT_CONTEXT_READ_MAX_LIMIT } from "./constants";
import { normalizeChatMessageReadRequest } from "./toolInputs";
import { chatMessagesAround, chatMessagesPage, readFilters } from "./chatMessageWindow";
import { readOtherChatAttachmentsViaServer, readOtherChatViaServer } from "../../memoryTools";
import { CHAT_ATTACHMENTS_LIST_MAX } from "../../../../shared/memory";
import { appMcpToolNamesFor, appToolCapabilitiesForRolePolicy, memberToolCapabilities } from "../turns/promptSections";
import { accordFromAnySessionOn, compactWithoutAskingOn } from "../../../../shared/newChatDefaults";
import { memberCompactionRightNow } from "../compaction/compactionRight";
import type { ChatAppMcpActor } from "../types";
import type { ChatModules } from "../modules";
import type { ChatDependencies } from "../dependencies";

/** Members' app tools that read the chat. */
export class ChatReadTools {
  constructor(
    private readonly chat: Pick<ChatModules, "attachments" | "backgroundTasks" | "memberSessions" | "store">,
    private readonly deps: Pick<ChatDependencies, "cliRunner" | "debugLogs" | "settings">
  ) {}

  async describeChatContextForTool(actor: ChatAppMcpActor): Promise<Record<string, unknown>> {
    await this.chat.store.waitForQueuedSave(actor.conversationId);
    const conversation = await this.chat.store.requireChat(actor.conversationId);
    const participants = chatParticipants(conversation);
    const requester = participants.find((participant) => participant.id === actor.participantId);
    if (!requester) {
      throw new Error("The requesting member is no longer in this chat.");
    }
    const triggerSequence = actor.triggerMessageId
      ? conversation.messages.findIndex((message) => message.id === actor.triggerMessageId)
      : -1;
    const triggerMessage = triggerSequence >= 0 ? conversation.messages[triggerSequence] : undefined;
    const historyFiles = historyFilePaths(conversation.id, actor);

    return {
      conversation: {
        id: conversation.id,
        title: conversation.title,
        kind: conversation.kind,
        createdAt: conversation.createdAt,
        updatedAt: conversation.updatedAt,
        repoPath: conversation.repoPath
      },
      requester: {
        // A chat with a main session has no roles (the User, 2026-12-06).
        ...(isMainSessionChat(conversation.metadata)
          ? rosterParticipantWithoutRoles(conversation, rosterParticipantSummary(conversation, requester))
          : rosterParticipantSummary(conversation, requester)),
        appToolCapabilities: normalizeChatAppToolCapabilities(actor.capabilities)
      },
      activeTurn: {
        triggerMessageId: actor.triggerMessageId,
        triggerThreadId: actor.triggerThreadId,
        triggerParentMessageId: actor.triggerParentMessageId,
        triggerChatThreadRootId: actor.triggerChatThreadRootId,
        snapshotMaxSequence: actor.snapshotMaxSequence,
        continuation: Boolean(actor.continuation),
        // As stored, as before: app_chat_read_messages is what reads lightly.
        triggerMessage: triggerMessage ? chatMessageForTool(triggerMessage, triggerSequence, "full") : undefined
      },
      contextSources: {
        preferredMessageTool: APP_CHAT_READ_MESSAGES_TOOL,
        preferredAttachmentListTool: APP_CHAT_LIST_ATTACHMENTS_TOOL,
        preferredAttachmentReadTool: APP_CHAT_READ_ATTACHMENT_TOOL,
        preferredParticipantTool: APP_CHAT_GET_PARTICIPANTS_TOOL,
        preferredParticipantActivityTool: APP_CHAT_GET_PARTICIPANT_ACTIVITY_TOOL,
        currentContextTool: APP_CHAT_GET_CONTEXT_TOOL,
        fallbackHistoryFiles: {
          markdownPath: historyFiles.markdownPath,
          jsonPath: historyFiles.jsonPath,
          purpose: "Temporary fallback and debugging artifact. Prefer MCP tools for dynamic context."
        }
      },
      messageReadDefaults: {
        defaultLimit: CHAT_CONTEXT_READ_DEFAULT_LIMIT,
        maxLimit: CHAT_CONTEXT_READ_MAX_LIMIT
      },
      availableAppMcpTools: appMcpToolNamesFor(actor.capabilities)
    };
  }

  async describeChatParticipantsForTool(actor: ChatAppMcpActor): Promise<Record<string, unknown>> {
    await this.chat.store.waitForQueuedSave(actor.conversationId);
    const conversation = await this.chat.store.requireChat(actor.conversationId);
    const participants = chatParticipants(conversation);
    const requester = participants.find((participant) => participant.id === actor.participantId);
    if (!requester) {
      throw new Error("The requesting member is no longer in this chat.");
    }

    const settings = await this.deps.settings.getPublicSettings();
    const compactSwitchOn = compactWithoutAskingOn(settings.newChatDefaults);
    const agents = await this.deps.cliRunner.detectAgents().catch((): AgentHealth[] => []);
    const providers = (["codex-cli", "claude-code", "gemini-cli", "grok-cli"] as ChatProviderKind[]).map((kind) => {
      const provider = settings.providers.find((item) => item.kind === kind);
      const health = agents.find((item) => item.kind === kind);
      const readiness = readinessForProvider(kind, agents, settings.providers);
      return {
        kind,
        label: provider?.label ?? health?.label ?? (kind === "codex-cli" ? "Codex CLI" : kind === "gemini-cli" ? "Gemini CLI (Antigravity)" : kind === "grok-cli" ? "Grok Build" : "Claude Code"),
        enabled: Boolean(provider?.enabled),
        installed: Boolean(health?.installed),
        configuredModel: provider?.model?.trim() || undefined,
        reasoningEfforts: reasoningEffortOptionsForProvider(kind),
        version: health?.version,
        readiness,
        diagnosticCode: health?.diagnosticCode
      };
    });
    const providerByKind = new Map(providers.map((provider) => [provider.kind, provider]));
    const roleById = new Map(settings.chatRoleConfigs.map((role) => [role.id, role]));
    // A chat with a main session has no roles and no saved members (the
    // User, 2026-12-06): its members are told neither.
    const mainSessionChat = isMainSessionChat(conversation.metadata);

    return {
      conversationId: conversation.id,
      requesterParticipantId: requester.id,
      participants: participants.map((participant) => {
        const role = roleById.get(participant.roleConfigId);
        const provider = providerByKind.get(participant.kind);
        const isMainSession = isMainSessionParticipant(conversation.metadata, participant.id);
        return {
          id: participant.id,
          ...(mainSessionChat ? {} : { participantConfigId: participant.participantConfigId }),
          handle: participant.handle,
          isRequester: participant.id === requester.id,
          ...(mainSessionChat ? { isMainSession } : {
            roleConfigId: participant.roleConfigId,
            roleLabel: roleLabelForParticipant(conversation, participant),
            roleVersion: role?.version ?? participant.roleConfigVersion,
            behaviorRuleIds: normalizeBehaviorRuleIds(participant.behaviorRuleIds)
          }),
          appToolCapabilities: memberToolCapabilities(appToolCapabilitiesForRolePolicy(
            role?.appToolCapabilities,
            role?.participantDefaults,
            // Its tools as its turns get them: compaction by the User's switch now.
            { ...normalizeChatAgentPermissions(participant.permissions), requestCompaction: memberCompactionRightNow(conversation, participant, compactSwitchOn) },
            isMainSession,
            accordFromAnySessionOn(settings.newChatDefaults) && participant.roleConfigId !== CHAT_ADMINISTRATOR_ROLE_ID
          ), { kind: participant.kind, mainSessionChat, isMainSession }),
          kind: participant.kind,
          model: participant.model,
          reasoningEffort: participant.reasoningEffort,
          agentMode: normalizeChatAgentMode(participant.agentMode),
          permissions: normalizeChatAgentPermissions(participant.permissions),
          remoteExecution: preservedRemoteExecution(participant.remoteExecution),
          skipToolchainPreflight: participant.skipToolchainPreflight === true,
          provider
        };
      }),
      providers
    };
  }

  async describeChatParticipantActivityForTool(actor: ChatAppMcpActor, rawRequest?: unknown): Promise<ChatParticipantActivitySnapshot> {
    await this.chat.store.waitForQueuedSave(actor.conversationId);
    const conversation = await this.chat.store.requireChat(actor.conversationId);
    const requester = chatParticipants(conversation)
      .find((participant) => participant.id === actor.participantId);
    if (!requester) {
      throw new Error("The requesting member is no longer in this chat.");
    }
    const snapshot = buildChatParticipantActivitySnapshot(conversation, undefined, new Map(Object.entries(this.chat.backgroundTasks.backgroundTasksForConversation(conversation.id))));
    // Only the members asked about (the main session looks at one before it
    // gives it more work): the chat's counts stay the whole chat's.
    const named = activityHandles(rawRequest);
    return named ? { ...snapshot, participants: snapshot.participants.filter((entry) => named.has(entry.handle.toLowerCase())) } : snapshot;
  }

  async readChatMessagesForTool(actor: ChatAppMcpActor, rawRequest: unknown): Promise<Record<string, unknown>> {
    await this.chat.store.waitForQueuedSave(actor.conversationId);
    const conversation = await this.chat.store.requireChat(actor.conversationId);
    const requester = chatParticipants(conversation).find((participant) => participant.id === actor.participantId);
    if (!requester) {
      throw new Error("The requesting member is no longer in this chat.");
    }

    const request = normalizeChatMessageReadRequest(rawRequest);
    // Another chat of this chat's project: the User's server holds them all,
    // so a member on a machine reads them as one here does (the User,
    // 2026-12-13: no ban on reading the project's chats).
    if (request.conversationId && request.conversationId !== conversation.id) {
      return this.readOtherChatForTool(actor, request);
    }
    const sequencedMessages = conversation.messages.map((message, sequence) => ({ message, sequence }));
    // What this member may read: nothing newer than its turn's snapshot, and
    // not a turn-finished note (the User's pointer back to a reply members
    // can read in full) or a closed Accord's line (her own view of the chat).
    const readable = sequencedMessages.filter(({ message, sequence }) =>
      !(typeof actor.snapshotMaxSequence === "number" && sequence > actor.snapshotMaxSequence) && !isUserOnlyMessage(message));
    const window = request.messageId
      // The exact canonical message by id, with the messages around it when
      // asked: the neighbours of a search hit. Other filters are ignored.
      ? chatMessagesAround(readable, request.messageId, request.messagesBefore ?? 0, request.messagesAfter ?? 0)
      : chatMessagesPage(readable, request);
    const { selected: selectedMessages, matching: filteredMessages } = window;
    const oldestSequence = selectedMessages[0]?.sequence;
    const newestSequence = selectedMessages[selectedMessages.length - 1]?.sequence;
    const readableTotalMessages = typeof actor.snapshotMaxSequence === "number"
      ? Math.min(conversation.messages.length, actor.snapshotMaxSequence + 1)
      : conversation.messages.length;

    return {
      conversationId: conversation.id,
      chatTitle: conversation.title,
      requesterParticipantId: requester.id,
      filters: readFilters(request),
      messages: selectedMessages.map(({ message, sequence }) => chatMessageForTool(message, sequence, request.detail)),
      page: {
        oldestSequence,
        newestSequence,
        hasMoreBefore: typeof oldestSequence === "number"
          ? filteredMessages.some((item) => item.sequence < oldestSequence)
          : false,
        hasMoreAfter: typeof newestSequence === "number"
          ? filteredMessages.some((item) => item.sequence > newestSequence)
          : false,
        totalMessages: readableTotalMessages,
        totalMatchingMessages: filteredMessages.length
      }
    };
  }

  /** A chat of this chat's project other than this one, from the User's
   *  server: the same filters, the same answer, with the chat's title. */
  private async readOtherChatForTool(actor: ChatAppMcpActor, request: ReturnType<typeof normalizeChatMessageReadRequest>): Promise<Record<string, unknown>> {
    const result = await readOtherChatViaServer(this.chat.memberSessions.memoryAccess?.(), actor, request);
    return result;
  }

  async listChatAttachmentsForTool(actor: ChatAppMcpActor, rawRequest: unknown): Promise<Record<string, unknown>> {
    await this.chat.store.waitForQueuedSave(actor.conversationId);
    const conversation = await this.chat.store.requireChat(actor.conversationId);
    const requester = chatParticipants(conversation).find((participant) => participant.id === actor.participantId);
    if (!requester) {
      throw new Error("The requesting member is no longer in this chat.");
    }
    const request = normalizeChatAttachmentListRequest(rawRequest);
    // Another chat of this chat's project: from the User's server, which holds them all.
    if (request.conversationId && request.conversationId !== conversation.id) {
      const other = await readOtherChatAttachmentsViaServer(this.chat.memberSessions.memoryAccess?.(), actor, {
        conversationId: request.conversationId, messageId: request.messageId, threadId: request.threadId, limit: Math.min(request.limit, CHAT_ATTACHMENTS_LIST_MAX)
      });
      return {
        conversationId: other.conversationId,
        chatTitle: other.chatTitle,
        requesterParticipantId: requester.id,
        filters: { conversationId: other.conversationId, messageId: request.messageId, threadId: request.threadId, limit: request.limit },
        attachments: other.attachments.map((entry) => ({
          messageId: entry.messageId,
          sequence: entry.sequence,
          author: entry.author,
          threadId: entry.threadId,
          attachment: chatAttachmentForTool(entry.attachment as unknown as ChatAttachment),
          readTool: APP_CHAT_READ_ATTACHMENT_TOOL,
          readArguments: { attachmentId: String(entry.attachment.id), conversationId: other.conversationId }
        })),
        ...(other.more ? { hasMore: true, note: "More attachments than listed: narrow it with messageId or threadId." } : {})
      };
    }
    const records = visibleAttachmentRecords(conversation, actor)
      .filter((record) => !request.messageId || record.message.id === request.messageId)
      .filter((record) => !request.threadId || record.message.metadata?.threadId === request.threadId)
      .slice(-request.limit);

    return {
      conversationId: conversation.id,
      requesterParticipantId: requester.id,
      filters: {
        messageId: request.messageId,
        threadId: request.threadId,
        limit: request.limit
      },
      attachments: records.map((record) => ({
        messageId: record.message.id,
        sequence: record.sequence,
        author: messageAuthor(record.message),
        threadId: record.message.metadata?.threadId,
        attachment: chatAttachmentForTool(record.attachment),
        readTool: APP_CHAT_READ_ATTACHMENT_TOOL,
        readArguments: { attachmentId: record.attachment.id }
      }))
    };
  }

  async readChatAttachmentForTool(actor: ChatAppMcpActor, rawRequest: unknown): Promise<Record<string, unknown>> {
    await this.chat.store.waitForQueuedSave(actor.conversationId);
    const conversation = await this.chat.store.requireChat(actor.conversationId);
    const requester = chatParticipants(conversation).find((participant) => participant.id === actor.participantId);
    if (!requester) {
      throw new Error("The requesting member is no longer in this chat.");
    }
    const request = normalizeChatAttachmentReadRequest(rawRequest);
    // Another chat of this chat's project: its record from the User's server,
    // its bytes read the way this chat's are (the server's copy, or this
    // device's own).
    if (request.conversationId && request.conversationId !== conversation.id) {
      const other = await readOtherChatAttachmentsViaServer(this.chat.memberSessions.memoryAccess?.(), actor, {
        conversationId: request.conversationId, attachmentId: request.attachmentId
      });
      const entry = other.attachments[0];
      if (!entry) {
        throw new Error(
          "AttachmentReadDenied. Problem: there is no such attachment in that chat. Cause: the attachment id is absent from the chat named. Fix: call app_chat_list_attachments with conversationId for the ids of that chat."
        );
      }
      return this.attachmentToolResult(other.conversationId, requester.id, {
        messageId: entry.messageId, sequence: entry.sequence, author: entry.author, threadId: entry.threadId
      }, entry.attachment as unknown as ChatAttachment, { chatTitle: other.chatTitle, otherChat: true });
    }
    const record = visibleAttachmentRecords(conversation, actor).find((item) => item.attachment.id === request.attachmentId);
    if (!record) {
      void this.deps.debugLogs.write("chat.attachments.mcp-read-denied", {
        conversationId: actor.conversationId,
        participantId: actor.participantId,
        attachmentId: request.attachmentId,
        snapshotMaxSequence: actor.snapshotMaxSequence
      });
      throw new Error(
        "AttachmentReadDenied. Problem: this attachment is not visible to the current member turn. Cause: the attachment id is absent, belongs to another conversation, or is newer than this turn snapshot. Fix: call app_chat_list_attachments for visible attachment IDs (with conversationId for another chat of this project), or ask User to resend the file."
      );
    }
    return this.attachmentToolResult(conversation.id, requester.id, {
      messageId: record.message.id, sequence: record.sequence, author: messageAuthor(record.message), threadId: record.message.metadata?.threadId
    }, record.attachment);
  }

  /** What reading one attachment gives: a picture as base64, a text file as
   *  its start, a binary as the path it is on this device. */
  private async attachmentToolResult(
    conversationId: string,
    requesterId: string,
    where: { messageId: string; sequence: number; author: string; threadId?: unknown },
    attachment: ChatAttachment,
    other?: { chatTitle: string; otherChat: true }
  ): Promise<Record<string, unknown>> {
    const head = {
      conversationId,
      ...(other ? { chatTitle: other.chatTitle } : {}),
      requesterParticipantId: requesterId,
      messageId: where.messageId,
      sequence: where.sequence,
      author: where.author,
      threadId: where.threadId,
      attachment: chatAttachmentForTool(attachment)
    };
    if (isChatImageAttachment(attachment)) {
      return { ...head, dataBase64: await this.chat.attachments.readAttachmentBase64(conversationId, attachment) };
    }
    const canonicalPath = await this.chat.attachments.ensureAttachmentOnDisk(conversationId, attachment);
    const localPath = await this.chat.attachments.ensureWorkingCopyOnDisk(conversationId, attachment);
    // app_chat_export_attachment copies out of the member's own chat only.
    const binaryNote = `This file is stored on disk at ${localPath}. Inspect it directly with your file or shell tools${other ? "." : ", or copy it into the repository with app_chat_export_attachment."}`;
    if (isKnownBinaryChatAttachment(attachment.filename, attachment.mimeType)) {
      return { ...head, localPath, binary: true, note: binaryNote };
    }
    const prefix = await readFilePrefix(canonicalPath, MAX_INLINE_TEXT_TOOL_BYTES + 4);
    if (isReadableTextAttachment(attachment.filename, attachment.mimeType, prefix, prefix.length > MAX_INLINE_TEXT_TOOL_BYTES)) {
      const { text, truncated } = decodeUtf8Prefix(prefix, MAX_INLINE_TEXT_TOOL_BYTES);
      return {
        ...head,
        localPath,
        textContent: text,
        ...(truncated ? { truncated: true, note: `Showing the start of this text file. Inspect localPath directly${other ? "" : " or export it with app_chat_export_attachment"} for the rest.` } : {})
      };
    }
    return { ...head, localPath, binary: true, note: binaryNote };
  }
}

async function readFilePrefix(filePath: string, maxBytes: number): Promise<Buffer> {
  const handle = await openFile(filePath, "r");
  try {
    const buffer = Buffer.allocUnsafe(maxBytes);
    const { bytesRead } = await handle.read(buffer, 0, maxBytes, 0);
    return buffer.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

/** The handles an activity request names (`participants`), lowercased
 *  without @; undefined for every member. */
function activityHandles(value: unknown): Set<string> | undefined {
  const list = value && typeof value === "object" && !Array.isArray(value) ? (value as { participants?: unknown }).participants : undefined;
  if (!Array.isArray(list)) return undefined;
  const handles = list.filter((item): item is string => typeof item === "string").map((item) => item.trim().replace(/^@/, "").toLowerCase()).filter(Boolean);
  return handles.length > 0 ? new Set(handles) : undefined;
}
