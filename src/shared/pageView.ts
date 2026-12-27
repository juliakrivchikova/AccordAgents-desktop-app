/**
 * The live picture of a machine's page in the panel, and what the User does
 * on it. It goes through a room of its own on her server, sealed; nothing of
 * it is kept or written down anywhere: it holds what she types, passwords too.
 */

/** The room beside the machine's own one. */
export function pageViewRoom(machineRoom: string): string {
  return `${machineRoom}-view`;
}

/** The most of a clipboard that goes over: what waits for the other side
 *  counts too, and the server lets go of one that is 8 MB behind. */
export const CLIPBOARD_BYTES_MAX = 4_500_000;

/** How large a square of the picture is whose changes are told apart, in the page's own pixels. */
export const PAGE_SQUARE = 32;

/** In the page's own pixels. */
export interface PagePoint {
  x: number;
  y: number;
}

export interface PageRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Squares of a picture this large, by their numbers: row by row, from 0. */
export interface PageSquares {
  width: number;
  height: number;
  squares: number[];
}

/** Bits of CDP's `modifiers`. */
export const INPUT_MODIFIER = { alt: 1, ctrl: 2, meta: 4, shift: 8 } as const;

export type PageEditCommand = "copy" | "cut" | "paste" | "selectAll";

export type PageInput =
  /** `button`, `buttons`, `clicks` as a DOM mouse event has them; `x`, `y` in the page's own pixels. */
  | { type: "mouse"; action: "down" | "up" | "move"; x: number; y: number; button: number; buttons: number; clicks: number; modifiers: number }
  | { type: "wheel"; x: number; y: number; dx: number; dy: number; modifiers: number }
  /** `commands`: what the key does to a text on her own computer. */
  | { type: "key"; down: boolean; key: string; code: string; keyCode: number; location: number; repeat: boolean; modifiers: number; text?: string; commands?: string[] }
  /** Text of an input method: on its way, and done. */
  | { type: "compose"; text: string }
  | { type: "text"; text: string }
  /** Her clipboard, then the paste itself; a picture comes in the bytes. */
  | { type: "paste"; text?: string; html?: string }
  | { type: "edit"; command: Exclude<PageEditCommand, "paste"> };

/** `suggestions`: under a text she types, which keeps the keyboard. */
export type PagePickerKind = "select" | "suggestions" | "date" | "datetime-local" | "month" | "week" | "time" | "color";

/** A list, a calendar or a palette the page opens in a window of its own,
 *  which its picture does not have: her own computer shows it. */
export interface PagePicker {
  id: number;
  kind: PagePickerKind;
  place: PageRect;
  /** Of suggestions: the part of the text they are for. */
  value: string;
  fontSize: number;
  rtl: boolean;
  min?: string;
  max?: string;
  step?: string;
  /** Of a date and a color: what the page suggests. `label`: beside the text. */
  options?: Array<{ text: string; label?: string; group?: string; disabled?: boolean; selected?: boolean }>;
}

/** What was right-clicked. */
export interface PageMenu {
  x: number;
  y: number;
  link?: string;
  image: boolean;
  editable: boolean;
  selection: boolean;
}

export type PageViewAsk =
  /** `view`: names this look, so that a picture of one before is told apart. `video`: whether she can be sent it. */
  | { type: "watch"; view: number; conversationId: string; tabId: string; width: number; height: number; scale: number; video: boolean }
  | { type: "leave" }
  /** It is on her screen: the next may come. */
  | { type: "seen"; view: number; frame: number }
  | { type: "input"; input: PageInput }
  | { type: "picked"; id: number; value: string }
  | { type: "dialog"; id: number; accept: boolean }
  /** Files of her computer are over the page; without a place: not any more. */
  | { type: "drag"; at?: PagePoint }
  /** She let them go there: they come with this number, which is below zero. */
  | { type: "drop"; id: number; at: PagePoint }
  /** She pasted files: they come as dropped ones do. `text`: what her clipboard has beside them. */
  | { type: "paste-files"; id: number; text?: string }
  /** A piece of a file of what she gave: the bytes. `name`: also where it is in a folder of hers, `Trip/one.jpg`; a folder itself ends with a `/`. */
  | { type: "file"; id: number; index: number; name: string }
  /** That was all she gave: so many files and folders; none: she chose nothing. */
  | { type: "files"; id: number; count: number }
  | { type: "sign-in"; id: number; name?: string; password?: string }
  /** The picture she right-clicked last. */
  | { type: "copy-image" };

export type PageViewNews =
  /** The page or a moment of it, in the bytes: a piece of H.264 (`codec`), else a JPEG. `width`, `height`: of the page.
   *  `changed`: only these squares of it are new. `place`: a piece of the last whole picture, to go there on it. */
  | { type: "frame"; view: number; frame: number; width: number; height: number; codec?: string; key?: boolean; changed?: PageSquares; place?: PagePoint }
  | { type: "cursor"; cursor: string }
  | { type: "picker"; picker: PagePicker }
  /** Its suggestions are no longer for anything. */
  | { type: "suggestions-over" }
  | { type: "menu"; menu: PageMenu }
  | { type: "dialog"; id: number; kind: "alert" | "confirm"; message: string }
  /** The page went on without her answer. */
  | { type: "dialog-over" }
  /** The page wants files, of these kinds (as its field says them), or a folder. */
  | { type: "files"; id: number; multiple: boolean; folder: boolean; accept?: string }
  /** So many pieces of her files are there: more may come. */
  | { type: "kept"; id: number; pieces: number }
  /** The page has them, or why not: the machine could not store them, or the page is no longer the one she gave them to. */
  | { type: "given"; id: number; failed?: "machine" | "page" }
  /** Without a site: no longer asked. */
  | { type: "sign-in"; id: number; site?: string }
  /** The page or she copied: a picture is in the bytes. */
  | { type: "copied"; text?: string; html?: string };

/** What the window draws of it. */
export type MachinePageEvent =
  /** `drawnWidth`, `drawnHeight`: how large it is in the panel, in the window's pixels. */
  | (Extract<PageViewNews, { type: "frame" }> & { tabId: string; drawnWidth: number; drawnHeight: number; data: Uint8Array })
  /** None comes for now: the last one stays. */
  | { type: "waiting"; tabId: string }
  /** Files she gave are on their way to the page, or why some did not arrive. */
  | { type: "sending"; tabId: string; active: boolean; failed?: "connection" | "reading" | "some" | "machine" | "page" }
  | { type: "cursor"; tabId: string; cursor: string }
  | { type: "picker"; tabId: string; picker: PagePicker }
  | { type: "suggestions-over"; tabId: string }
  | { type: "sign-in"; tabId: string; id: number; site?: string };

/** What the window sends: her input, and answers. */
export type MachinePageAsk =
  | Extract<PageViewAsk, { type: "seen" | "input" | "picked" | "sign-in" | "drag" }>
  /** With the files she dropped. */
  | { type: "drop"; at: PagePoint }
  /** What her clipboard has; with the files that are in it, and the text beside them. */
  | { type: "paste"; text?: string }
  /** The video of this view could not be shown. */
  | { type: "no-video"; view: number };
