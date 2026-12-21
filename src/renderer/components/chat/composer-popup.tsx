import {
  forwardRef, useEffect, useLayoutEffect, useRef, useState,
  type ComponentPropsWithoutRef, type CSSProperties, type ReactNode, type RefObject
} from "react";

import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

/**
 * The popup every trigger of a composer opens ("/", "#", "@"): one column the
 * composer's width, titled groups, 28px rows and the keys in its footer
 * (variant A of docs/design/slash-menu, the User's choice, 2026-11-26).
 */
export const ComposerPopup = (props: { children: ReactNode }) => {
  const rootRef = useRef<HTMLDivElement>(null);
  const placement = useComposerPlacement(rootRef);
  return <div ref={rootRef} className="slash-menu" style={placement}>{props.children}</div>;
};

interface ComposerPopupListProps {
  label: string;
  activeIndex: number;
  /** Rows the highlight moves over. */
  count: number;
  onHover: (index: number) => void;
  /** Rows get `onHover` from here: it keeps the list still under the pointer. */
  children: (onHover: (index: number) => void) => ReactNode;
}

export const ComposerPopupList = (props: ComposerPopupListProps) => {
  const listRef = useRef<HTMLDivElement>(null);
  const pointerMovedRef = useRef(false);
  const onHover = (index: number): void => {
    // A row under the pointer is in view already: no scrolling under the hand.
    pointerMovedRef.current = true;
    props.onHover(index);
  };

  useEffect(() => {
    if (pointerMovedRef.current) {
      pointerMovedRef.current = false;
      return;
    }
    listRef.current
      ?.querySelector<HTMLElement>(`[data-popup-index="${props.activeIndex}"]`)
      ?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [props.activeIndex, props.count]);

  return (
    <div ref={listRef} className="slash-menu-list" role="listbox" aria-label={props.label}>
      {props.children(onHover)}
    </div>
  );
};

export const ComposerPopupGroup = (props: { title: string; count?: number }) => (
  <div className="slash-menu-group" role="presentation">
    <span>{props.title}</span>
    {props.count !== undefined && <span className="slash-menu-group-count">{props.count}</span>}
  </div>
);

export const ComposerPopupFooter = (props: { children?: ReactNode; canInsert: boolean }) => (
  <div className="slash-menu-footer">
    <span className="slash-menu-footer-lead">{props.children}</span>
    <span className="slash-menu-keys" aria-hidden="true">
      {/* With nothing to insert, Enter sends the message: no hint claims otherwise. */}
      {props.canInsert && <span><kbd>↑</kbd><kbd>↓</kbd>Move</span>}
      {props.canInsert && <span><kbd>Enter</kbd>Insert</span>}
      <span><kbd>Esc</kbd>Close</span>
    </span>
  </div>
);

export interface ComposerPopupRowEvents {
  index: number;
  active: boolean;
  onActivate: (index: number) => void;
  onHover: (index: number) => void;
}

type RowTone = "item" | "unavailable" | "fold";

// Forwards its ref: the kit Tooltip anchors on the row it wraps.
export const ComposerPopupRow = forwardRef<HTMLButtonElement, ComposerPopupRowEvents & ComponentPropsWithoutRef<"button"> & { tone?: RowTone }>(
  (props, ref) => {
    const { index, active, onActivate, onHover, tone = "item", children, ...rest } = props;
    return (
      <button
        {...rest}
        ref={ref}
        type="button"
        // The composer keeps the focus: arrows and Enter go through it.
        tabIndex={-1}
        role="option"
        aria-selected={active}
        aria-disabled={tone === "unavailable" || undefined}
        data-popup-index={index}
        className={["slash-menu-row", active ? "is-active" : "", tone === "item" ? "" : `is-${tone}`].filter(Boolean).join(" ")}
        onMouseDown={(event) => {
          event.preventDefault();
          onActivate(index);
        }}
        onMouseMove={() => {
          if (!active) {
            onHover(index);
          }
        }}
      >
        {children}
      </button>
    );
  }
);
ComposerPopupRow.displayName = "ComposerPopupRow";

interface ComposerPopupItemProps extends ComposerPopupRowEvents {
  icon: ReactNode;
  name: ReactNode;
  /** The description as drawn, and as plain text for the tooltip. */
  description: ReactNode;
  descriptionText: string;
  /** Why the item cannot be inserted. */
  unavailableReason?: string;
  tone?: RowTone;
  trailing?: ReactNode;
}

/** One item: its icon, its name, and a description cut to the row. The
 *  tooltip adds only what the row cannot show: a cut description, or why the
 *  item cannot be inserted. */
export const ComposerPopupItem = (props: ComposerPopupItemProps) => {
  const descriptionRef = useRef<HTMLSpanElement>(null);
  const { icon, name, description, descriptionText, unavailableReason, trailing, ...row } = props;
  const wantsTooltip = (): boolean => {
    const element = descriptionRef.current;
    return Boolean(unavailableReason) || Boolean(descriptionText && element && element.scrollWidth > element.clientWidth + 1);
  };
  return (
    <Tooltip>
      {/* A row that wants no tooltip stops the pointer before the kit tooltip
          sees it: a refused open would still switch the app's tooltips to
          opening without their delay. */}
      <TooltipTrigger asChild onPointerMove={(event) => {
        if (!wantsTooltip()) {
          event.preventDefault();
        }
      }}>
        <ComposerPopupRow {...row}>
          <span className="slash-menu-icon">{icon}</span>
          <span className="slash-menu-name">{name}</span>
          <span className="slash-menu-desc" ref={descriptionRef}>{description}</span>
          {trailing}
        </ComposerPopupRow>
      </TooltipTrigger>
      {/* Over the menu, which sits above popovers. */}
      <TooltipContent side="top" align="start" className="z-(--z-overlay)">{unavailableReason ?? descriptionText}</TooltipContent>
    </Tooltip>
  );
};

// The chat header stays visible above the menu.
const TOP_CLEARANCE = 52;

/** Places the menu over the whole composer card at its width (it lives in
 *  the text field's wrapper, which is narrower and below the card's own
 *  controls), and caps its height to the room above the card, so a composer
 *  in the middle of the window (New chat) never pushes it off the top. */
function useComposerPlacement(ref: RefObject<HTMLElement>): CSSProperties | undefined {
  const [placement, setPlacement] = useState<CSSProperties>();
  useLayoutEffect(() => {
    const anchor = ref.current?.offsetParent;
    const card = ref.current?.closest(".chat-composer-shell") ?? anchor;
    if (!anchor || !card) {
      return;
    }
    const measure = (): void => {
      const field = anchor.getBoundingClientRect();
      const box = card.getBoundingClientRect();
      setPlacement({
        "--slash-menu-lift": `${Math.round(field.top - box.top)}px`,
        "--slash-menu-inset-left": `${Math.round(field.left - box.left)}px`,
        "--slash-menu-inset-right": `${Math.round(box.right - field.right)}px`,
        // No floor: a tall terminal can leave little room, and a taller menu
        // would be cut off by the chat pane.
        "--slash-menu-room": `${Math.max(0, Math.floor(box.top - TOP_CLEARANCE))}px`
      } as CSSProperties);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(card);
    window.addEventListener("resize", measure);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [ref]);
  return placement;
}
