/** Key names of a member's `key` action ("Enter", "cmd+a", "Down Down") as
 *  the events a page gets for them. */

interface KeyEvent {
  type: "keyDown" | "rawKeyDown" | "keyUp";
  key: string;
  code: string;
  windowsVirtualKeyCode: number;
  modifiers: number;
  text?: string;
  /** macOS: the editing command its shortcut stands for. */
  commands?: string[];
}

export interface KeyPress {
  down: KeyEvent;
  up: KeyEvent;
}

/** CDP's bits for held modifiers. */
const MODIFIERS: Record<string, number> = {
  alt: 1, option: 1, ctrl: 2, control: 2, cmd: 4, meta: 4, command: 4, win: 4, windows: 4, shift: 8
};

const NAMED_KEYS: Record<string, { key: string; code: string; keyCode: number; text?: string }> = {
  enter: { key: "Enter", code: "Enter", keyCode: 13, text: "\r" },
  tab: { key: "Tab", code: "Tab", keyCode: 9 },
  escape: { key: "Escape", code: "Escape", keyCode: 27 },
  backspace: { key: "Backspace", code: "Backspace", keyCode: 8 },
  delete: { key: "Delete", code: "Delete", keyCode: 46 },
  space: { key: " ", code: "Space", keyCode: 32, text: " " },
  arrowup: { key: "ArrowUp", code: "ArrowUp", keyCode: 38 },
  arrowdown: { key: "ArrowDown", code: "ArrowDown", keyCode: 40 },
  arrowleft: { key: "ArrowLeft", code: "ArrowLeft", keyCode: 37 },
  arrowright: { key: "ArrowRight", code: "ArrowRight", keyCode: 39 },
  home: { key: "Home", code: "Home", keyCode: 36 },
  end: { key: "End", code: "End", keyCode: 35 },
  pageup: { key: "PageUp", code: "PageUp", keyCode: 33 },
  pagedown: { key: "PageDown", code: "PageDown", keyCode: 34 }
};

const ALIASES: Record<string, string> = {
  return: "enter", esc: "escape", up: "arrowup", down: "arrowdown", left: "arrowleft", right: "arrowright", page_up: "pageup", page_down: "pagedown", del: "delete"
};

/** The editing shortcuts macOS answers itself, which a page never gets as keys
 *  alone: with cmd, and with cmd and shift. */
const MAC_COMMANDS: Record<string, string> = { a: "selectAll", c: "copy", v: "paste", x: "cut", z: "undo" };
const MAC_SHIFT_COMMANDS: Record<string, string> = { v: "pasteAndMatchStyle", z: "redo" };

function heldModifiers(names: readonly string[]): number {
  return names.reduce((held, name) => {
    const bit = MODIFIERS[name.trim().toLowerCase()];
    if (!bit) throw new Error(`"${name}" is not a modifier key (cmd, ctrl, alt, shift).`);
    return held | bit;
  }, 0);
}

/** The keys held during a click ("cmd+shift"). */
export function clickModifiers(keys: string | undefined): number {
  return heldModifiers(keys?.trim() ? keys.split("+") : []);
}

function pressOf(chord: string, mac: boolean): KeyPress {
  // "+" itself, alone or at a chord's end ("ctrl++").
  const parts = chord === "+" ? ["+"] : chord.replace(/\+\+$/, "+plus").split("+");
  const name = parts.pop()!;
  const modifiers = heldModifiers(parts);
  const lower = name.toLowerCase();
  const functionKey = /^f([1-9]|1[0-2])$/.exec(lower);
  const character = lower === "plus" ? "+" : name;
  const named = NAMED_KEYS[ALIASES[lower] ?? lower]
    ?? (functionKey ? { key: name.toUpperCase(), code: name.toUpperCase(), keyCode: 111 + Number(functionKey[1]) } : undefined);
  if (!named && [...character].length !== 1) throw new Error(`"${name}" is not a key. Use names such as Enter, Tab, Escape, ArrowDown, or a single character.`);
  const letter = /^[a-z]$/i.test(character);
  const key = named?.key ?? (letter && modifiers & MODIFIERS.shift! ? character.toUpperCase() : character);
  // A held ctrl, alt or cmd makes it a shortcut, not a character typed.
  const types = (modifiers & ~MODIFIERS.shift!) === 0;
  const text = types ? named ? named.text : key : undefined;
  const event = {
    key,
    code: named?.code ?? (letter ? `Key${character.toUpperCase()}` : /^\d$/.test(character) ? `Digit${character}` : ""),
    windowsVirtualKeyCode: named?.keyCode ?? character.toUpperCase().charCodeAt(0),
    modifiers
  };
  const command = !mac ? undefined
    : modifiers === MODIFIERS.cmd! ? MAC_COMMANDS[lower]
      : modifiers === (MODIFIERS.cmd! | MODIFIERS.shift!) ? MAC_SHIFT_COMMANDS[lower] : undefined;
  return {
    down: { type: text ? "keyDown" : "rawKeyDown", ...event, ...(text ? { text } : {}), ...(command ? { commands: [command] } : {}) },
    up: { type: "keyUp", ...event }
  };
}

export function keyPresses(keys: string, mac: boolean): KeyPress[] {
  const chords = keys.trim().split(/\s+/).filter(Boolean);
  if (chords.length === 0) throw new Error("Name the key to press.");
  return chords.map((chord) => pressOf(chord, mac));
}
