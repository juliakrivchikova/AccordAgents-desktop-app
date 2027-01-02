import { chatAttachmentExtension, inferChatAttachmentMimeType, isRasterChatImageMimeType, normalizeChatFileFilename, normalizeChatImageFilename, sanitizeChatAttachmentExtension } from "../../shared/chatAttachments";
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
import { messagesOf } from "../view/message";
import type { Delivery, NewEntry, OfKind, Payloads, PendingFile } from "./entry";

type MessagePayload = Payloads["message.created"];
type MessageEntry = OfKind<NewEntry, "message.created">;
/** What she writes that can have files with it. */
export type FiledEntry = OfKind<NewEntry, "message.created" | "card.answer" | "turn.edit">;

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
      messages: messagesOf(events.filter((event) => !event.hidden), []),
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

/** The handle of each of these members, in their order; empty for one the phone does not know now, as after a restart without a connection. */
export const handlesOf = (members: ReadonlyArray<Pick<Member, "id" | "handle">> | undefined, ids: readonly string[]): string[] =>
  ids.map((id) => members?.find((member) => member.id === id)?.handle ?? "");

/** Why the computer would not take her message as it stands, said before it goes. `members`: of the chat, which a new one brings along. */
export const messageRefusal = (entries: readonly NewEntry[], members?: ReadonlyArray<Pick<Member, "id" | "handle">>): string | undefined => {
  const { payload, hubDelivery } = entries.find((entry) => entry.kind === "message.created")!;
  const targets = hubDelivery?.targets ?? [];
  if (payload.skillMentions?.length && targets.length !== 1) return "A selected skill runs on a single member. Mention exactly one member, or remove the skill.";
  return nativeGoalOf(payload.content, handlesOf(members, targets)).refusal;
};

/** Her message as the server keeps it. `handles`: of the members it goes to, one for each, which a goal's text leaves out. */
export const messageOf = (entry: MessageEntry, handles: readonly string[], files?: UploadedFiles): ChatMessage => {
  const { content, threadRootId, skillMentions, comments, sentAll, papersSent } = entry.payload;
  const { nativeCommand } = nativeGoalOf(content, handles);
  const metadata = {
    appMessageSource: "mobile-relay" as const,
    mobileEventId: entry.eventId,
    threadId: entry.eventId,
    ...(threadRootId ? { chatThreadRootId: threadRootId } : {}),
    deliveryTargets: entry.hubDelivery?.targets ?? [],
    ...(skillMentions?.length ? { skillMentions } : {}),
    ...(comments?.length ? { comments } : {}),
    ...(sentAll ? { sentAll } : {}),
    ...(papersSent?.length ? { papersSent } : {}),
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

/** Why her server takes no files with an answer or an edit, if so: an older one would lose them and keep the words. */
export const noFilesReason = async (server: Pick<Server, "health">): Promise<string | undefined> =>
  (await server.health()).writtenFilesSupported === true ? undefined
    : "Your server runs an older program that cannot take files here yet. Update your server on your computer and try again.";

/** Puts the files of what she wrote on the server, one by one, each as a body it then names. Undefined: it was taken back meanwhile, and the rest stays here. */
export const uploadFiles = async (server: Pick<Server, "health" | "upload">, entry: FiledEntry, isWanted: () => boolean): Promise<UploadedFiles | undefined> => {
  const files = entry.payload.attachments ?? [];
  const refusal = entry.kind !== "message.created" ? await noFilesReason(server) : files.every(isPicture) ? undefined : await onlyPicturesReason(server);
  if (refusal) throw new Error(refusal);
  const uploaded: UploadedFiles = { imageAttachments: [], fileAttachments: [] };
  for (const file of files) {
    if (!isWanted()) return undefined;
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
      uploaded.imageAttachments.push({ ...kept, mimeType: file.mimeType, filename: normalizeChatImageFilename(file.filename, file.mimeType, uploaded.imageAttachments.length), width: file.width ?? 0, height: file.height ?? 0, storageKey: `attachments/${id}.${extension}` });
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
