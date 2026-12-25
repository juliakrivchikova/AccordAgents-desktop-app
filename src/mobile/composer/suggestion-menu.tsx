import { Fragment, useEffect, useRef } from "react";
import { Delayed } from "@/components/ui/delayed";
import { cn } from "@/lib/utils";
import { ProviderMark } from "../kit/marks";
import { StatusLine } from "../kit/status";
import type { Suggestion } from "./suggestions";

interface SuggestionMenuProps {
  id: string;
  suggestions: readonly Suggestion[];
  /** Which of them the keys stand on. */
  index: number;
  /** Why there is none yet. */
  notice?: "asking" | "unreachable";
  onPick: (suggestion: Suggestion) => void;
}

export const optionId = (menuId: string, index: number): string => `${menuId}-${index}`;

/** Lies directly above the field, which keeps the keyboard. */
export const SuggestionMenu = ({ id, suggestions, index, notice, onPick }: SuggestionMenuProps): JSX.Element => {
  const active = useRef<HTMLButtonElement>(null);
  useEffect(() => { active.current?.scrollIntoView({ block: "nearest" }); }, [index, suggestions]);
  const menu = (
    <div className="phone-menu absolute inset-x-0 bottom-full z-1 mb-1 max-h-[50cqh] origin-bottom touch-pan-y overflow-y-auto overscroll-contain rounded-ui-12 bg-ui-elevated p-1 shadow-ui-md">
      {notice ? (
        <div className="p-2">{notice === "asking" ? <StatusLine mark="busy">Asking the desktop</StatusLine> : <StatusLine>Commands need the desktop.</StatusLine>}</div>
      ) : (
        <div role="listbox" id={id} aria-label="Suggestions">
          {suggestions.map((suggestion, position) => (
            <Fragment key={`${suggestion.group} ${suggestion.id}`}>
              {suggestion.group !== suggestions[position - 1]?.group && <div className="p-2 text-caption text-quiet">{suggestion.group}</div>}
              <button ref={position === index ? active : undefined} type="button" role="option" id={optionId(id, position)} aria-selected={position === index} tabIndex={-1} onClick={() => onPick(suggestion)}
                className={cn("flex min-h-11 w-full items-center gap-3 rounded-ui-8 p-2 text-start active:bg-ui-row-active", position === index && "bg-ui-select text-ui-select-fg")}>
                {suggestion.member && <ProviderMark provider={suggestion.member.kind} size={20} />}
                <span className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-3">
                  <span className="max-w-full text-row wrap-anywhere">{suggestion.title}</span>
                  <span className={cn("line-clamp-2 text-note", position !== index && "text-ui-text-2")}>{suggestion.note}</span>
                </span>
              </button>
            </Fragment>
          ))}
        </div>
      )}
    </div>
  );
  return notice === "asking" ? <Delayed>{menu}</Delayed> : menu;
};
