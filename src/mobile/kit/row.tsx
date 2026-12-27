import { CaretRightIcon, CheckIcon } from "@phosphor-icons/react";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

interface RowsProps {
  children: ReactNode;
  label?: string;
  /** Of people or things to be counted: each child is a `listitem`. */
  isList?: boolean;
}

/** Rows that belong together, in one frame with hairlines between them. */
export const Rows = ({ children, label, isList = false }: RowsProps): JSX.Element => (
  <div role={isList ? "list" : label ? "group" : undefined} aria-label={label} className="divide-y divide-ui-border-subtle overflow-clip rounded-ui-12 border border-ui-border bg-ui-panel">{children}</div>
);

/** What stands under the title of a row, an option, a command. */
export const Note = ({ children }: { children: ReactNode }): JSX.Element => <span className="mt-0.5 block text-note text-ui-text-2">{children}</span>;

interface RowProps {
  title: ReactNode;
  /** A line above the title: what the value below it is. */
  caption?: ReactNode;
  /** Under the title. */
  note?: ReactNode;
  /** An icon or a mark before the text. */
  start?: ReactNode;
  /** Beside the title at its end: a value, a time. Goes under it where the screen is narrow. */
  value?: ReactNode;
  /** One of a list that closes on the tap: the chosen one is tinted and has a check. */
  selected?: boolean;
  /** Tapping the row. It gets a chevron unless it is a choice, or a button stands there. */
  onClick?: () => void;
  /** A button of its own at the end of the row, outside the row's own tap. Goes below where it leaves the text no room. */
  action?: ReactNode;
  disabled?: boolean;
}

export const Row = ({ title, caption, note, start, value, selected, onClick, action, disabled }: RowProps): JSX.Element => {
  const content = (
    <>
      {start && <span className="grid min-w-5 shrink-0 place-items-center">{start}</span>}
      <span className="min-w-0 flex-1">
        {caption && <span className="block text-caption text-quiet">{caption}</span>}
        <span className="flex justify-between gap-x-3 narrow:flex-col">
          <span dir="auto" className="min-w-0 text-row">{title}</span>
          {value && <span className="shrink-0 text-body text-ui-text-2 narrow:shrink">{value}</span>}
        </span>
        {note && <Note>{note}</Note>}
      </span>
      {selected && <CheckIcon size={20} aria-hidden className="shrink-0" />}
      {onClick && selected === undefined && !action && <CaretRightIcon size={16} aria-hidden className="shrink-0 text-ui-text-2" />}
    </>
  );
  const look = cn("flex min-h-11 min-w-0 grow basis-[min(11.5rem,80%)] items-center gap-3 p-3 text-start", selected && "bg-ui-select text-ui-select-fg");
  return (
    <div className="flex flex-wrap items-center justify-end">
      {onClick
        ? <button type="button" disabled={disabled} aria-pressed={selected} onClick={onClick} className={cn(look, "active:bg-ui-row-active disabled:text-ui-text-2")}>{content}</button>
        : <div className={look}>{content}</div>}
      {action && <div className="shrink-0 pe-1">{action}</div>}
    </div>
  );
};
