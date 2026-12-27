import { Fragment, useEffect, useLayoutEffect, useRef, type RefObject } from "react";
import { Delayed } from "@/components/ui/delayed";
import { cn } from "@/lib/utils";
import { StatusLine } from "../kit/status";
import { Avatar } from "../members/avatar";
import type { Suggestion } from "./suggestions";

const GAP_PX = 4;
/** Two of its lines. */
const LEAST_PX = 88;

interface SuggestionMenuProps {
  id: string;
  /** The chat its members are in. */
  chatId?: string;
  /** The letters it answers. */
  query: string;
  suggestions: readonly Suggestion[];
  /** Which of them the keys stand on. */
  index: number;
  /** Why there is none yet. */
  notice?: "asking" | "unreachable";
  onPick: (suggestion: Suggestion) => void;
}

export const optionId = (menuId: string, index: number): string => `${menuId}-${index}`;

/** Keeps it in the room over its field: up to the head of the screen, and over that where too little would be left. */
const useRoom = (menu: RefObject<HTMLElement>): void => {
  useLayoutEffect(() => {
    const field = menu.current!.parentElement!;
    const screen = field.closest("section")!;
    const head = screen.querySelector("header")!;
    const fit = (): void => {
      const top = field.getBoundingClientRect().top - GAP_PX;
      const underHead = top - head.getBoundingClientRect().bottom;
      menu.current!.style.maxHeight = `min(50cqh, ${underHead >= LEAST_PX ? underHead : top - screen.getBoundingClientRect().top}px)`;
    };
    fit();
    // Her words grow, the keyboard comes.
    const sizes = new ResizeObserver(fit);
    for (const part of [field, screen, head]) sizes.observe(part);
    return () => sizes.disconnect();
  }, [menu]);
};

/** Lies directly above the field, which keeps the keyboard. */
const Menu = ({ id, chatId, query, suggestions, index, notice, onPick }: SuggestionMenuProps): JSX.Element => {
  const menu = useRef<HTMLDivElement>(null);
  const active = useRef<HTMLButtonElement>(null);
  useRoom(menu);
  // Only then: an answer that comes meanwhile does not take her back from where she has scrolled.
  useEffect(() => { active.current?.scrollIntoView({ block: "nearest" }); }, [index, query]);
  return (
    <div ref={menu} style={{ marginBottom: GAP_PX }}
      className="phone-menu absolute inset-x-0 bottom-full z-1 origin-bottom touch-pan-y overflow-y-auto overscroll-contain rounded-ui-12 bg-ui-elevated p-1 shadow-ui-md">
      {notice ? (
        <div className="p-2">{notice === "asking" ? <StatusLine mark="busy">Asking the desktop</StatusLine> : <StatusLine>Commands need the desktop.</StatusLine>}</div>
      ) : (
        <div role="listbox" id={id} aria-label="Suggestions">
          {suggestions.map((suggestion, position) => (
            <Fragment key={`${suggestion.group} ${suggestion.id}`}>
              {suggestion.group !== suggestions[position - 1]?.group && <div className="p-2 text-caption text-quiet">{suggestion.group}</div>}
              <button ref={position === index ? active : undefined} type="button" role="option" id={optionId(id, position)} aria-selected={position === index} tabIndex={-1} onClick={() => onPick(suggestion)}
                className={cn("flex min-h-11 w-full items-center gap-3 rounded-ui-8 p-2 text-start active:bg-ui-row-active", position === index && "bg-ui-select text-ui-select-fg")}>
                {suggestion.member && <Avatar chatId={chatId} member={suggestion.member} className="size-6 text-small" />}
                <span className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-3">
                  <span className="max-w-full text-row wrap-anywhere">{suggestion.title}</span>
                  <span className={cn("line-clamp-2 text-note short:line-clamp-1", position !== index && "text-ui-text-2")}>{suggestion.note}</span>
                </span>
              </button>
            </Fragment>
          ))}
        </div>
      )}
    </div>
  );
};

export const SuggestionMenu = (props: SuggestionMenuProps): JSX.Element =>
  props.notice === "asking" ? <Delayed><Menu {...props} /></Delayed> : <Menu {...props} />;
