import type { Icon } from "@phosphor-icons/react";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import { Disclosure } from "./disclosure";

interface RecordProps {
  icon: ReactNode;
  title: ReactNode;
  /** How it ended, at the end of the line. */
  outcome?: { icon?: Icon; text: string; tone: "quiet" | "success" | "danger" };
  open: boolean;
  onToggle: () => void;
  /** What it opens to, in place. Without it the line only says that it was. */
  children?: ReactNode;
}

const INKS = { quiet: "text-ui-text-2", success: "text-ui-success", danger: "text-ui-danger" };

/** Something that is over, as one line at its place in the chat: an alert, an Accord, a request. */
export const Record = ({ icon, title, outcome, open, onToggle, children }: RecordProps): JSX.Element => {
  const { icon: Mark, text, tone = "quiet" } = outcome ?? {};
  const line = (
    <>
      <span className="grid size-5 shrink-0 place-items-center">{icon}</span>
      <span className={cn("flex min-w-0 flex-1 items-center gap-x-2 narrow:block", open && "flex-wrap")}>
        <span dir="auto" className={cn("block", open ? "max-w-full grow wrap-anywhere" : "min-w-0 flex-1 truncate")}>{title}</span>
        {text && <span className={cn("flex max-w-3/5 shrink-0 items-center gap-1.5 font-normal narrow:max-w-none", INKS[tone])}>{Mark && <Mark size={16} aria-hidden className="shrink-0" />}{text}</span>}
      </span>
    </>
  );
  return (
    <div className="overflow-clip rounded-ui-8 border border-ui-border">
      {children
        ? <Disclosure still label={line} open={open} onToggle={onToggle} className="px-2.5 py-2 text-ui-text"><div className="border-t border-ui-border p-3">{children}</div></Disclosure>
        : <div className="flex min-h-11 items-center gap-2 px-2.5 py-2 text-label">{line}</div>}
    </div>
  );
};
