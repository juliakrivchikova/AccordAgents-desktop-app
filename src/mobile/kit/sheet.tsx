import { ArrowLeftIcon, XIcon } from "@phosphor-icons/react";
import { useLayoutEffect, useRef, useState, type MutableRefObject, type ReactNode, type TouchEvent } from "react";
import { cn } from "@/lib/utils";
import { IconButton } from "./button";
import { Scrim, useOverlay, useOverlayMotion } from "./overlay";
import { useDownDrag } from "./touch";

const CLOSE_PX = 64;
/** The content keeps at least this much: below it the title scrolls with it. */
const LEAST_BODY_PX = 88;

/** How far each step of a sheet was scrolled. */
export type Reading = MutableRefObject<number[]>;

interface SheetProps {
  title: ReactNode;
  children: ReactNode;
  /** Before the title: a provider's mark. */
  start?: ReactNode;
  /** Icon buttons before the X. */
  tools?: ReactNode;
  /** The buttons. Those that fit share a line, a long one takes its own; `w-full` gives any its own. */
  footer?: ReactNode;
  /** As tall as the screen allows from the start: a plan. */
  fill?: boolean;
  /** Kept by who opens it, to be found where it was read after it was closed. */
  reading?: Reading;
}

/** Whether the title and the buttons leave the content too little. */
const useTight = () => {
  const head = useRef<HTMLDivElement>(null);
  const foot = useRef<HTMLDivElement>(null);
  const headHeight = useRef(0);
  const [tight, setTight] = useState(false);
  useLayoutEffect(() => {
    const room = head.current!.closest(".phone-usable")!;
    const measure = (): void => {
      // With the title gone from it, the head says nothing about how it would be.
      if (!tight) headHeight.current = head.current!.offsetHeight;
      setTight(room.clientHeight - headHeight.current - (foot.current?.offsetHeight ?? 0) < LEAST_BODY_PX);
    };
    measure();
    const sizes = new ResizeObserver(measure);
    for (const part of [room, head.current, foot.current]) if (part) sizes.observe(part);
    return () => sizes.disconnect();
  }, [tight]);
  return { head, foot, tight };
};

/** Each step of a sheet begins at its title; Back to an earlier one finds it where it was read. */
const useSteps = (step: number, reading: Reading | undefined) => {
  const title = useRef<HTMLHeadingElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const own = useRef<number[]>([]);
  const read = reading ?? own;
  useLayoutEffect(() => {
    const scroller = body.current!;
    scroller.scrollTop = read.current[step] ?? 0;
    read.current.length = step;
    if (!scroller.contains(document.activeElement)) title.current?.focus({ preventScroll: true });
  }, [read, step]);
  return { title, body, keep: (): void => { read.current[step] = body.current!.scrollTop; } };
};

/** A decision, a picker or a short look at the thing on the screen. Stands in a <Layer>. */
export const Sheet = ({ title, children, start, tools, footer, fill = false, reading }: SheetProps): JSX.Element => {
  const { panel, step, onClose, onBack } = useOverlay();
  const motion = useOverlayMotion();
  const { head, foot, tight } = useTight();
  const { title: heading, body, keep } = useSteps(step, reading);
  const onScroll = (): void => {
    keep();
    head.current!.toggleAttribute("data-over", body.current!.scrollTop > 0);
  };
  const drag = useDownDrag({
    canStart: ({ target }: TouchEvent) => {
      const at = target as Element;
      return head.current!.contains(at) || (body.current!.contains(at) && body.current!.scrollTop <= 0 && !at.closest("textarea, input"));
    },
    onDrag: (distance) => {
      panel.current!.style.transition = "none";
      panel.current!.style.translate = `0 ${distance}px`;
    },
    onRelease: (distance) => {
      if (distance > CLOSE_PX) return onClose();
      panel.current!.style.transition = "";
      panel.current!.style.translate = "";
    }
  });
  const name = <h2 ref={heading} tabIndex={-1} className={cn("min-w-0 flex-1 text-heading outline-none", tight && "pb-2")}>{title}</h2>;
  return (
    <>
      <Scrim />
      <div className="phone-usable pointer-events-none flex flex-col justify-end">
        <div ref={panel} role="dialog" aria-modal="true" className={cn("phone-sheet pointer-events-auto", fill && "h-full")} {...motion} {...drag}>
          <div ref={head} className="phone-grip flex shrink-0 touch-none border-b border-transparent items-start gap-2 pt-2.5 pe-1.5 pb-1 ps-4 data-over:border-ui-border-subtle short:pt-1 short:pb-0">
            {step > 0 && <IconButton icon={ArrowLeftIcon} label="Back" className="-ms-3" onClick={onBack} />}
            <div className="flex min-h-11 min-w-0 flex-1 items-center gap-2 py-1">{!tight && <>{start}{name}</>}</div>
            {tools}
            <IconButton icon={XIcon} label="Close" onClick={onClose} />
          </div>
          <div ref={body} className="phone-scroll flex-auto overscroll-none px-4 pt-1 pb-4 short:pb-2" onScroll={onScroll}>
            {tight && name}
            {children}
          </div>
          {footer && (
            <div ref={foot} className="flex max-h-[50cqh] shrink-0 flex-wrap gap-2 overflow-y-auto border-t border-ui-border px-4 py-3 *:flex-auto short:gap-1 short:py-1">{footer}</div>
          )}
        </div>
      </div>
    </>
  );
};
