import type { BrowserPickedElement } from "../../../shared/browser";
import { chatDraftKey, draftKey, isEmptyDraftList, setStoredDraft } from "../../app/composer-draft-store";
import { requestComposerFocus } from "../../app/composer-focus-request";
import { storedDraftImages, withPickedElementAttached, type PendingChatImage } from "../chat/use-chat-composer-images";

const NO_IMAGES: PendingChatImage[] = [];

/** An element picked in the browser goes into the chat's composer as one
 *  attachment: where it is, its HTML and its picture. Nothing is sent. */
export function addPickedElementToChat({ conversationId, url, selector, html, image }: BrowserPickedElement): void {
  setStoredDraft<PendingChatImage[]>(
    draftKey("images", chatDraftKey(conversationId)),
    (images) => withPickedElementAttached(images, { url, selector, html }, image?.split(",")[1]),
    NO_IMAGES, isEmptyDraftList, storedDraftImages
  );
  requestComposerFocus(conversationId);
}
