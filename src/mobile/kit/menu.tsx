import type { Icon } from "@phosphor-icons/react";
import { useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { cn } from "@/lib/utils";
import { Scrim, useOverlay, useOverlayMotion } from "./overlay";
import { Sheet } from "./sheet";

const GAP_PX = 4;
const EDGE_PX = 16;
const WIDTH_PX = 240;

interface Spot {
  left: number;
  width: number;
  top?: number;
  bottom?: number;
}

/** Below its button, above it if there is no room, and nowhere if it would take more than half the screen. */
export const menuSpot = (button: DOMRect, room: DOMRect, height: number): Spot | undefined => {
  if (height > room.height / 2) return undefined;
  const width = Math.min(WIDTH_PX, room.width - 2 * EDGE_PX);
  const start = button.left + button.width / 2 > room.left + room.width / 2 ? button.right - width : button.left;
  const left = Math.min(Math.max(start - room.left, EDGE_PX), room.width - EDGE_PX - width);
  if (button.bottom + GAP_PX + height <= room.bottom) return { left, width, top: button.bottom + GAP_PX - room.top };
  if (button.top - GAP_PX - height >= room.top) return { left, width, bottom: room.bottom - button.top + GAP_PX };
  return undefined;
};

interface MenuProps {
  /** The button it opens from. */
  anchor: RefObject<HTMLElement>;
  /** Names it, and is its title where it has to be a sheet. */
  label: string;
  children: ReactNode;
}

/** Commands that take no input. Stands in a <Layer>. */
export const Menu = ({ anchor, label, children }: MenuProps): JSX.Element => {
  const { panel } = useOverlay();
  const motion = useOverlayMotion();
  const room = useRef<HTMLDivElement>(null);
  const [spot, setSpot] = useState<Spot | "sheet">();
  useLayoutEffect(() => {
    if (!anchor.current || !panel.current || !room.current) return;
    setSpot(menuSpot(anchor.current.getBoundingClientRect(), room.current.getBoundingClientRect(), panel.current.offsetHeight) ?? "sheet");
    panel.current.focus({ preventScroll: true });
  }, [anchor, panel]);
  if (spot === "sheet") return <Sheet title={label}><div role="menu" aria-label={label} className="-mx-3">{children}</div></Sheet>;
  return (
    <>
      <Scrim clear />
      <div ref={room} className="phone-usable pointer-events-none">
        <div ref={panel} role="menu" tabIndex={-1} aria-label={label} style={spot ?? { width: WIDTH_PX }} {...motion}
          className={cn("phone-menu pointer-events-auto absolute rounded-ui-12 bg-ui-elevated p-1 shadow-ui-md outline-none", spot?.bottom !== undefined && "origin-bottom")}>
          {children}
        </div>
      </div>
    </>
  );
};

interface MenuItemProps {
  icon?: Icon;
  children: ReactNode;
  /** What it does in more words, or why it cannot be done now. */
  note?: ReactNode;
  danger?: boolean;
  disabled?: boolean;
  /** The menu stays open while it runs, and its note says how it goes. */
  stays?: boolean;
  onSelect: () => void;
}

/** A command. The menu is closed when it runs. */
export const MenuItem = ({ icon: Icon, children, note, danger = false, disabled = false, stays = false, onSelect }: MenuItemProps): JSX.Element => {
  const { onClose } = useOverlay();
  return (
    <button type="button" role="menuitem" disabled={disabled}
      onClick={() => {
        if (!stays) onClose();
        onSelect();
      }}
      className={cn("flex min-h-11 w-full items-start gap-3 rounded-ui-8 px-3 py-2.5 text-start text-label active:bg-ui-row-active disabled:text-ui-text-2", danger && "text-ui-danger")}>
      {Icon && <Icon size={20} aria-hidden className="shrink-0" />}
      <span className="min-w-0 flex-1">
        {children}
        {note && <span className="mt-0.5 block text-note text-ui-text-2">{note}</span>}
      </span>
    </button>
  );
};
