import type { ReactNode } from "react";
import { FoldCaret } from "@/components/ui/fold";
import { Spinner } from "@/components/ui/spinner";
import { Dot } from "../kit/marks";
import { useNow } from "../kit/now";
import type { TurnHead as Head } from "../view/session-items";
import { lengthOf } from "../view/time";

/** A time that runs. A reader is not told of every second. */
export const Elapsed = ({ since }: { since: string }): JSX.Element => (
  <span aria-live="off" className="whitespace-nowrap tabular-nums">{lengthOf(useNow(1000) - Date.parse(since))}</span>
);

const Running = ({ children }: { children: ReactNode }): JSX.Element => (
  <span className="flex min-w-0 items-center gap-2 text-ui-link"><Spinner size={14} className="shrink-0" /><span className="min-w-0">{children}</span></span>
);

interface TurnHeadProps {
  head: Head;
  /** Of a finished turn that gave tasks: they are folded under its time. */
  fold?: { open: boolean; onToggle: () => void };
}

/** How long a turn works or has worked, or what holds it up. */
export const TurnHead = ({ head, fold }: TurnHeadProps): JSX.Element => {
  switch (head.is) {
    case "working":
      return <Running>Working for <Elapsed since={head.since} /></Running>;
    case "said":
      return <Running>{head.words}{head.since && <span className="text-quiet"> <Elapsed since={head.since} /></span>}</Running>;
    case "waiting":
      return <span className="flex items-center gap-2 text-ui-warning"><Dot tone="warning" />Waiting for you</span>;
    case "worked": {
      const words = head.ms === undefined ? "Worked" : `Worked for ${lengthOf(head.ms)}`;
      if (!fold) return <span className="tabular-nums">{words}</span>;
      return (
        // A finger's height without the line growing to it.
        <button type="button" aria-expanded={fold.open} onClick={fold.onToggle}
          className="relative flex items-center gap-1.5 text-start font-medium tabular-nums active:opacity-60 after:absolute after:-inset-x-2 after:-inset-y-3.5">
          {words}<FoldCaret size={14} />
        </button>
      );
    }
  }
};
