import { XIcon } from "@phosphor-icons/react";
import { useRef, type TouchEvent } from "react";
import { IconButton } from "../kit/button";
import { useOverlay, useOverlayMotion, usePullToClose } from "../kit/overlay";

const LARGEST = 5;

/** Two fingers make it larger around the place between them, one moves it then. */
export const usePinch = () => {
  const at = useRef({ scale: 1, x: 0, y: 0 });
  const last = useRef<{ x: number; y: number; spread: number }>();
  /** Where the fingers are, from the middle of the screen, and how far apart. */
  const fingersOf = ({ touches, currentTarget }: TouchEvent): { x: number; y: number; spread: number } | undefined => {
    const first = touches[0];
    if (!first) return undefined;
    const second = touches[1] ?? first;
    const room = currentTarget.getBoundingClientRect();
    return {
      x: (first.clientX + second.clientX) / 2 - room.left - room.width / 2,
      y: (first.clientY + second.clientY) / 2 - room.top - room.height / 2,
      spread: Math.hypot(first.clientX - second.clientX, first.clientY - second.clientY) || 1
    };
  };
  const begin = (event: TouchEvent): void => { last.current = fingersOf(event); };
  return {
    isWhole: (): boolean => at.current.scale === 1,
    onTouchStart: begin,
    onTouchEnd: begin,
    onTouchMove: (event: TouchEvent): void => {
      const fingers = fingersOf(event);
      const picture = event.currentTarget.querySelector("img");
      if (!fingers || !last.current || !picture) return;
      const { scale, x, y } = at.current;
      const next = Math.min(LARGEST, Math.max(1, scale * fingers.spread / last.current.spread));
      // Never further than its own edge.
      const within = (offset: number, size: number): number => {
        const reach = size * (next - 1) / 2;
        return Math.max(-reach, Math.min(reach, offset));
      };
      at.current = {
        scale: next,
        x: within(fingers.x - (last.current.x - x) * next / scale, picture.offsetWidth),
        y: within(fingers.y - (last.current.y - y) * next / scale, picture.offsetHeight)
      };
      last.current = fingers;
      picture.style.transform = `translate(${at.current.x}px, ${at.current.y}px) scale(${next})`;
    }
  };
};

/** A picture on the whole screen. A tap beside it, a finger that pulls it down, the X and Back close it. */
export const FullPicture = ({ url, name }: { url: string; name: string }): JSX.Element => {
  const { panel, onClose } = useOverlay();
  const motion = useOverlayMotion();
  const { isWhole, ...pinch } = usePinch();
  usePullToClose(isWhole);
  return (
    <div ref={panel} role="dialog" aria-modal="true" aria-label={name} className="phone-picture" {...motion}>
      <div className="phone-usable">
        <div className="flex size-full touch-none items-center justify-center overflow-hidden" onClick={({ target, currentTarget }) => { if (target === currentTarget) onClose(); }} {...pinch}>
          <img src={url} alt={name} className="max-h-full max-w-full object-contain" />
        </div>
        <IconButton icon={XIcon} label="Close" autoFocus className="absolute end-1.5 top-1.5 bg-ui-elevated" onClick={onClose} />
      </div>
    </div>
  );
};
