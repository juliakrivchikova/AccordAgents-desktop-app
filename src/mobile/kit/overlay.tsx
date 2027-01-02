import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { usePresence } from "@/components/ui/use-presence";
import { cn } from "@/lib/utils";
import { pullTo, useDownDrag } from "./touch";

/** Where what lies over the screens is put. */
export const OverlayRoot = createContext<HTMLElement | null>(null);

interface OverlayContextValue {
  open: boolean;
  /** Pickers opened over the sheet that stand in its place. */
  step: number;
  /** Closes all of it. */
  onClose: () => void;
  /** Takes one step off. */
  onBack: () => void;
  /** Says that something lies over the screen, and answers with how to say that it is gone. */
  cover: () => () => void;
  /** The element whose way out is waited for. */
  panel: RefObject<HTMLDivElement>;
  /** Whether it has already come in, so what takes its place just stands there. */
  arrived: RefObject<boolean>;
  still: boolean;
}

const OverlayContext = createContext<OverlayContextValue | undefined>(undefined);

/** For what lies over a screen: a sheet, a menu, a picture. */
export const useOverlay = (): OverlayContextValue => {
  const overlay = useContext(OverlayContext);
  if (!overlay) throw new Error("A sheet or a menu stands in a <Layer>.");
  return overlay;
};

/** How such a part moves: spread it on every element that comes and goes with it. The screen below takes no tap while there is one. */
export const useOverlayMotion = () => {
  const { open, arrived, still, cover } = useOverlay();
  useLayoutEffect(cover, [cover]);
  const [stands] = useState(() => still || arrived.current === true);
  return { "data-state": open ? "open" : "closed", "data-still": (open ? stands : still) || undefined } as const;
};

const CLOSE_PX = 64;

/** A finger that pulls the panel down closes it. `startsOn`: whether a finger there may. `onAway`: it closes this alone, not the sheet it lies over. */
export const usePullToClose = (startsOn: (target: Element) => boolean, onAway?: () => void): void => {
  const { open, panel, onClose } = useOverlay();
  useDownDrag(panel, {
    startsOn,
    onDrag: (distance) => pullTo(panel.current!, distance),
    // Closed by the finger, it leaves from where it was let go.
    onRelease: (distance) => distance > CLOSE_PX ? (onAway ?? onClose)() : pullTo(panel.current!, 0)
  });
  // Opened again before it had left, it stands where it stood. A part inside the panel is there before the panel is.
  useLayoutEffect(() => { if (open && panel.current) pullTo(panel.current, 0); }, [open, panel]);
};

interface OverlayProps extends Pick<OverlayContextValue, "open" | "still" | "step" | "onClose" | "onBack" | "cover"> {
  /** Something lies over it: it stays in sight and takes no tap. */
  isUnder?: boolean;
  children: ReactNode;
}

/** Holds its content while it is open and until it has left. The screens below are inert while it draws something (app/stack.tsx), so focus stays inside. */
export const Overlay = ({ open, isUnder = false, still, step, onClose, onBack, cover, children }: OverlayProps): JSX.Element | null => {
  const root = useContext(OverlayRoot);
  const { mounted, ref: panel } = usePresence<HTMLDivElement>(open);
  const arrived = useRef(false);
  useEffect(() => { arrived.current = open; }, [open]);
  const value = useMemo(() => ({ open, still, step, onClose, onBack, cover, panel, arrived }), [open, still, step, onClose, onBack, cover, panel]);
  if (!mounted || !root) return null;
  return createPortal(
    <OverlayContext.Provider value={value}><div {...(open && !isUnder ? {} : { inert: "" })}>{children}</div></OverlayContext.Provider>,
    root
  );
};

/** Dims the screen below, or only catches the tap beside a menu. A tap on it closes. */
export const Scrim = ({ clear = false }: { clear?: boolean }): JSX.Element => {
  const { onClose } = useOverlay();
  const motion = useOverlayMotion();
  return <div className={cn("touch-none", clear ? "fixed inset-0" : "phone-scrim")} onClick={onClose} {...motion} />;
};
