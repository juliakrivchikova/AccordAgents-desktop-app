import { ArrowLeftIcon, XIcon } from "@phosphor-icons/react";
import { useId, useLayoutEffect, useRef, useState, type MutableRefObject, type ReactNode, type RefObject } from "react";
import { cn } from "@/lib/utils";
import { IconButton } from "./button";
import { Scrim, useOverlay, useOverlayMotion } from "./overlay";
import { isAtTop, pullTo, useDownDrag } from "./touch";

const CLOSE_PX = 64;
/** So many lines of the content are always to be seen: below that the title scrolls with it. */
const LEAST_LINES = 4;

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

/**
 * What scrolls with the content, so that it keeps its room: the title, when it
 * and the buttons leave too little, and buttons that take half of the screen.
 */
const useTight = (hasFooter: boolean, body: RefObject<HTMLElement>) => {
  const head = useRef<HTMLDivElement>(null);
  const foot = useRef<HTMLDivElement>(null);
  const headHeight = useRef(0);
  const [tight, setTight] = useState({ title: false, footer: false });
  useLayoutEffect(() => {
    const room = head.current!.closest(".phone-usable")!;
    const measure = (): void => {
      // With the title gone from it, the head says nothing about how it would be.
      if (!tight.title) headHeight.current = head.current!.offsetHeight;
      const footHeight = foot.current?.offsetHeight ?? 0;
      const footer = footHeight > room.clientHeight / 2;
      const title = room.clientHeight - headHeight.current - (footer ? 0 : footHeight) < LEAST_LINES * parseFloat(getComputedStyle(body.current!).lineHeight);
      if (title !== tight.title || footer !== tight.footer) setTight({ title, footer });
    };
    measure();
    const sizes = new ResizeObserver(measure);
    for (const part of [room, head.current, foot.current]) if (part) sizes.observe(part);
    return () => sizes.disconnect();
  }, [tight, hasFooter, body]);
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
  const { open, panel, step, onClose, onBack } = useOverlay();
  const motion = useOverlayMotion();
  const { title: heading, body, keep } = useSteps(step, reading);
  const { head, foot, tight } = useTight(Boolean(footer), body);
  const onScroll = (): void => {
    keep();
    head.current!.toggleAttribute("data-over", !isAtTop(body.current!));
  };
  useDownDrag(panel, {
    startsOn: (target) => !foot.current?.contains(target),
    onDrag: (distance) => pullTo(panel.current!, distance),
    // Closed by the finger, it leaves from where it was let go.
    onRelease: (distance) => distance > CLOSE_PX ? onClose() : pullTo(panel.current!, 0)
  });
  // Opened again before it had left, it stands where a sheet stands.
  useLayoutEffect(() => { if (open) pullTo(panel.current!, 0); }, [open, panel]);
  const name = useId();
  const titled = (
    <div className={cn("flex min-w-0 flex-1 gap-2 text-heading", tight.title ? "pb-2" : "py-2.5")}>
      {start && <span className="flex h-[1lh] shrink-0 items-center">{start}</span>}
      <h2 id={name} ref={heading} tabIndex={-1} className="min-w-0 flex-1 outline-none">{title}</h2>
    </div>
  );
  const buttons = footer && (
    <div ref={foot} className={cn("flex shrink-0 flex-wrap gap-2 border-t border-ui-border px-4 py-3 *:flex-auto short:py-1", !tight.footer && "touch-none")}>{footer}</div>
  );
  return (
    <>
      <Scrim />
      <div className="phone-usable pointer-events-none flex flex-col justify-end">
        <div ref={panel} role="dialog" aria-modal="true" aria-labelledby={name} className={cn("phone-sheet pointer-events-auto", fill && "h-full")} {...motion}>
          <div ref={head} className="phone-grip flex shrink-0 touch-none border-b border-transparent items-start gap-2 pt-2.5 pe-1.5 pb-1 ps-4 data-over:border-ui-border-subtle short:pt-1 short:pb-0">
            {step > 0 && <IconButton icon={ArrowLeftIcon} label="Back" className="-ms-3" onClick={onBack} />}
            {tight.title ? <div className="flex-1" /> : titled}
            {tools}
            <IconButton icon={XIcon} label="Close" className="text-ui-text-2" onClick={onClose} />
          </div>
          <div ref={body} className="phone-scroll flex-auto overscroll-none text-body" onScroll={onScroll}>
            <div className="phone-scrolled">
              <div className="px-4 pt-1 pb-4 short:pb-2">
                {tight.title && titled}
                {children}
              </div>
              {tight.footer && buttons}
            </div>
          </div>
          {!tight.footer && buttons}
        </div>
      </div>
    </>
  );
};
