import { FoldCaret } from "@/components/ui/fold";
import { Elapsed, WaitingForYou, Working } from "../chat/message-head";
import type { TurnHead as Head } from "../view/session-items";
import { lengthOf } from "../view/time";

interface TurnHeadProps {
  head: Head;
  /** Of a finished turn that gave tasks: they are folded under its time. */
  fold?: { open: boolean; onToggle: () => void };
}

/** How long a turn works or has worked, or what holds it up. */
export const TurnHead = ({ head, fold }: TurnHeadProps): JSX.Element => {
  switch (head.is) {
    case "working":
      return <Working>Working for <Elapsed since={head.since} /></Working>;
    case "said":
      return <Working>{head.words}{head.since && <span className="text-quiet"> <Elapsed since={head.since} /></span>}</Working>;
    case "waiting":
      return <WaitingForYou />;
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
