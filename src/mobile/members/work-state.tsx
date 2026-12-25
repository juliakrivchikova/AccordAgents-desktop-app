import { sessionsCompactDuration } from "../../shared/mainSessionView";
import { usePhone } from "../app/nav";
import { Button } from "../kit/button";
import { Dot, type Tone } from "../kit/marks";
import { useNow } from "../kit/now";
import { failureOf } from "../protocol/failures";
import { stopRequest, stopTurn } from "../queue/operations";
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
  "ms" in time ? <>{sessionsCompactDuration(time.ms)}</> : <Counting since={time.since} />;

const Counting = ({ since }: { since: string }): JSX.Element => <span className="tabular-nums">{sessionsCompactDuration(useNow(1000) - Date.parse(since))}</span>;

interface StopMemberProps {
  chatId: string;
  memberId: string;
  name: string;
  stop: MemberStop;
}

/** Stops all a member does, and is busy until it has ended. */
export const StopMember = ({ chatId, memberId, name, stop }: StopMemberProps): JSX.Element => {
  const { queue, sendLog } = usePhone();
  const onStop = (): void => {
    const entries = [
      ...stop.turns.flatMap((turn) => stopTurn(chatId, { ...turn, memberStop: true })),
      ...stop.requests.flatMap((requestMessageId) => stopRequest(chatId, requestMessageId, memberId))
    ];
    queue.add(entries).catch((error: unknown) => entries.forEach((entry) => sendLog.note(entry, failureOf(error))));
  };
  return <Button variant="text" busy={stop.sent} aria-label={`Stop ${name}`} onClick={onStop}>Stop</Button>;
};
