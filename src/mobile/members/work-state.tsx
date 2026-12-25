import { sessionsCompactDuration } from "../../shared/mainSessionView";
import { Elapsed } from "../chat/message-head";
import { useAct } from "../chat/use-act";
import { Button } from "../kit/button";
import { Dot, type Tone } from "../kit/marks";
import { stopsOf } from "../sessions/use-stop";
import type { MemberStop, SessionRow, WorkStatus } from "../view/members";

/** A dot only while the state matters: it works, or waits. */
const DOTS: Partial<Record<WorkStatus, Tone>> = { running: "accent", waiting: "warning" };

/** What a member does now, in words, on one line: whom it waits for changes while she looks, and nothing may move with it. */
export const WorkState = ({ status, state }: { status: WorkStatus; state: string }): JSX.Element => {
  const tone = DOTS[status];
  return (
    <span className="flex max-w-full min-w-0 items-baseline gap-1.5 text-note text-ui-text-2">
      {tone && <span className="flex h-lh shrink-0 items-center self-start"><Dot tone={tone} /></span>}
      <span dir="auto" className="min-w-0 truncate">{state}</span>
    </span>
  );
};

/** How long it worked, or works: then it counts. */
export const WorkTime = ({ time }: { time: NonNullable<SessionRow["time"]> }): JSX.Element =>
  "ms" in time ? <>{sessionsCompactDuration(time.ms)}</> : <Elapsed since={time.since} write={sessionsCompactDuration} />;

interface StopMemberProps {
  chatId: string;
  memberId: string;
  name: string;
  stop: MemberStop;
}

/** Stops all a member does, and is busy until it has ended. */
export const StopMember = ({ chatId, memberId, name, stop }: StopMemberProps): JSX.Element => {
  const { busy, act } = useAct();
  return <Button variant="text" busy={busy || stop.sent} aria-label={`Stop ${name}`} onClick={() => act(stopsOf(chatId, memberId, stop))}>Stop</Button>;
};
