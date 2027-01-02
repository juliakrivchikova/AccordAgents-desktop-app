import { CheckIcon } from "@phosphor-icons/react";
import { createContext, useContext, type ReactNode } from "react";
import { cn } from "@/lib/utils";
import { Note } from "./row";

const ManyContext = createContext(false);

interface OptionsProps {
  /** The question they answer. */
  label: string;
  /** More than one can be chosen: checkboxes instead of radios. */
  many?: boolean;
  /** Options with narrow pictures stand two in a row; any other part keeps a row of its own. */
  pairs?: boolean;
  children: ReactNode;
}

/** The answers of a form. Choosing sends nothing. Pick from a list that closes on the tap with `Row selected`. */
export const Options = ({ label, many = false, pairs = false, children }: OptionsProps): JSX.Element => (
  <div role={many ? "group" : "radiogroup"} aria-label={label} className={cn("-mx-1.5 grid grid-cols-1 gap-0.5", pairs && "grid-cols-2 items-start *:not-data-picture:col-span-full")}>
    <ManyContext.Provider value={many}>{children}</ManyContext.Provider>
  </div>
);

interface OptionProps {
  title: ReactNode;
  /** A word after the title: "Recommended". */
  badge?: string;
  note?: ReactNode;
  /** What it looks like, over its words: it opens by itself, the words choose. */
  picture?: ReactNode;
  checked: boolean;
  /** Without it the option only shows what there was to choose from. */
  onSelect?: () => void;
  disabled?: boolean;
}

export const Option = ({ title, badge, note, picture, checked, onSelect, disabled }: OptionProps): JSX.Element => {
  const many = useContext(ManyContext);
  const words = (
    <button type="button" role={many ? "checkbox" : "radio"} aria-checked={checked} disabled={disabled || !onSelect} onClick={onSelect}
      className={cn("flex min-h-11 w-full gap-2.5 rounded-ui-8 px-2 py-2.5 text-start active:bg-ui-row-active", onSelect && "disabled:text-ui-text-2", checked && !picture && "bg-ui-select")}>
      <span aria-hidden className="flex h-[1lh] shrink-0 items-center text-row">
        <span className={cn(
          "grid size-4.5 place-items-center border border-ui-text-3 bg-ui-bg",
          many ? "rounded-ui-4" : "rounded-full",
          checked && (many ? "border-ui-primary bg-ui-primary text-ui-primary-fg" : "border-5 border-ui-primary bg-ui-primary-fg")
        )}>
          {many && checked && <CheckIcon size={14} weight="bold" />}
        </span>
      </span>
      <span className="min-w-0 flex-1">
        <span dir="auto" className={cn("text-row", badge && "mr-2")}>{title}</span>
        {badge && <span className="inline-block text-caption font-medium text-ui-link">{badge}</span>}
        {note && <Note>{note}</Note>}
      </span>
    </button>
  );
  return picture ? <div data-picture="" className={cn("min-w-0 rounded-ui-8", checked && "bg-ui-select")}><div className="px-2 pt-2">{picture}</div>{words}</div> : words;
};

interface SwitchProps {
  title: ReactNode;
  note?: ReactNode;
  on: boolean;
  onChange: (on: boolean) => void;
  disabled?: boolean;
}

/** On or off at once, with nothing to submit. */
export const Switch = ({ title, note, on, onChange, disabled }: SwitchProps): JSX.Element => (
  <button type="button" role="switch" aria-checked={on} disabled={disabled} onClick={() => onChange(!on)}
    className="flex min-h-11 w-full items-center gap-3 p-3 text-start active:bg-ui-row-active disabled:text-ui-text-2">
    <span className="min-w-0 flex-1">
      <span className="block text-row">{title}</span>
      {note && <Note>{note}</Note>}
    </span>
    <span aria-hidden className={cn("flex h-6 w-10 shrink-0 rounded-full p-0.5", on ? "justify-end bg-ui-primary" : "bg-ui-muted")}>
      <span className="phone-knob size-5 rounded-full" />
    </span>
  </button>
);
