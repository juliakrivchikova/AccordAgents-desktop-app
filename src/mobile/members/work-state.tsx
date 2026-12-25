import { Elapsed } from "../chat/message-head";
import { useAct } from "../chat/use-act";
import { StopButton } from "../kit/button";
import { Dot, type Tone } from "../kit/marks";
import { stopsOf } from "../sessions/use-stop";
import type { MemberStop, SessionRow, WorkStatus } from "../view/members";
import { lengthOf } from "../view/time";

/** A dot only while the state matters: it works, or waits. */
const DOTS: Partial<Record<WorkStatus, Tone>> = { running: "accent", waiting: "warning" };

interface WorkStateProps {
  status: WorkStatus;
  state: string;
  /** How long it worked, or works: then it counts. */
  time?: SessionRow["time"];
}

/** What a member does now, in words, on one line: whom it waits for changes while she looks, and nothing may move with it. */
export const WorkState = ({ status, state, time }: WorkStateProps): JSX.Element => {
  const tone = DOTS[status];
  return (
    <span className="flex max-w-full min-w-0 items-baseline gap-1.5 text-note text-ui-text-2">
      {tone && <span className="flex h-lh shrink-0 items-center self-start"><Dot tone={tone} /></span>}
      <span dir="auto" className="min-w-0 truncate">{state}</span>
      {time && <span className="shrink-0 tabular-nums">{"ms" in time ? lengthOf(time.ms) : <Elapsed since={time.since} />}</span>}
    </span>
  );
};

interface StopMemberProps {
  chatId: string;
  memberId: string;
  name: string;
  stop: MemberStop;
}

/** Stops all a member does, and is busy until it has ended. */
export const StopMember = ({ chatId, memberId, name, stop }: StopMemberProps): JSX.Element => {
  const { busy, act } = useAct();
  return <StopButton busy={busy || stop.sent} aria-label={`Stop ${name}`} onClick={() => act(stopsOf(chatId, memberId, stop))} />;
};
