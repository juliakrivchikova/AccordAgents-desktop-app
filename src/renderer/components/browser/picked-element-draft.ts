import type { BrowserPickedElement } from "../../../shared/browser";
import { chatDraftKey, draftKey, isEmptyDraftList, isEmptyDraftText, setStoredDraft } from "../../app/composer-draft-store";
import { requestComposerFocus } from "../../app/composer-focus-request";
import { storedDraftImages, withAttachedPicture, type PendingChatImage } from "../chat/use-chat-composer-images";

const NO_IMAGES: PendingChatImage[] = [];

function pictureOf({ image }: BrowserPickedElement): PendingChatImage | undefined {
  const dataBase64 = image?.split(",")[1];
  if (!dataBase64) return undefined;
  return { id: crypto.randomUUID(), kind: "image", filename: "element.jpg", mimeType: "image/jpeg", sizeBytes: Math.floor(dataBase64.length * 3 / 4), dataBase64, status: "ready" };
}

/** The draft with what the page wrote after it, in a code block: the chat
 *  reads no `@name`, command or file in it. So a block the User left open ends
 *  first, and the page's own backticks, written as HTML writes them, end none.
 *  So are its `@`: they call nobody once the User edits the block either. */
export function withPickedElement(draft: string, { url, selector, html }: Pick<BrowserPickedElement, "url" | "selector" | "html">): string {
  const page = `<!-- ${url} -->\n<!-- ${selector} -->\n${html}`.replace(/[`@]/g, (mark) => `&#${mark.charCodeAt(0)};`);
  const before = draft.trimEnd();
  const open = before.split("```").length % 2 === 0;
  return `${before}${open ? "\n```" : ""}${before ? "\n\n" : ""}Element from the browser:\n\`\`\`html\n${page}\n\`\`\`\n`;
}

/** An element picked in the browser goes into the chat's composer: where it
 *  is, its HTML and its picture. Nothing is sent. */
export function addPickedElementToChat(element: BrowserPickedElement): void {
  const composer = chatDraftKey(element.conversationId);
  let caret: number | undefined;
  setStoredDraft<string>(draftKey("text", composer), (text) => {
    const next = withPickedElement(text, element);
    caret = next.length;
    return next;
  }, "", isEmptyDraftText);
  const picture = pictureOf(element);
  if (picture) {
    setStoredDraft<PendingChatImage[]>(draftKey("images", composer), (images) => withAttachedPicture(images, picture), NO_IMAGES, isEmptyDraftList, storedDraftImages);
  }
  requestComposerFocus(element.conversationId, caret);
}
