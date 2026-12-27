import { ipcRenderer } from "electron";

/**
 * Runs beside every page of the browser panel, in each of its frames and in a
 * world of its own: the page sees nothing of it. While a text field with
 * suggestions (a datalist) has the keyboard, it tells the app where the field
 * is (suggestionsPlace.ts), on the way Electron asks to show them: always first.
 */

interface PageElement {
  matches?(selector: string): boolean;
  getBoundingClientRect(): { left: number; bottom: number };
}
declare function addEventListener(type: string, listener: (event: { composedPath(): PageElement[] }) => void, capture: true): void;
declare const visualViewport: { offsetLeft: number; offsetTop: number; width: number; height: number };

// SUGGESTIONS_CHANNEL in suggestionsPlace.ts: a sandboxed preload cannot import it.
const SUGGESTIONS_CHANNEL = "browser-page:suggestions";
const hasKeyboard = (element: PageElement | undefined): boolean => element?.matches?.("input[list]:focus") ?? false;

let field: PageElement | undefined;
let told = "";
/** The field's lower left corner, in parts of what the frame shows; nothing without a field. */
const tell = (): void => {
  const { left, bottom } = field?.getBoundingClientRect() ?? {};
  const { offsetLeft, offsetTop, width, height } = visualViewport;
  const corner = left === undefined || bottom === undefined ? [] : [(left - offsetLeft) / width, (bottom - offsetTop) / height];
  if (corner.join() === told) return;
  told = corner.join();
  ipcRenderer.send(SUGGESTIONS_CHANNEL, ...corner);
};

// A page may give the field its list only once it has the keyboard, and take
// the keyboard from it without a word, as by disabling it.
for (const type of ["focusin", "mousedown", "keydown", "input"]) {
  addEventListener(type, (event) => {
    field = [event.composedPath()[0], field].find(hasKeyboard);
    tell();
  }, true);
}
for (const type of ["focusout", "pagehide"]) {
  addEventListener(type, () => {
    field = undefined;
    tell();
  }, true);
}
