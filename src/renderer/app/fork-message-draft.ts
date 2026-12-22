import { pairElementPictures, splitPickedElements, type PickedElement } from "../../shared/pickedElements";
import type { ChatFileAttachment, ChatImageAttachment, ChatMessage } from "../../shared/types";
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

/** An attachment of the draft, and the message's one it is read from. */
interface CopiedAttachment {
  placeholder: PendingChatImage;
  attachmentId?: string;
}

function toRead({ id, filename, mimeType, sizeBytes }: ChatImageAttachment | ChatFileAttachment, kind: "image" | "file", element?: PendingChatImage["element"]): CopiedAttachment {
  return { attachmentId: id, placeholder: { id: crypto.randomUUID(), kind, filename, mimeType, sizeBytes, status: "loading", element } };
}

async function copyAttachments(conversationId: string, message: ChatMessage, elements: PickedElement[], key: string): Promise<void> {
  const images = chatMessageImageAttachments(message);
  const { pairs, others } = pairElementPictures(elements, images);
  // Pictures keep their order ("the second image"); an element without one follows the element before it.
  let place = -1;
  const pictures = [
    ...pairs.map(({ element: { picture: _name, ...element }, picture }) => {
      if (!picture) return { place, copied: { placeholder: withPickedElementAttached([], element)[0] } };
      place = images.indexOf(picture);
      return { place, copied: toRead(picture, "image", element) };
    }),
    ...others.map((attachment) => ({ place: images.indexOf(attachment), copied: toRead(attachment, "image") }))
  ].sort((one, other) => one.place - other.place);
  const copied: CopiedAttachment[] = [
    ...pictures.map((picture) => picture.copied),
    ...chatMessageFileAttachments(message).map((attachment) => toRead(attachment, "file"))
  ];
  if (copied.length === 0) return;
  const update = (change: (current: PendingChatImage[]) => PendingChatImage[]): void =>
    setStoredDraft(key, change, NO_ATTACHMENTS, isEmptyDraftList, storedDraftImages);
  update((current) => [...current, ...copied.map(({ placeholder }) => placeholder)]);
  await Promise.all(copied.map(async ({ placeholder, attachmentId }) => {
    if (!attachmentId) return;
    const read = await window.consensus.readChatAttachment({ conversationId, attachmentId }).then(
      (result): PendingChatImage => ({ ...placeholder, dataBase64: result.dataBase64, status: "ready" }),
      (): PendingChatImage => ({ ...placeholder, status: "error", error: `Could not copy this ${placeholder.kind} from the message you forked from.` })
    );
    // Removed meanwhile, or the chat deleted: not put back.
    update((current) => current.map((item) => item.id === placeholder.id ? read : item));
  }));
}
