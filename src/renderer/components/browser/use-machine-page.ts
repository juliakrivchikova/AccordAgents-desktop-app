import { useEffect, useRef, useState, type RefObject } from "react";
import { toast } from "sonner";

import type { MachinePageAsk, MachinePageEvent, PagePicker, PageRect } from "../../../shared/pageView";
import { isMacPlatform } from "../../lib/platform";
import { drawnPlace, listen, mouseInput, pagePoint, type DrawnPage } from "./machine-page-input";
import { hearKeys } from "./machine-page-keys";
import { PagePainter, pageCanvas } from "./machine-page-painter";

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
export function useMachinePage(tabId: string, keysRef: RefObject<HTMLInputElement>): MachinePageUse {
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
    const keys = hearKeys(keysRef.current!, send);
    const hear = (event: MachinePageEvent): void => {
      if (event.tabId !== tabId) return;
      switch (event.type) {
        case "frame": return painter.take(event);
        case "waiting":
          setPicker(undefined);
          keys.suggest();
          return setWaiting(true);
        case "sending":
          if (event.failed) toast.error(NOT_SENT[event.failed]);
          return setSending(event.active);
        case "cursor": canvas.style.cursor = event.cursor; return;
        case "sign-in": return setSignIn(event.site === undefined ? undefined : { id: event.id, site: event.site });
        case "suggestions-over": return keys.suggest();
        case "picker": {
          if (!page) return;
          const drawn = drawnPlace(event.picker.place, page);
          if (event.picker.kind !== "suggestions") {
            keys.suggest();
            return setPicker({ ...event.picker, drawn, scale: page.drawnWidth / page.width });
          }
          const { left, top } = canvas.getBoundingClientRect();
          keys.suggest(event.picker, { ...drawn, x: left + drawn.x, y: top + drawn.y });
        }
      }
    };
    const stops = [
      window.consensus.onMachinePageEvent(hear),
      hearMouse(canvas, {
        page: () => page, send,
        pressed: ({ clientX, clientY }) => {
          setPicker(undefined);
          keys.suggest();
          // What an input method shows opens beside the click.
          keys.moveTo({ x: clientX, y: clientY, width: 1, height: 1 });
          keysRef.current!.focus({ preventScroll: true });
        }
      }),
      keys.stop,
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
