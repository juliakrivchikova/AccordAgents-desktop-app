import type { Icon } from "@phosphor-icons/react";
import type { ReactNode } from "react";
import { Delayed } from "@/components/ui/delayed";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";
import { Dot, type Tone } from "./marks";

/** A first read shows nothing for so long: most end within it. */
export const FIRST_LOAD_DELAY_MS = 350;

/** A read of which nobody knows yet what it brings. Where the shape is known, draw kit Skeletons in a <Delayed>. */
export const Loading = ({ label }: { label: ReactNode }): JSX.Element => (
  <Delayed delayMs={FIRST_LOAD_DELAY_MS}>
    <div role="status" className="m-auto flex items-center gap-2 p-6 text-note text-ui-text-2"><Spinner />{label}</div>
  </Delayed>
);

interface EmptyProps {
  icon?: Icon;
  title: string;
  note?: ReactNode;
  /** The one next step. */
  action?: ReactNode;
}

/** Nothing here, after a read that succeeded; or a read that failed and left nothing to show, with its reason and Try again. */
export const Empty = ({ icon: Icon, title, note, action }: EmptyProps): JSX.Element => (
  <div className="m-auto flex flex-col items-center gap-3 px-6 py-10 text-center">
    {Icon && <Icon size={32} aria-hidden className="text-ui-link" />}
    <h2 className="text-heading">{title}</h2>
    {note && <p className="text-note text-ui-text-2">{note}</p>}
    {action}
  </div>
);

const INKS: Record<Tone, string> = {
  quiet: "text-ui-text-2",
  accent: "text-ui-link",
  success: "text-ui-success",
  warning: "text-ui-warning",
  danger: "text-ui-danger"
};

interface StatusLineProps {
  tone?: Tone;
  /** Before the words: a dot of the tone, or a mark that something runs. */
  mark?: "dot" | "busy";
  children: ReactNode;
  /** The way out of it, as words at the end. */
  action?: { label: string; onClick: () => void };
}

/** One line that says how a thing stands, beside the thing it is about. */
export const StatusLine = ({ tone = "quiet", mark, children, action }: StatusLineProps): JSX.Element => (
  <div role={tone === "danger" ? "alert" : "status"} className={cn("flex items-center gap-2 text-note", INKS[tone])}>
    {mark === "dot" && <Dot tone={tone} />}
    {mark === "busy" && <Spinner />}
    <span className="min-w-0">{children}</span>
    {action && (
      // A finger's height without the line growing to it.
      <button type="button" onClick={action.onClick} className="relative shrink-0 font-medium text-ui-link active:opacity-60 after:absolute after:-inset-x-2 after:-inset-y-3">{action.label}</button>
    )}
  </div>
);
