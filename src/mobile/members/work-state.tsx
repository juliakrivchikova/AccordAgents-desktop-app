import { useEffect, useState } from "react";
import { sessionsCompactDuration, type SessionsWorkStatus } from "../../shared/mainSessionView";
import { usePhone } from "../app/nav";
import { Button } from "../kit/button";
import { Dot, type Tone } from "../kit/marks";
import { failureOf } from "../protocol/failures";
import { stopRequest, stopTurn } from "../queue/operations";
import type { MemberStop, SessionRow } from "../view/members";

/** A dot only while the state matters: it works, or waits. */
const DOTS: Partial<Record<SessionsWorkStatus, Tone>> = { running: "accent", waiting: "warning" };

/** What a member does now, in words. */
export const WorkState = ({ status, state }: { status: SessionsWorkStatus; state: string }): JSX.Element => {
  const tone = DOTS[status];
  return <span className="text-note text-ui-text-2">{tone && <span className="me-1.5"><Dot tone={tone} /></span>}{state}</span>;
};

/** How long it worked, or works: then it counts. */
export const WorkTime = ({ time }: { time: NonNullable<SessionRow["time"]> }): JSX.Element =>
  "ms" in time ? <>{sessionsCompactDuration(time.ms)}</> : <Counting since={time.since} />;

const Counting = ({ since }: { since: string }): JSX.Element => {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, []);
  return <span className="tabular-nums">{sessionsCompactDuration(now - Date.parse(since))}</span>;
};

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
