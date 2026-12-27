import { FoldCaret } from "@/components/ui/fold";
import { Elapsed, WaitingForYou, Working } from "../chat/message-head";
import { MemberWay } from "../chat/message-text";
import type { TurnHead as Head } from "../view/session-items";
import type { LinkedMember } from "../view/sessions";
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

/** Whose message a turn of the main session handles. */
export const HandledFrom = ({ members, isRunning, chatId }: { members: readonly LinkedMember[]; isRunning: boolean; chatId: string }): JSX.Element => (
  <div className="-mt-2 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-caption text-quiet">
    <span>{isRunning ? "Handling" : "Handled"} {members.length === 1 ? "message" : "messages"} from</span>
    {members.map((member) => <MemberWay key={member.id} member={member} chatId={chatId} />)}
  </div>
);
