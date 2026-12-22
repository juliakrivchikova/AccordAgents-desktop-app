import type { BrowserPickedElement } from "../../../shared/browser";
import { CHAT_FILE_MAX_ATTACHMENTS } from "../../../shared/chatAttachments";
import { chatDraftKey, draftKey, isEmptyDraftList, isEmptyDraftText, setStoredDraft } from "../../app/composer-draft-store";
import { requestComposerFocus } from "../../app/composer-focus-request";
import { storedDraftImages, type PendingChatImage } from "../chat/use-chat-composer-images";

const NO_IMAGES: PendingChatImage[] = [];

function pictureOf({ image, selector }: BrowserPickedElement): PendingChatImage | undefined {
  const dataBase64 = image?.split(",")[1];
  if (!dataBase64) return undefined;
  const name = selector.split(" ").pop()?.replace(/[^\w-]+/g, "-").replace(/^-+|-+$/g, "") || "element";
  return { id: crypto.randomUUID(), kind: "image", filename: `${name}.jpg`, mimeType: "image/jpeg", sizeBytes: Math.floor(dataBase64.length * 3 / 4), dataBase64, status: "ready" };
}

/** An element picked in the browser goes into the chat's composer: where it
 *  is, its HTML and its picture. Nothing is sent. */
export function addPickedElementToChat(element: BrowserPickedElement): void {
  const composer = chatDraftKey(element.conversationId);
  const note = `Element \`${element.selector}\` on ${element.url}\n\`\`\`html\n${element.html}\n\`\`\`\n`;
  let caret: number | undefined;
  setStoredDraft<string>(draftKey("text", composer), (text) => {
    const next = `${text.trim() ? `${text.trimEnd()}\n\n` : ""}${note}`;
    caret = next.length;
    return next;
  }, "", isEmptyDraftText);
  const picture = pictureOf(element);
  if (picture) {
    setStoredDraft<PendingChatImage[]>(draftKey("images", composer),
      (images) => images.length < CHAT_FILE_MAX_ATTACHMENTS ? [...images, picture] : images,
      NO_IMAGES, isEmptyDraftList, storedDraftImages);
  }
  requestComposerFocus(element.conversationId, caret);
}
