import { useState, type ReactNode } from "react";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { t, useLocale } from "../../lib/i18n";

export interface SearchPickerOption {
  value: string;
  label: string;
  /** A second, quieter line (a path). */
  detail?: string;
}

/** Which options a search shows: those whose label or detail holds it. */
export function searchPickerMatches(options: readonly SearchPickerOption[], query: string): SearchPickerOption[] {
  const wanted = query.trim().toLowerCase();
  return wanted ? options.filter((option) => `${option.label}\n${option.detail ?? ""}`.toLowerCase().includes(wanted)) : [...options];
}

/**
 * Picks one of many options by typing part of its name: the trigger opens a
 * list with a search field on top, and a pick closes it. For lists too long
 * for a menu (every project on this computer).
 */
export function SearchPicker(props: {
  options: readonly SearchPickerOption[];
  trigger: ReactNode;
  triggerClassName?: string;
  placeholder: string;
  /** What the list says when nothing matches. */
  empty: string;
  disabled?: boolean;
  testId?: string;
  onPick: (value: string) => void;
}): JSX.Element {
  useLocale();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const shown = searchPickerMatches(props.options, query);
  const toggle = (next: boolean): void => { setOpen(next); if (!next) setQuery(""); };
  const placeholder = t(props.placeholder);
  const empty = t(props.empty);
  return (
    <Popover open={open} onOpenChange={toggle}>
      <PopoverTrigger asChild disabled={props.disabled}>
        <button type="button" className={props.triggerClassName} data-testid={props.testId}>{props.trigger}</button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-80 gap-1 p-1.5" data-testid={props.testId ? `${props.testId}-list` : undefined}>
        <Input autoFocus value={query} placeholder={placeholder} aria-label={placeholder} className="h-8"
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => { if (event.key === "Enter" && shown[0]) { event.preventDefault(); props.onPick(shown[0].value); toggle(false); } }} />
        <div className="flex max-h-64 flex-col overflow-y-auto" role="listbox" aria-label={placeholder}>
          {shown.length ? shown.map((option) => (
            <button key={option.value} type="button" role="option" aria-selected={false}
              className="flex w-full flex-col items-start rounded-ui-8 px-2 py-1.5 text-left transition-colors duration-120 ease-ui-out hover:bg-ui-row-hover focus-visible:bg-ui-row-hover focus-visible:outline-none"
              onClick={() => { props.onPick(option.value); toggle(false); }}>
              <span className="max-w-full truncate text-ui-13 text-ui-text">{t(option.label)}</span>
              {option.detail ? <span className="max-w-full truncate text-ui-12 text-ui-text-3">{option.detail}</span> : null}
            </button>
          )) : <div className="px-2 py-1.5 text-ui-12 text-ui-text-3">{empty}</div>}
        </div>
      </PopoverContent>
    </Popover>
  );
}
