import { showTypedField, typedField } from "../kit/typing";

/**
 * Keeps `--keyboard`, the part of the app under the keyboard, true.
 *
 * As measured on iOS (lists/iphone.md): `innerHeight` shrinks together with
 * the keyboard and says nothing, so the app's own height is compared with
 * what is visible; iOS scrolls the page for a field that is low, also between
 * two resizes, so every step is followed and the page put back; the first
 * height after the start and after a return is wrong and corrected later. When
 * the keyboard changes for another (letters, emoji), iOS does not let the page
 * be put back: the app goes along then.
 */
export const followUsableHeight = (app: HTMLElement): (() => void) => {
  const visible = window.visualViewport;
  if (!visible) return () => undefined;
  let covered = 0;
  const measure = (): void => {
    const now = Math.max(0, Math.round(app.offsetHeight - visible.height * visible.scale));
    app.style.setProperty("--keyboard", `${now}px`);
    // Safari's own bars cover a part too, but are no keyboard.
    const isUp = now > 0 && typedField() !== undefined;
    app.toggleAttribute("data-keyboard", isUp);
    if (now !== covered) showTypedField();
    covered = now;
    window.scrollTo(0, 0);
    app.style.top = isUp ? `${visible.pageTop}px` : "";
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
