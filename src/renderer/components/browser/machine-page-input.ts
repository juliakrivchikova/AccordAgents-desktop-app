import { INPUT_MODIFIER, type PageEditCommand, type PageInput, type PagePicker, type PageRect } from "../../../shared/pageView";

type KeyInput = Extract<PageInput, { type: "key" }>;
type MouseInput = Extract<PageInput, { type: "mouse" }>;

/** The parts of a DOM event the page is told of. */
type Modifiers = Pick<KeyboardEvent, "altKey" | "ctrlKey" | "metaKey" | "shiftKey">;
type Key = Modifiers & Pick<KeyboardEvent, "key" | "code" | "keyCode" | "location" | "repeat">;
type Mouse = Modifiers & Pick<MouseEvent, "button" | "buttons" | "detail">;

/** The picture as it is drawn in the panel: the page's own size, and how large one of its pixels is here. */
export interface DrawnPage {
  width: number;
  height: number;
  drawnWidth: number;
  drawnHeight: number;
}

/** What a Mac does in a text for these keys, by Blink's name; a page on a
 *  machine has another system's. As Chromium for the Mac binds them. */
const MAC_EDITING: Record<string, string[]> = {
  "Meta+ArrowLeft": ["MoveToBeginningOfLine"], "Meta+ArrowRight": ["MoveToEndOfLine"],
  "Meta+ArrowUp": ["MoveToBeginningOfDocument"], "Meta+ArrowDown": ["MoveToEndOfDocument"],
  "Shift+Meta+ArrowLeft": ["MoveToBeginningOfLineAndModifySelection"], "Shift+Meta+ArrowRight": ["MoveToEndOfLineAndModifySelection"],
  "Shift+Meta+ArrowUp": ["MoveToBeginningOfDocumentAndModifySelection"], "Shift+Meta+ArrowDown": ["MoveToEndOfDocumentAndModifySelection"],
  "Meta+Backspace": ["DeleteToBeginningOfLine"],
  "Alt+ArrowLeft": ["MoveWordLeft"], "Alt+ArrowRight": ["MoveWordRight"],
  "Shift+Alt+ArrowLeft": ["MoveWordLeftAndModifySelection"], "Shift+Alt+ArrowRight": ["MoveWordRightAndModifySelection"],
  "Alt+ArrowUp": ["MoveBackward", "MoveToBeginningOfParagraph"], "Alt+ArrowDown": ["MoveForward", "MoveToEndOfParagraph"],
  "Alt+Backspace": ["DeleteWordBackward"], "Alt+Delete": ["DeleteWordForward"],
  "Control+KeyA": ["MoveToBeginningOfParagraph"], "Control+KeyE": ["MoveToEndOfParagraph"],
  "Control+KeyB": ["MoveBackward"], "Control+KeyF": ["MoveForward"], "Control+KeyN": ["MoveDown"], "Control+KeyP": ["MoveUp"],
  "Control+KeyD": ["DeleteForward"], "Control+KeyH": ["DeleteBackward"], "Control+KeyK": ["DeleteToEndOfParagraph"]
};
const EDIT_KEYS: Partial<Record<string, PageEditCommand>> = { KeyC: "copy", KeyX: "cut", KeyV: "paste", KeyA: "selectAll" };

/** ⌘ on a Mac is the machine's Ctrl. */
function modifiersOf({ altKey, ctrlKey, metaKey, shiftKey }: Modifiers, mac: boolean): number {
  return (altKey ? INPUT_MODIFIER.alt : 0) | (ctrlKey || mac && metaKey ? INPUT_MODIFIER.ctrl : 0)
    | (metaKey && !mac ? INPUT_MODIFIER.meta : 0) | (shiftKey ? INPUT_MODIFIER.shift : 0);
}

/** Whether a key is held that makes the others commands. */
export function isCommandKey({ ctrlKey, metaKey }: Modifiers): boolean {
  return ctrlKey || metaKey;
}

/** Copy, Cut, Paste and Select All of this computer's keyboard. */
export function editCommandOf(event: Key, mac: boolean): PageEditCommand | undefined {
  const command = mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
  return command && !event.altKey && !event.shiftKey ? EDIT_KEYS[event.code] : undefined;
}

export function keyInput(event: Key, down: boolean, mac: boolean): KeyInput {
  const { code, location, repeat } = event;
  let { key, keyCode } = event;
  let modifiers = modifiersOf(event, mac);
  const command = isCommandKey(event);
  if (mac && key === "Meta") {
    key = "Control";
    keyCode = 17;
  }
  // A shortcut is the key's Latin letter in any layout.
  const letter = /^Key([A-Z])$/.exec(code)?.[1];
  if (command && letter && !/^[a-z]$/i.test(key)) key = event.shiftKey ? letter : letter.toLowerCase();
  const text = key === "Enter" ? "\r" : !command && [...key].length === 1 ? key : undefined;
  // Option only made the character: it is not a shortcut.
  if (mac && event.altKey && text !== undefined && text !== "\r") modifiers &= ~INPUT_MODIFIER.alt;
  const chord = [event.ctrlKey && "Control", event.shiftKey && "Shift", event.altKey && "Alt", event.metaKey && "Meta", code].filter(Boolean).join("+");
  const commands = mac && down ? MAC_EDITING[chord] : undefined;
  return { type: "key", down, key, code, keyCode, location, repeat, modifiers, ...(down && text !== undefined ? { text } : {}), ...(commands ? { commands } : {}) };
}

export function mouseInput(event: Mouse, action: MouseInput["action"], at: { x: number; y: number }, mac: boolean): MouseInput {
  const { button, buttons, detail } = event;
  const input: MouseInput = { type: "mouse", action, ...at, button, buttons, clicks: action === "move" ? 0 : Math.max(1, detail), modifiers: modifiersOf(event, mac) };
  // A click with Ctrl is a Mac's right click.
  if (!mac || !event.ctrlKey || button !== 0 || action === "move") return input;
  return { ...input, button: 2, buttons: action === "down" ? 2 : 0, modifiers: input.modifiers & ~INPUT_MODIFIER.ctrl };
}

/** A point of the panel, in the page's own pixels. */
export function pagePoint({ clientX, clientY }: Pick<MouseEvent, "clientX" | "clientY">, canvas: Pick<DOMRect, "left" | "top">, page: DrawnPage): { x: number; y: number } {
  return { x: (clientX - canvas.left) * page.width / page.drawnWidth, y: (clientY - canvas.top) * page.height / page.drawnHeight };
}

/** Where a field of the page is over its picture. */
export function drawnPlace({ x, y, width, height }: PageRect, page: DrawnPage): PageRect {
  const scale = page.drawnWidth / page.width;
  return { x: x * scale, y: y * scale, width: width * scale, height: height * scale };
}

/** The options of a list as its groups, in their order. */
export function optionGroups(options: NonNullable<PagePicker["options"]>): Array<{ label?: string; options: Array<{ text: string; index: number; disabled?: boolean }> }> {
  const groups: ReturnType<typeof optionGroups> = [];
  options.forEach(({ text, group, disabled }, index) => {
    if (groups.length === 0 || groups.at(-1)!.label !== group) groups.push({ label: group, options: [] });
    groups.at(-1)!.options.push({ text, index, disabled });
  });
  return groups;
}

/** Until the function it returns is called. */
export function listen(element: HTMLElement, listeners: { [Name in keyof HTMLElementEventMap]?: (event: HTMLElementEventMap[Name]) => void }, end?: () => void): () => void {
  const all = Object.entries(listeners) as Array<[string, EventListener]>;
  for (const [name, listener] of all) element.addEventListener(name, listener, { passive: false });
  return () => {
    for (const [name, listener] of all) element.removeEventListener(name, listener);
    end?.();
  };
}
