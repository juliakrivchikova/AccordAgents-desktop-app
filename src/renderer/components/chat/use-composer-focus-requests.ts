import { useEffect, type RefObject } from "react";

import { onComposerFocusRequest, provideComposerCaret, takeComposerFocusRequest } from "../../app/composer-focus-request";

/**
 * The chat's main composer takes its chat's focus requests (composer-focus-request.ts)
 * and tells where its caret is. A field the User has not been in since this
 * chat was shown in it has no caret: what is added then goes at the end.
 */
export function useComposerFocusRequests(textareaRef: RefObject<HTMLTextAreaElement>, conversationId: string | undefined, takesRequests: boolean | undefined): void {
  useEffect(() => {
    const field = textareaRef.current;
    if (!takesRequests || !conversationId || !field) return undefined;
    let hadCaret = document.activeElement === field;
    const markCaret = (): void => { hadCaret = true; };
    field.addEventListener("focus", markCaret);
    const stopCaret = provideComposerCaret(conversationId, () => (hadCaret ? field.selectionEnd : undefined));
    const take = (): void => {
      const request = takeComposerFocusRequest(conversationId);
      if (!request) return;
      field.focus();
      if (request.caret === undefined) return;
      const caret = Math.min(request.caret, field.value.length);
      field.setSelectionRange(caret, caret);
    };
    take();
    // Asked while this chat is already on screen (its fork's notice: Open; Add to chat).
    const stopRequests = onComposerFocusRequest(take);
    return () => {
      field.removeEventListener("focus", markCaret);
      stopCaret();
      stopRequests();
    };
  }, [conversationId, takesRequests, textareaRef]);
}
