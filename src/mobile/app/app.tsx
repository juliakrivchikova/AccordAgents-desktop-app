import { BatteryHighIcon, CellSignalFullIcon, WifiHighIcon } from "@phosphor-icons/react";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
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

const useWaysIn = (nav: Nav): void => {
  useEffect(() => {
    const escape = (event: KeyboardEvent): void => {
      if (event.key === "Escape" && !event.defaultPrevented) nav.back();
    };
    window.addEventListener("keydown", escape);
    const stop = onWorkerMessage((message) => {
      if (message.type === "accord-open-chat") nav.open(placesOf(message));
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
  /** Stands in place of all screens and what lies over them: pairing. */
  instead?: ReactNode;
}

export const App = ({ nav, phone, screenOf, instead }: AppProps): JSX.Element => {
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
