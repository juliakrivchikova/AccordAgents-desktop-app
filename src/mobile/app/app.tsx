import { BatteryHighIcon, CellSignalFullIcon, WifiHighIcon } from "@phosphor-icons/react";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { MACHINE_START } from "../data/machine-starts";
import type { Phone } from "../data/phone";
import { onWorkerMessage } from "../data/worker";
import { OverlayRoot } from "../kit/overlay";
import { ToastProvider } from "../kit/toast";
import { typedField } from "../kit/typing";
import type { NoticeTarget } from "../worker/messages";
import type { Nav } from "./history";
import { NavContext, PhoneContext } from "./nav";
import { wayOf, type Where } from "./places";
import { Stack, type ScreenOf } from "./stack";
import { followUsableHeight } from "./usable-height";

const KEEPS_KEYBOARD = "button, button *, [data-foot], [data-foot] :not(textarea, input)";

/**
 * A press on a button leaves the keyboard up: otherwise the layout moves under
 * the finger and the tap lands nowhere. So does one anywhere around the field
 * at the foot: beside it, or on a Send that has nothing to send. Focus moves
 * with `mousedown`, and only there: preventing `pointerdown` as well takes the
 * click away in WebKit.
 */
const keepKeyboard = (event: React.MouseEvent): void => {
  if (typedField() && (event.target as Element).matches(KEEPS_KEYBOARD)) event.preventDefault();
};

const DOUBLE_TAP_MS = 350;
/** A finger's width. */
const SAME_SPOT_PX = 44;

/**
 * The second tap of a double one was meant for what stood there before the
 * first: it approves nothing in a sheet that has just come up under the
 * finger, sends nothing below one that has just closed, and does not press the
 * Stop that took the place of Send. Two taps on Back are two steps.
 */
const useDoubleTap = (nav: Nav) => {
  const last = useRef<{ x: number; y: number; time: number; where: Where; control: Element }>();
  return (event: React.MouseEvent): void => {
    const { clientX: x, clientY: y, timeStamp: time } = event;
    const where = nav.where.get();
    const control = (event.target as Element).closest("button, a") ?? event.target as Element;
    const { current: first } = last;
    const isRepeated = first && time - first.time < DOUBLE_TAP_MS && Math.hypot(x - first.x, y - first.y) < SAME_SPOT_PX;
    const isStale = isRepeated && (first.where !== where ? where.places.length >= first.where.places.length : !first.control.isConnected);
    // A third tap means no more than the second.
    last.current = { x, y, time, ...(isStale ? { where: first.where, control: first.control } : { where, control }) };
    if (!isStale) return;
    event.preventDefault();
    event.stopPropagation();
  };
};

/** A machine asks to be started: over the chat she has open, else on New chat. */
const openMachineStart = (nav: Nav): void => {
  const top = nav.where.get().places.at(-1)!;
  if (["chat", "thread", "session", "new-chat"].includes(top.kind)) nav.close();
  else nav.open([{ kind: "new-chat" }]);
  nav.show({ name: "requests", id: MACHINE_START });
};

/** She may be in the very session the message stands in: that screen looks for it, and leaves once it learns that it stands elsewhere. */
const openNotice = (nav: Nav, notice: NoticeTarget): void => {
  const top = nav.where.get().places.at(-1);
  if (top?.kind === "session" && top.chatId === notice.conversationId && notice.messageId) nav.replace({ ...top, messageId: notice.messageId });
  else {
    const { places, layers } = wayOf(notice);
    nav.open(places);
    layers.forEach(nav.show);
  }
};

const useWaysIn = (nav: Nav): void => {
  useEffect(() => {
    const escape = (event: KeyboardEvent): void => {
      if (event.key === "Escape" && !event.defaultPrevented) nav.back();
    };
    window.addEventListener("keydown", escape);
    const stop = onWorkerMessage((message) => {
      switch (message.type) {
        case "accord-open-chat":
          return openNotice(nav, message);
        case "accord-open-machine-starts":
          return openMachineStart(nav);
        // About data, which hears them itself (data/sync.ts).
        case "accord-machine-starts":
        case "accord-unread-changed":
          return;
        default:
          return message satisfies never;
      }
    });
    return () => {
      window.removeEventListener("keydown", escape);
      stop();
    };
  }, [nav]);
};

/** The bars of a phone, around the app in a wide browser window. */
const DrawnPhone = (): JSX.Element => (
  <div aria-hidden className="phone-drawn">
    <span className="text-row font-semibold">9:41</span>
    <span className="flex items-center gap-1"><CellSignalFullIcon size={18} weight="bold" /><WifiHighIcon size={18} weight="bold" /><BatteryHighIcon size={24} weight="fill" /></span>
  </div>
);

interface AppProps {
  nav: Nav;
  /** Undefined while this phone is not paired. */
  phone: Phone | undefined;
  screenOf: ScreenOf;
  /** Stands in place of all screens and what lies over them: pairing. */
  instead?: ReactNode;
}

export const App = ({ nav, phone, screenOf, instead }: AppProps): JSX.Element => {
  const app = useRef<HTMLDivElement>(null);
  const [overlays, setOverlays] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => followUsableHeight(app.current!), []);
  const dropDoubleTap = useDoubleTap(nav);
  useWaysIn(nav);
  return (
    <div ref={app} className="phone" onMouseDownCapture={keepKeyboard} onClickCapture={dropDoubleTap}>
      <NavContext.Provider value={nav}>
        <PhoneContext.Provider value={phone}>
          <OverlayRoot.Provider value={overlays}>
            <ToastProvider>
              {instead ? <div className="phone-usable"><section aria-label="Pairing" className="phone-screen">{instead}</section></div> : <Stack key={phone?.pairing.pairedAt} screenOf={screenOf} />}
              <div ref={setOverlays} />
            </ToastProvider>
          </OverlayRoot.Provider>
        </PhoneContext.Provider>
      </NavContext.Provider>
      <DrawnPhone />
    </div>
  );
};
