import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { usePresence } from "@/components/ui/use-presence";

/** Where what lies over the screens is put. */
export const OverlayRoot = createContext<HTMLElement | null>(null);

interface OverlayContextValue {
  open: boolean;
  /** Pickers opened over the sheet that stand in its place. */
  step: number;
  onClose: () => void;
  onBack: () => void;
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

/** How such a part moves: spread it on every element that comes and goes with it. */
export const useOverlayMotion = () => {
  const { open, arrived, still } = useOverlay();
  const [stands] = useState(() => still || arrived.current === true);
  return { "data-state": open ? "open" : "closed", "data-still": (open ? stands : still) || undefined } as const;
};

interface OverlayProps {
  open: boolean;
  still?: boolean;
  step?: number;
  /** Closes all of it. */
  onClose: () => void;
  /** Takes one step off. */
  onBack: () => void;
  children: ReactNode;
}

/** Holds its content while it is open and until it has left. The screens below are inert meanwhile (app/stack.tsx), so focus stays inside. */
export const Overlay = ({ open, still = false, step = 0, onClose, onBack, children }: OverlayProps): JSX.Element | null => {
  const root = useContext(OverlayRoot);
  const { mounted, ref: panel } = usePresence<HTMLDivElement>(open);
  const arrived = useRef(false);
  useEffect(() => { arrived.current = open; }, [open]);
  const value = useMemo(() => ({ open, still, step, onClose, onBack, panel, arrived }), [open, still, step, onClose, onBack, panel]);
  if (!mounted || !root) return null;
  return createPortal(
    <OverlayContext.Provider value={value}><div {...(open ? {} : { inert: "" })}>{children}</div></OverlayContext.Provider>,
    root
  );
};

/** Dims the screen below, or only catches the tap beside a menu. A tap on it closes. */
export const Scrim = ({ clear = false }: { clear?: boolean }): JSX.Element => {
  const { onClose } = useOverlay();
  const motion = useOverlayMotion();
  return <div className={clear ? "fixed inset-0" : "phone-scrim"} onClick={onClose} {...motion} />;
};
