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

/** What ends the draft's code block or calls a member: written as each
 *  language writes any character, so an address and a selector still lead there. */
const MARK = /[`@]/g;
const inHtml = (html: string): string => html.replace(MARK, (mark) => `&#${mark.charCodeAt(0)};`);
const inUrl = (url: string): string => url.replace(MARK, (mark) => `%${mark.charCodeAt(0).toString(16)}`);
/** One the selector has escaped already is written anew, its backslash too. */
const inSelector = (selector: string): string => selector.replace(/\\?([`@])|\\[^]/g, (part, mark?: string) => mark ? `\\${mark.charCodeAt(0).toString(16)} ` : part);

/** The draft with what the page wrote after it, in a code block: the chat
 *  reads no `@name`, command or file in it. So a block the User left open ends
 *  first, and the page's own backticks end none. Its `@` call nobody once the
 *  User edits the block either. */
export function withPickedElement(draft: string, { url, selector, html }: Pick<BrowserPickedElement, "url" | "selector" | "html">): string {
  const page = `<!-- ${inUrl(url)} -->\n<!-- ${inSelector(selector)} -->\n${inHtml(html)}`;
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
