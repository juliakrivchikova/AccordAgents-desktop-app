import { BatteryHighIcon, CellSignalFullIcon, WifiHighIcon } from "@phosphor-icons/react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { MACHINE_START } from "../data/machine-starts";
import type { Phone } from "../data/phone";
import { onWorkerMessage } from "../data/worker";
import { OverlayRoot } from "../kit/overlay";
import { ToastProvider } from "../kit/toast";
import type { Nav } from "./history";
import { NavContext, PhoneContext } from "./nav";
import { placesOf } from "./places";
import { Stack, type ScreenOf } from "./stack";
import { followUsableHeight, typedField } from "./usable-height";

/** A press on a button leaves the keyboard up: without it the layout moves under the finger and the tap lands nowhere. */
const keepKeyboard = (event: React.SyntheticEvent): void => {
  if (typedField() && (event.target as Element).closest("button")) event.preventDefault();
};

/** A machine asks to be started: over the chat she has open, else on New chat. */
const openMachineStart = (nav: Nav): void => {
  const top = nav.where.get().places.at(-1);
  if (top && ["chat", "thread", "session", "new-chat"].includes(top.kind)) nav.close();
  else nav.open([{ kind: "new-chat" }]);
  nav.show({ name: "requests", id: MACHINE_START });
};

const useWaysIn = (nav: Nav): void => {
  useEffect(() => {
    const escape = (event: KeyboardEvent): void => {
      if (event.key === "Escape" && !event.defaultPrevented) nav.back();
    };
    window.addEventListener("keydown", escape);
    const stop = onWorkerMessage((message) => {
      if (message.type === "accord-open-chat") nav.open(placesOf(message));
      if (message.type === "accord-open-machine-starts") openMachineStart(nav);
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
    <span className="flex items-center gap-1"><CellSignalFullIcon size={18} weight="fill" /><WifiHighIcon size={18} weight="bold" /><BatteryHighIcon size={24} weight="fill" /></span>
  </div>
);

interface AppProps {
  nav: Nav;
  /** Undefined while this phone is not paired. */
  phone: Phone | undefined;
  screenOf: ScreenOf;
}

export const App = ({ nav, phone, screenOf }: AppProps): JSX.Element => {
  const app = useRef<HTMLDivElement>(null);
  const [overlays, setOverlays] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => followUsableHeight(app.current!), []);
  useWaysIn(nav);
  return (
    <div ref={app} className="phone" onPointerDownCapture={keepKeyboard} onMouseDownCapture={keepKeyboard}>
      <NavContext.Provider value={nav}>
        <PhoneContext.Provider value={phone}>
          <OverlayRoot.Provider value={overlays}>
            <ToastProvider>
              <Stack screenOf={screenOf} />
              <div ref={setOverlays} />
            </ToastProvider>
          </OverlayRoot.Provider>
        </PhoneContext.Provider>
      </NavContext.Provider>
      <DrawnPhone />
    </div>
  );
};
