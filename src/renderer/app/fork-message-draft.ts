import { splitPickedElements, type PickedElement } from "../../shared/pickedElements";
import type { ChatMessage } from "../../shared/types";
import {
  chatMessageFileAttachments, chatMessageImageAttachments, chatMessageRepoFileMentions, chatMessageSkillMentions
} from "../components/chat/chat-message-metadata";
import { storedDraftImages, withPickedElementAttached, type PendingChatImage } from "../components/chat/use-chat-composer-images";
import { chatDraftKey, draftKey, isEmptyDraftList, isEmptyDraftText, setStoredDraft } from "./composer-draft-store";

const NO_ATTACHMENTS: PendingChatImage[] = [];

/**
 * Fork from here under a User's message: it waits, unsent, in the new chat's
 * composer as she wrote it: its text, the skills, project files and page
 * elements she picked, and its pictures and files, read from the chat forked from (each
 * loading until read; one that cannot be read stays with why, and holds the
 * send until she removes it). Returns where the caret goes: after the text.
 */
export function leaveForkedMessageInComposer(sourceConversationId: string, message: ChatMessage, conversationId: string): number | undefined {
  const composer = chatDraftKey(conversationId);
  const { text: words, elements } = splitPickedElements(message.content);
  const text = words.trim() ? words : "";
  if (text) setStoredDraft(draftKey("text", composer), text, "", isEmptyDraftText);
  const skills = chatMessageSkillMentions(message);
  if (skills.length > 0) setStoredDraft(draftKey("skills", composer), skills, [], isEmptyDraftList);
  const files = chatMessageRepoFileMentions(message);
  if (files.length > 0) setStoredDraft(draftKey("files", composer), files, [], isEmptyDraftList);
  void copyAttachments(sourceConversationId, message, elements, draftKey("images", composer));
  return text ? text.length : undefined;
}

async function copyAttachments(conversationId: string, message: ChatMessage, elements: PickedElement[], key: string): Promise<void> {
  const images = chatMessageImageAttachments(message);
  const attachments = [
    ...images.map((attachment) => ({ attachment, kind: "image" as const })),
    ...chatMessageFileAttachments(message).map((attachment) => ({ attachment, kind: "file" as const }))
  ];
  const placeholders = attachments.map(({ attachment, kind }): PendingChatImage => ({
    id: crypto.randomUUID(), kind, filename: attachment.filename, mimeType: attachment.mimeType, sizeBytes: attachment.sizeBytes, status: "loading",
    element: kind === "image" ? elements.find((element) => element.picture === attachment.filename) : undefined
  }));
  const update = (change: (current: PendingChatImage[]) => PendingChatImage[]): void =>
    setStoredDraft(key, change, NO_ATTACHMENTS, isEmptyDraftList, storedDraftImages);
  const withoutPicture = elements.filter((element) => !images.some((image) => image.filename === element.picture));
  if (placeholders.length + withoutPicture.length === 0) return;
  update((current) => withoutPicture.reduce((items, { picture: _none, ...element }) => withPickedElementAttached(items, element), [...current, ...placeholders]));
  await Promise.all(attachments.map(async ({ attachment, kind }, index) => {
    const placeholder = placeholders[index];
    const read = await window.consensus.readChatAttachment({ conversationId, attachmentId: attachment.id }).then(
      (result): PendingChatImage => ({ ...placeholder, dataBase64: result.dataBase64, status: "ready" }),
      (): PendingChatImage => ({ ...placeholder, status: "error", error: `Could not copy this ${kind} from the message you forked from.` })
    );
    // Removed meanwhile, or the chat deleted: not put back.
    update((current) => current.map((item) => item.id === placeholder.id ? read : item));
  }));
}
