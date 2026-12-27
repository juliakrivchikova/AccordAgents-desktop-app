import { useEffect, useRef, useState, type RefObject } from "react";
import { toast } from "sonner";

import type { MachinePageAsk, MachinePageEvent, PagePicker, PageRect } from "../../../shared/pageView";
import { isMacPlatform } from "../../lib/platform";
import { drawnPlace, editCommandOf, isCommandKey, keyInput, mouseInput, pagePoint, type DrawnPage } from "./machine-page-input";
import { PagePainter, pageCanvas } from "./machine-page-painter";
import { isBrowserChord, panelActionOf } from "./panel-shortcut";

/** What an input method has not finished yet, by its keys. */
const COMPOSING_KEY_CODE = 229;
const WHEEL_LINE = 16;
const NOT_SENT = {
  connection: "The files did not reach the page: the connection to the machine was lost",
  reading: "The files did not reach the page: they could not be read",
  some: "Some files of the folder did not reach the page: they could not be read",
  machine: "The files did not reach the page: the machine could not store them",
  page: "The files did not reach the page: it has changed"
};

export interface ShownPicker extends PagePicker {
  drawn: PageRect;
  /** How large one of the page's pixels is here. */
  scale: number;
}

interface MachinePageUse {
  /** Around the picture: the mouse is heard on it. */
  stageRef: RefObject<HTMLDivElement>;
  /** No picture has come yet, or none comes for now; or her files are on their way. */
  busy?: "page" | "files";
  picker?: ShownPicker;
  signIn?: { id: number; site: string };
  pick(value: string): void;
  closePicker(key?: KeyboardEvent): void;
  answerSignIn(answer?: { name: string; password: string }): void;
}

/** The live page of a machine's tab: draws what comes, sends what the User
 *  does. `keysRef`: unseen, it has the keyboard for the page. */
export function useMachinePage(tabId: string, keysRef: RefObject<HTMLTextAreaElement>): MachinePageUse {
  const stageRef = useRef<HTMLDivElement>(null);
  const [waiting, setWaiting] = useState(true);
  const [sending, setSending] = useState(false);
  const [picker, setPicker] = useState<ShownPicker>();
  const [signIn, setSignIn] = useState<MachinePageUse["signIn"]>();
  const ask = (request: MachinePageAsk): void => void window.consensus.askMachinePage(tabId, request).catch((error) => console.error("A machine's page was not asked.", error));

  useEffect(() => {
    const stage = stageRef.current!;
    const canvas = pageCanvas(tabId);
    stage.prepend(canvas);
    let page: DrawnPage | undefined;
    const send = (request: MachinePageAsk, files?: File[]): void => void window.consensus.askMachinePage(tabId, request, files).catch(() => undefined);
    const painter = new PagePainter(canvas, {
      drawn: (frame) => {
        page = frame;
        setWaiting(false);
        // Not while the window is out of sight: no more pictures come then.
        requestAnimationFrame(() => send({ type: "seen", view: frame.view, frame: frame.frame }));
      },
      noVideo: (view) => send({ type: "no-video", view })
    });
    const hear = (event: MachinePageEvent): void => {
      if (event.tabId !== tabId) return;
      switch (event.type) {
        case "frame": return painter.take(event);
        case "waiting":
          setPicker(undefined);
          return setWaiting(true);
        case "sending":
          if (event.failed) toast.error(NOT_SENT[event.failed]);
          return setSending(event.active);
        case "cursor": canvas.style.cursor = event.cursor; return;
        case "sign-in": return setSignIn(event.site === undefined ? undefined : { id: event.id, site: event.site });
        case "picker": if (page) setPicker({ ...event.picker, drawn: drawnPlace(event.picker.place, page), scale: page.drawnWidth / page.width });
      }
    };
    const stops = [
      window.consensus.onMachinePageEvent(hear),
      hearMouse(canvas, {
        page: () => page, send,
        pressed: ({ clientX, clientY }) => {
          setPicker(undefined);
          const keys = keysRef.current!;
          const { left, top } = keys.offsetParent!.getBoundingClientRect();
          // What an input method shows opens beside the click.
          Object.assign(keys.style, { left: `${clientX - left}px`, top: `${clientY - top}px` });
          keys.focus({ preventScroll: true });
        }
      }),
      hearKeys(keysRef.current!, send),
      // Escape ends it: the keyboard goes to the page.
      window.consensus.onBrowserEvent((event) => { if (event.type === "picking" && event.active) keysRef.current?.focus({ preventScroll: true }); })
    ];
    return () => {
      for (const stop of stops) stop();
      painter.stop();
    };
  }, [tabId, keysRef]);

  const closePicker = (key?: KeyboardEvent): void => {
    setPicker(undefined);
    keysRef.current?.focus({ preventScroll: true });
    if (key) keysRef.current?.dispatchEvent(new KeyboardEvent(key.type, key));
  };
  return {
    stageRef, ...(waiting ? { busy: "page" } : sending ? { busy: "files" } : {}), picker, signIn, closePicker,
    pick: (value) => { if (picker) ask({ type: "picked", id: picker.id, value }); },
    answerSignIn: (answer) => {
      if (signIn) ask({ type: "sign-in", id: signIn.id, ...answer });
      setSignIn(undefined);
    }
  };
}

interface MouseHearing {
  page(): DrawnPage | undefined;
  send(ask: MachinePageAsk, files?: File[]): void;
  pressed(event: MouseEvent): void;
}

/** The mouse on the picture; a drag that began there is followed outside of it. */
function hearMouse(canvas: HTMLCanvasElement, { page, send, pressed }: MouseHearing): () => void {
  const mac = isMacPlatform();
  /** Sent with the next picture: only the last place of a move, the whole of a turn of the wheel. */
  let move: MouseEvent | undefined;
  let wheel: { event: WheelEvent; dx: number; dy: number } | undefined;
  let drag: DragEvent | undefined;
  let frame = 0;
  const pointOf = (event: MouseEvent, drawn: DrawnPage): { x: number; y: number } => pagePoint(event, canvas.getBoundingClientRect(), drawn);
  const flush = (): void => {
    cancelAnimationFrame(frame);
    frame = 0;
    const drawn = page();
    if (drawn && move) send({ type: "input", input: mouseInput(move, "move", pointOf(move, drawn), mac) });
    if (drawn && wheel) {
      const { event, dx, dy } = wheel;
      const { modifiers } = mouseInput(event, "move", { x: 0, y: 0 }, mac);
      send({ type: "input", input: { type: "wheel", ...pointOf(event, drawn), dx, dy, modifiers } });
    }
    if (drawn && drag) send({ type: "drag", at: pointOf(drag, drawn) });
    move = undefined;
    wheel = undefined;
    drag = undefined;
  };
  const soon = (): void => { frame ||= requestAnimationFrame(flush); };
  const button = (event: MouseEvent, action: "down" | "up"): void => {
    const drawn = page();
    if (!drawn) return;
    flush();
    send({ type: "input", input: mouseInput(event, action, pointOf(event, drawn), mac) });
  };
  const listeners = {
    // The mouse stays the page's until the button is up again.
    pointerdown: (event) => canvas.setPointerCapture(event.pointerId),
    mousedown: (event) => {
      event.preventDefault();
      pressed(event);
      button(event, "down");
    },
    mouseup: (event) => button(event, "up"),
    mousemove: (event) => { move = event; soon(); },
    mouseleave: (event) => {
      if (event.buttons || !page()) return;
      flush();
      send({ type: "input", input: mouseInput(event, "move", { x: -1, y: -1 }, mac) });
    },
    wheel: (event) => {
      event.preventDefault();
      // Two fingers that pinch: a page in the app is not made larger by them either.
      if (event.ctrlKey && mac) return;
      const unit = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? WHEEL_LINE : 1;
      wheel = { event, dx: (wheel?.dx ?? 0) + event.deltaX * unit, dy: (wheel?.dy ?? 0) + event.deltaY * unit };
      soon();
    },
    contextmenu: (event) => event.preventDefault(),
    dragover: (event) => {
      if (!event.dataTransfer?.types.includes("Files")) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = "copy";
      drag = event;
      soon();
    },
    dragleave: () => {
      drag = undefined;
      send({ type: "drag" });
    },
    drop: (event) => {
      event.preventDefault();
      const drawn = page();
      if (!drawn || !event.dataTransfer?.files.length) return;
      flush();
      pressed(event);
      send({ type: "drop", at: pointOf(event, drawn) }, [...event.dataTransfer.files]);
    }
  } satisfies { [Name in keyof HTMLElementEventMap]?: (event: HTMLElementEventMap[Name]) => void };
  return listen(canvas, listeners, () => cancelAnimationFrame(frame));
}

/** The keyboard while it is the page's. The browser's own shortcuts go on to the panel. */
function hearKeys(field: HTMLTextAreaElement, send: (ask: MachinePageAsk, files?: File[]) => void): () => void {
  const mac = isMacPlatform();
  const held = new Map<string, KeyboardEvent>();
  const composes = (event: KeyboardEvent): boolean => event.isComposing || event.keyCode === COMPOSING_KEY_CODE;
  const key = (event: KeyboardEvent, down: boolean): void => send({ type: "input", input: keyInput(event, down, mac) });
  const text = (value: string): void => {
    if (value) send({ type: "input", input: { type: "text", text: value } });
    field.value = "";
  };
  const listeners = {
    keydown: (event) => {
      if (composes(event) || panelActionOf(event) || isBrowserChord(event)) return;
      // The app's own shortcuts are not the page's.
      event.stopPropagation();
      if (event.key === "Dead") return;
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
    compositionupdate: ({ data }) => send({ type: "input", input: { type: "compose", text: data } }),
    compositionend: ({ data }) => text(data),
    // The emoji picker and dictation have no keys.
    input: (event) => { if (!(event as InputEvent).isComposing) text(field.value); },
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
  return listen(field, listeners);
}

function listen(element: HTMLElement, listeners: { [Name in keyof HTMLElementEventMap]?: (event: HTMLElementEventMap[Name]) => void }, end?: () => void): () => void {
  const all = Object.entries(listeners) as Array<[string, EventListener]>;
  for (const [name, listener] of all) element.addEventListener(name, listener, { passive: false });
  return () => {
    for (const [name, listener] of all) element.removeEventListener(name, listener);
    end?.();
  };
}
