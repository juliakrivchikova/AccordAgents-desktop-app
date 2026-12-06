import { useLayoutEffect, useEffect, useRef, type MutableRefObject, type RefObject } from "react";

export function resizeNewChatPrompt(textarea: HTMLTextAreaElement | null): void {
  if (!textarea) return;
  const style = window.getComputedStyle(textarea);
  const minHeight = Number.parseFloat(style.minHeight) || 94;
  const maxHeight = Number.parseFloat(style.maxHeight) || 220;
  textarea.style.height = "auto";
  const nextHeight = Math.min(Math.max(textarea.scrollHeight, minHeight), maxHeight);
  textarea.style.height = `${nextHeight}px`;
  textarea.style.overflowY = textarea.scrollHeight > maxHeight ? "auto" : "hidden";
}

/** The New chat prompt's own layout and caret effects: its height follows its
 *  text and size, a mention's caret and a prefilled prompt's caret are placed. */
export function useNewChatPromptEffects(options: {
  promptRef: RefObject<HTMLTextAreaElement>;
  prompt: string;
  prefillPrompt?: string;
  prefillRequestKey?: number;
  pendingCaretRef: MutableRefObject<{ value: string; position: number } | undefined>;
}): void {
  const { promptRef, pendingCaretRef, prompt, prefillPrompt, prefillRequestKey } = options;
  const handledPrefillCaretKeyRef = useRef<number | undefined>();
  useLayoutEffect(() => {
    resizeNewChatPrompt(promptRef.current);
  }, [prompt]);

  useLayoutEffect(() => {
    const textarea = promptRef.current;
    if (!textarea) return;
    let frameId: number | undefined;
    const scheduleResize = (): void => {
      if (frameId !== undefined) {
        window.cancelAnimationFrame(frameId);
      }
      frameId = window.requestAnimationFrame(() => {
        frameId = undefined;
        resizeNewChatPrompt(textarea);
      });
    };
    const resizeObserver = new ResizeObserver(scheduleResize);
    resizeObserver.observe(textarea);
    window.addEventListener("resize", scheduleResize);
    return () => {
      if (frameId !== undefined) {
        window.cancelAnimationFrame(frameId);
      }
      resizeObserver.disconnect();
      window.removeEventListener("resize", scheduleResize);
    };
  }, []);

  useEffect(() => {
    const pendingCaret = pendingCaretRef.current;
    if (!pendingCaret || pendingCaret.value !== prompt) {
      return;
    }
    const textarea = promptRef.current;
    if (!textarea) {
      return;
    }
    const position = Math.min(pendingCaret.position, textarea.value.length);
    textarea.focus();
    textarea.setSelectionRange(position, position);
    pendingCaretRef.current = undefined;
  }, [pendingCaretRef, prompt]);

  useLayoutEffect(() => {
    if (
      prefillRequestKey === undefined ||
      prefillPrompt === undefined ||
      prompt !== prefillPrompt ||
      handledPrefillCaretKeyRef.current === prefillRequestKey
    ) {
      return;
    }
    const textarea = promptRef.current;
    if (!textarea) {
      return;
    }
    const placeCaretAtEnd = (): void => {
      const position = textarea.value.length;
      textarea.focus();
      textarea.setSelectionRange(position, position);
      textarea.scrollTop = textarea.scrollHeight;
      textarea.scrollLeft = textarea.scrollWidth;
    };
    placeCaretAtEnd();
    const frameId = window.requestAnimationFrame(placeCaretAtEnd);
    handledPrefillCaretKeyRef.current = prefillRequestKey;
    return () => window.cancelAnimationFrame(frameId);
  }, [prefillPrompt, prefillRequestKey, prompt]);
}
