import type { MachinePageAsk, PagePicker, PageRect } from "../../../shared/pageView";
import { isMacPlatform } from "../../lib/platform";
import { editCommandOf, isCommandKey, keyInput, listen } from "./machine-page-input";
import { isBrowserChord, panelActionOf } from "./panel-shortcut";

/** What an input method has not finished yet, by its keys. */
const COMPOSING_KEY_CODE = 229;
const SUGGESTIONS_ID = "browser-page-suggestions";

interface PageKeys {
  /** The field that has the keyboard goes there in the window, unseen. */
  moveTo(place: PageRect): void;
  /** What a page suggests for the text she types there; nothing: no longer. */
  suggest(picker?: PagePicker, place?: PageRect): void;
  stop(): void;
}

/** The keyboard while it is the page's. The browser's own shortcuts go on to the panel. */
export function hearKeys(field: HTMLInputElement, send: (ask: MachinePageAsk, files?: File[]) => void): PageKeys {
  const mac = isMacPlatform();
  const held = new Map<string, KeyboardEvent>();
  let composing = false;
  let suggested: { id: number; as: string } | undefined;
  const list = document.createElement("datalist");
  list.id = SUGGESTIONS_ID;
  field.setAttribute("list", SUGGESTIONS_ID);

  const moveTo = ({ x, y, width, height }: PageRect): void => {
    const { left, top } = field.offsetParent!.getBoundingClientRect();
    Object.assign(field.style, { left: `${x - left}px`, top: `${y - top}px`, width: `${width}px`, height: `${height}px` });
  };
  const clear = (): void => {
    list.remove();
    field.value = "";
    suggested = undefined;
  };
  /** Electron shows them itself, as those of a page in the app: under this
   *  field, for the text in it. They have the arrows, Enter and Escape then. */
  const suggest: PageKeys["suggest"] = (picker, place) => {
    const as = picker && JSON.stringify([picker.value, picker.options, place]);
    // Shown anew they would lose the one she is on.
    if (as && as === suggested?.as) suggested.id = picker.id;
    if (composing || as === suggested?.as) return;
    clear();
    if (!as || document.activeElement !== field) return;
    suggested = { id: picker.id, as };
    moveTo(place!);
    field.value = picker.value;
    list.replaceChildren(...picker.options!.map(({ text, label }) => new Option(label, text)));
    field.after(list);
    // For a text they open by themselves.
    if (picker.value) return;
    try {
      field.showPicker();
    } catch (error) {
      console.error("A page's suggestions did not open.", error);
    }
  };

  const composes = (event: KeyboardEvent): boolean => event.isComposing || event.keyCode === COMPOSING_KEY_CODE;
  const key = (event: KeyboardEvent, down: boolean): void => send({ type: "input", input: keyInput(event, down, mac) });
  const text = (value: string | null): void => {
    if (value) send({ type: "input", input: { type: "text", text: value } });
  };
  const listeners = {
    keydown: (event) => {
      // One of the suggestions is picked: no key was pressed.
      if (!(event instanceof KeyboardEvent)) return;
      if (composes(event) || panelActionOf(event) || isBrowserChord(event)) return;
      // The app's own shortcuts are not the page's.
      event.stopPropagation();
      if (event.key === "Dead") return;
      // Suggestions that are open would have taken it: she closed them.
      if (event.key === "ArrowDown" || event.key === "ArrowUp") clear();
      const command = editCommandOf(event, mac);
      // The browser's own paste has the files of the clipboard.
      if (command === "paste") return;
      if (command) {
        event.preventDefault();
        return send({ type: "input", input: { type: "edit", command } });
      }
      const input = keyInput(event, true, mac);
      send({ type: "input", input });
      if (!isCommandKey(event) || input.commands) event.preventDefault();
      // With ⌘ held a Mac does not say when another key is up.
      if (mac && event.metaKey && event.key !== "Meta") key(event, false);
      else held.set(event.code, event);
    },
    keyup: (event) => {
      event.stopPropagation();
      if (held.delete(event.code)) key(event, false);
    },
    blur: () => {
      for (const event of held.values()) key(event, false);
      held.clear();
    },
    compositionstart: () => { composing = true; },
    compositionupdate: ({ data }) => send({ type: "input", input: { type: "compose", text: data } }),
    compositionend: ({ data }) => {
      composing = false;
      clear();
      text(data);
    },
    // The emoji picker and dictation have no keys.
    beforeinput: (event) => {
      if (event.isComposing || event.data === null) return;
      event.preventDefault();
      text(event.data);
    },
    input: (event) => {
      if (composing) return;
      const { value } = field;
      const from = suggested;
      clear();
      // The app's own dictation writes into the field.
      if (event instanceof InputEvent) text(event.data);
      else if (from) send({ type: "picked", id: from.id, value });
      else text(value);
    },
    paste: (event) => {
      event.preventDefault();
      const files = [...event.clipboardData?.files ?? []];
      send({ type: "paste", ...(files.length > 0 ? { text: event.clipboardData!.getData("text/plain") } : {}) }, files);
    },
    copy: (event) => {
      event.preventDefault();
      send({ type: "input", input: { type: "edit", command: "copy" } });
    },
    cut: (event) => {
      event.preventDefault();
      send({ type: "input", input: { type: "edit", command: "cut" } });
    }
  } satisfies { [Name in keyof HTMLElementEventMap]?: (event: HTMLElementEventMap[Name]) => void };
  return {
    moveTo, suggest,
    stop: listen(field, listeners, clear)
  };
}
