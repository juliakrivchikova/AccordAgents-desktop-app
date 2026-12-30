import {
  forwardRef, useEffect, useLayoutEffect, useRef, useState,
  type ComponentPropsWithoutRef, type CSSProperties, type ReactNode, type RefObject
} from "react";

import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { t, tc, useLocale } from "@/renderer/lib/i18n";

/**
 * The popup every trigger of a composer opens ("/", "#", "@"): one column the
 * composer's width, titled groups, 28px rows and the keys in its footer
 * (variant A of docs/design/slash-menu, the User's choice, 2026-11-26).
 */
export const ComposerPopup = (props: { children: ReactNode }) => {
  const rootRef = useRef<HTMLDivElement>(null);
  const placement = useComposerPlacement(rootRef);
  return <div ref={rootRef} className="slash-menu" data-tight={placement?.tight || undefined} style={placement?.style}>{props.children}</div>;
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
  useLocale();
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
    <div ref={listRef} className="slash-menu-list" role="listbox" aria-label={t(props.label)}>
      {props.children(onHover)}
    </div>
  );
};

export const ComposerPopupGroup = (props: { title: string; count?: number }) => {
  useLocale();
  return (
    <div className="slash-menu-group" role="presentation">
      <span>{t(props.title)}</span>
      {props.count !== undefined && <span className="slash-menu-group-count">{props.count}</span>}
    </div>
  );
};

export const ComposerPopupFooter = (props: { children?: ReactNode; canInsert: boolean }) => {
  useLocale();
  return (
    <div className={props.children === undefined ? "slash-menu-footer is-keys-only" : "slash-menu-footer"}>
      <span className="slash-menu-footer-lead">{props.children}</span>
      <span className="slash-menu-keys" aria-hidden="true">
        {/* With nothing to insert, Enter sends the message: no hint claims otherwise. */}
        {props.canInsert && <span><kbd>↑</kbd><kbd>↓</kbd>{tc("popup_key", "Move")}</span>}
        {props.canInsert && <span><kbd>Enter</kbd>{t("Insert")}</span>}
        <span><kbd>Esc</kbd>{t("Close")}</span>
      </span>
    </div>
  );
};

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
  /** The name and the description as drawn, and as plain text for the tooltip. */
  name: ReactNode;
  nameText: string;
  description: ReactNode;
  descriptionText: string;
  /** Why the item cannot be inserted. */
  unavailableReason?: string;
  tone?: RowTone;
  trailing?: ReactNode;
}

const isCut = (element: HTMLElement | null): boolean => Boolean(element && element.scrollWidth > element.clientWidth + 1);

/** One item: its icon, its name, and a description cut to the row. The
 *  tooltip adds only what the row cannot show: a cut name or description, or
 *  why the item cannot be inserted. */
export const ComposerPopupItem = (props: ComposerPopupItemProps) => {
  const nameRef = useRef<HTMLSpanElement>(null);
  const descriptionRef = useRef<HTMLSpanElement>(null);
  const [cut, setCut] = useState({ name: false, description: false });
  const { icon, name, nameText, description, descriptionText, unavailableReason, trailing, ...row } = props;
  const detail = unavailableReason ?? (cut.description ? descriptionText : undefined);
  return (
    <Tooltip>
      {/* A row that wants no tooltip stops the pointer before the kit tooltip
          sees it: a refused open would still switch the app's tooltips to
          opening without their delay. */}
      <TooltipTrigger asChild onPointerMove={(event) => {
        const next = { name: isCut(nameRef.current), description: isCut(descriptionRef.current) };
        if (next.name !== cut.name || next.description !== cut.description) setCut(next);
        if (!unavailableReason && !next.name && !next.description) {
          event.preventDefault();
        }
      }}>
        <ComposerPopupRow {...row}>
          <span className="slash-menu-icon">{icon}</span>
          <span className="slash-menu-name" ref={nameRef}>{name}</span>
          <span className="slash-menu-desc" ref={descriptionRef}>{description}</span>
          {trailing}
        </ComposerPopupRow>
      </TooltipTrigger>
      {/* Over the menu, which sits above popovers. */}
      <TooltipContent side="top" align="start" className="z-(--z-overlay) flex-col items-start">
        {cut.name && <span>{nameText}</span>}
        {detail && !(cut.name && detail === nameText) && <span>{detail}</span>}
      </TooltipContent>
    </Tooltip>
  );
};

// The chat header stays visible above the menu.
const TOP_CLEARANCE = 52;
/** The least room (slash-menu.css) for a group's title, one row and the footer: with less, only rows are shown. */
const ROW_WITH_FRAME = 96;

interface ComposerPlacement {
  style: CSSProperties;
  tight: boolean;
}

/** Places the menu over the whole composer card at its width (it lives in
 *  the text field's wrapper, which is narrower and below the card's own
 *  controls), and caps its height to the room above the card, so a composer
 *  in the middle of the window (New chat) never pushes it off the top. */
function useComposerPlacement(ref: RefObject<HTMLElement>): ComposerPlacement | undefined {
  const [placement, setPlacement] = useState<ComposerPlacement>();
  useLayoutEffect(() => {
    const anchor = ref.current?.offsetParent;
    const card = ref.current?.closest(".chat-composer-shell") ?? anchor;
    if (!anchor || !card) {
      return;
    }
    const measure = (): void => {
      const field = anchor.getBoundingClientRect();
      const box = card.getBoundingClientRect();
      // No floor: a tall terminal can leave little room, and a taller menu
      // would be cut off by the chat pane.
      const room = Math.max(0, Math.floor(box.top - TOP_CLEARANCE));
      const style = {
        "--slash-menu-lift": `${Math.round(field.top - box.top)}px`,
        "--slash-menu-inset-left": `${Math.round(field.left - box.left)}px`,
        "--slash-menu-inset-right": `${Math.round(box.right - field.right)}px`,
        "--slash-menu-room": `${room}px`
      } as CSSProperties;
      setPlacement({ style, tight: room < ROW_WITH_FRAME });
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
