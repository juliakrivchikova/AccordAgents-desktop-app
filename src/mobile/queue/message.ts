import { chatAttachmentExtension, inferChatAttachmentMimeType, isRasterChatImageMimeType, normalizeChatFileFilename, sanitizeChatAttachmentExtension } from "../../shared/chatAttachments";
import { CHAT_DELIVERY_POLICY_OPTIONS, chatParticipantForMentionHandle, resolveChatDeliveryTargets } from "../../shared/chatDeliveryPolicy";
import { compactCommandText } from "../../shared/compactCommand";
import { base64ToBytes } from "../../shared/hubDeviceClient";
import { MAIN_SESSION_ROLE_ID } from "../../shared/mainSession";
import { nativeGoalOf } from "../../shared/nativeGoalCommand";
import type { ChatFileAttachment, ChatImageAttachment, ChatImageMimeType, ChatMessage, Conversation } from "../../shared/types";
import { USAGE_DEFAULT_MEMBER_ROLE_ID } from "../../shared/usageSignals";
import type { Chat, Member } from "../protocol/chats";
import type { Server } from "../protocol/server";
import type { TimelineEvent } from "../protocol/timeline";
import type { Delivery, NewEntry, OfKind, Payloads, PendingFile } from "./entry";

type MessagePayload = Payloads["message.created"];
type MessageEntry = OfKind<NewEntry, "message.created">;

export interface UploadedFiles {
  imageAttachments: ChatImageAttachment[];
  fileAttachments: ChatFileAttachment[];
}

/** Whom a message goes to, by the computer's own rules over the chat as she sees it. */
export const deliveryOf = (
  chat: Pick<Chat, "id" | "members" | "mainSessionParticipantId">,
  events: readonly TimelineEvent[],
  payload: MessagePayload
): Delivery => {
  const participants = (chat.members ?? []).map((member) => ({ id: member.id, handle: member.handle, kind: member.kind, roleConfigId: roleOf(member, chat.mainSessionParticipantId) }));
  const compacted = payload.attachments?.length || payload.skillMentions?.length ? undefined : compactCommandText(payload.content)?.handle;
  if (compacted) {
    const member = chatParticipantForMentionHandle(participants, compacted, CHAT_DELIVERY_POLICY_OPTIONS);
    return member ? { targets: [member.id], unknownHandles: [], resolved: true, explicit: true } : { targets: [], unknownHandles: [compacted], resolved: true };
  }
  if (payload.targetParticipantIds?.length) return { targets: payload.targetParticipantIds, unknownHandles: [], resolved: true, explicit: true };
  const { targets, unknownHandles } = resolveChatDeliveryTargets({
    conversation: {
      ...NAMELESS,
      id: chat.id,
      // A hidden one is not the last word she sees.
      messages: events.filter((event) => !event.hidden).map(asMessage),
      metadata: { participants, ...(chat.mainSessionParticipantId ? { mainSessionParticipantId: chat.mainSessionParticipantId } : {}) }
    },
    participants,
    content: payload.content,
    context: payload.threadRootId ? { chatThreadRootId: payload.threadRootId } : {},
    options: CHAT_DELIVERY_POLICY_OPTIONS
  });
  return { targets: targets.map((target) => target.id), unknownHandles, resolved: true };
};

/** What a conversation has besides, which the rules do not read. */
const NAMELESS = { kind: "chat", title: "", createdAt: "", updatedAt: "", findings: [] } as const satisfies Partial<Conversation>;

const roleOf = (member: Member, mainSessionId: string | undefined): string =>
  member.id === mainSessionId ? MAIN_SESSION_ROLE_ID
    : member.roleConfigId ?? (member.isAssistant ? CHAT_DELIVERY_POLICY_OPTIONS.administratorRoleId : USAGE_DEFAULT_MEMBER_ROLE_ID);

const asMessage = (event: TimelineEvent): ChatMessage => ({
  id: event.messageId ?? event.id,
  role: event.role === "you" ? "user" : event.role,
  content: event.content,
  createdAt: event.createdAt,
  ...(event.participantId ? { participantId: event.participantId } : {}),
  metadata: {
    ...(event.threadId ? { threadId: event.threadId } : {}),
    ...(event.threadRootId ? { chatThreadRootId: event.threadRootId } : {})
  }
});

/** The handle of each of these members, in their order; empty for one the phone does not know now, as after a restart without a connection. */
export const handlesOf = (members: readonly Member[] | undefined, ids: readonly string[]): string[] =>
  ids.map((id) => members?.find((member) => member.id === id)?.handle ?? "");

/** Her message as the server keeps it. `handles`: of the members it goes to, one for each, which a goal's text leaves out. */
export const messageOf = (entry: MessageEntry, handles: readonly string[], files?: UploadedFiles): ChatMessage => {
  const { content, threadRootId, skillMentions } = entry.payload;
  const { nativeCommand } = nativeGoalOf(content, handles);
  const metadata = {
    appMessageSource: "mobile-relay" as const,
    mobileEventId: entry.eventId,
    threadId: entry.eventId,
    ...(threadRootId ? { chatThreadRootId: threadRootId } : {}),
    deliveryTargets: entry.hubDelivery?.targets ?? [],
    ...(skillMentions?.length ? { skillMentions } : {}),
    ...(files?.imageAttachments.length ? { imageAttachments: files.imageAttachments } : {}),
    ...(files?.fileAttachments.length ? { fileAttachments: files.fileAttachments } : {}),
    ...(nativeCommand ? { nativeCommand } : {})
  };
  return { id: entry.eventId, role: "user", content, createdAt: entry.createdAt, status: "done", metadata };
};

/** The server shows only some pictures as pictures; a photo of another kind goes as a file. */
export const isPicture = (file: PendingFile): file is PendingFile & { mimeType: ChatImageMimeType } => file.kind !== "file" && isRasterChatImageMimeType(file.mimeType);

/** Why her server takes nothing but pictures, if so: an older one would lose the file and keep the message. */
export const onlyPicturesReason = async (server: Pick<Server, "health">): Promise<string | undefined> =>
  (await server.health()).fileAttachmentsSupported === true ? undefined
    : "Your server runs an older program that cannot store attached files yet. Update your server on your computer and try again.";

/** Puts a message's files on the server, one by one, each as a body the message then names. */
export const uploadFiles = async (server: Pick<Server, "health" | "upload">, entry: MessageEntry): Promise<UploadedFiles> => {
  const files = entry.payload.attachments ?? [];
  const refusal = files.every(isPicture) ? undefined : await onlyPicturesReason(server);
  if (refusal) throw new Error(refusal);
  const uploaded: UploadedFiles = { imageAttachments: [], fileAttachments: [] };
  for (const file of files) {
    const bytes = base64ToBytes(file.dataBase64);
    const id = file.id ?? crypto.randomUUID();
    const kept = {
      id,
      sizeBytes: bytes.length,
      createdAt: entry.createdAt,
      ...(bytes.length > 0 ? { hubBlob: await server.upload(bytes) } : {})
    };
    if (isPicture(file)) {
      const extension = sanitizeChatAttachmentExtension(undefined, file.mimeType);
      uploaded.imageAttachments.push({ ...kept, mimeType: file.mimeType, filename: file.filename || `photo.${extension}`, width: file.width ?? 0, height: file.height ?? 0, storageKey: `attachments/${id}.${extension}` });
    } else {
      // A browser names no type for many files (`.md`, `.log`).
      const mimeType = inferChatAttachmentMimeType(file.filename, file.mimeType);
      const filename = normalizeChatFileFilename(file.filename, mimeType, uploaded.fileAttachments.length);
      const extension = chatAttachmentExtension(file.filename);
      uploaded.fileAttachments.push({ ...kept, mimeType, filename, storageKey: extension ? `attachments/${id}.${extension}` : `attachments/${id}` });
    }
  }
  return uploaded;
};
