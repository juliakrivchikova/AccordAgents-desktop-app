import { useSyncExternalStore } from "react";

const TEXT_FIELD = "textarea, input:not([type=checkbox], [type=radio], [type=file], [type=button])";

/** The field she types in, if there is one: then the keyboard is up. */
export const typedField = (): HTMLElement | undefined => {
  const focused = document.activeElement;
  return focused instanceof HTMLElement && focused.matches(TEXT_FIELD) ? focused : undefined;
};

const onFocus = (listener: () => void): (() => void) => {
  const stop = new AbortController();
  document.addEventListener("focusin", listener, { signal: stop.signal });
  document.addEventListener("focusout", listener, { signal: stop.signal });
  return () => stop.abort();
};

/** Whether she types now: what stands above the composer leaves the room to the conversation. */
export const useTyping = (): boolean => useSyncExternalStore(onFocus, () => typedField() !== undefined);

/**
 * Keeps `--keyboard`, the part of the app under the keyboard, true.
 *
 * As measured on iOS (lists/iphone.md): `innerHeight` shrinks together with
 * the keyboard and says nothing, so the app's own height is compared with
 * what is visible; iOS scrolls the page for a field that is low, also between
 * two resizes, so every step is followed and the page put back; the first
 * height after the start and after a return is wrong and corrected later.
 */
export const followUsableHeight = (app: HTMLElement): (() => void) => {
  const visible = window.visualViewport;
  if (!visible) return () => undefined;
  let covered = 0;
  const measure = (): void => {
    const field = typedField();
    const now = Math.max(0, Math.round(app.offsetHeight - visible.height * visible.scale));
    app.style.setProperty("--keyboard", `${now}px`);
    // Safari's own bars cover a part too, but are no keyboard.
    app.toggleAttribute("data-keyboard", now > 0 && field !== undefined);
    if (now !== covered) field?.scrollIntoView({ block: "nearest" });
    covered = now;
    window.scrollTo(0, 0);
  };
  const height = new ResizeObserver(measure);
  height.observe(app);
  const stop = new AbortController();
  const { signal } = stop;
  visible.addEventListener("resize", measure, { signal });
  visible.addEventListener("scroll", measure, { signal });
  window.addEventListener("pageshow", measure, { signal });
  document.addEventListener("visibilitychange", measure, { signal });
  return () => {
    height.disconnect();
    stop.abort();
  };
};
