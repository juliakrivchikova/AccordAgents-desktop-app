import { ArrowRightIcon, ClockIcon } from "@phosphor-icons/react";
import type { ReactNode } from "react";
import { useDelayedFlag } from "@/components/ui/delayed";
import { sessionsMemberTitle } from "../../shared/mainSessionView";
import { useNav, usePhone } from "../app/nav";
import { useStore } from "../data/store";
import { Button, StopButton } from "../kit/button";
import { StatusLine } from "../kit/status";
import type { Chat } from "../protocol/chats";
import type { TurnName } from "../queue/entry";
import { sendNow, stopTurn } from "../queue/operations";
import type { Row } from "../view/rows";
import type { RowNote, Wait } from "../view/timeline";
import { useAct, useStopAnswer } from "./use-act";

const AT_END = "-my-2 last:-me-2";

/** A small act of a row, as words at the end of its line. */
const SmallAct = ({ label, disabled, onClick, children }: { label?: string; disabled?: boolean; onClick: () => void; children: ReactNode }): JSX.Element => (
  <Button variant="text" className="-my-2 shrink-0 text-note whitespace-nowrap last:-me-3" aria-label={label} disabled={disabled} onClick={onClick}>{children}</Button>
);

/** Whether a message of hers has been on its way for so long that it is said: most are taken at once. */
export const useIsLate = ({ sending }: Row): boolean => useDelayedFlag(sending?.status === "queued", sending?.failedAt ? 0 : undefined);

export const WaitingToSend = (): JSX.Element => <span className="flex items-center gap-1"><ClockIcon size={14} aria-hidden />Waiting to send</span>;

const UnsentLine = ({ turns, chat }: { turns: readonly TurnName[]; chat: Chat }): JSX.Element => {
  const { busy, act } = useAct();
  return (
    <div className="flex max-w-full flex-wrap items-center justify-end">
      <StatusLine><WaitingToSend /></StatusLine>
      {turns.length > 0 && <StopButton className={AT_END} disabled={busy} onClick={() => act(turns.flatMap((turn) => stopTurn(chat.id, turn)))} />}
    </div>
  );
};

/** Names in it that are no member's: it went to none of them. */
export const UnknownNames = ({ names }: { names: readonly string[] }): JSX.Element => (
  <>{names.map((name) => <p key={name} className="self-end text-note text-quiet">No member named @{name}.</p>)}</>
);

const wordsOf = ({ at, member }: Wait, isWaking: boolean): string => {
  if (at === "behind") return "Not taken yet";
  if (!member.homeMachineId) return "Waiting for your computer to start it…";
  return `${isWaking ? "Waking" : "Waiting for"} ${member.homeMachineName ?? "its machine"}…`;
};

const WaitLine = ({ wait, chat, isNamed }: { wait: Wait; chat: Chat; isNamed: boolean }): JSX.Element => {
  const { busy, act } = useAct();
  const { turn, at, member, now, pressed } = wait;
  const isWaking = useStore(usePhone().account.state, (account) => account?.machines.some(({ machineId, waking }) => waking && machineId === member.homeMachineId) ?? false);
  const isBehind = at === "behind";
  const name = chat.mainSessionParticipantId ? sessionsMemberTitle(member) : member.displayName;
  const isLocked = busy || pressed;
  const withdraw = (): void => void act(stopTurn(chat.id, turn));
  return (
    <div className="flex max-w-full flex-wrap items-center justify-end">
      <StatusLine>{!isBehind && isLocked ? "Stopping…" : wordsOf(wait, isWaking)}{isNamed && (isBehind ? ` by ${name}` : ` (${name})`)}</StatusLine>
      {now && <SmallAct disabled={isLocked} onClick={() => act(sendNow(chat.id, now.running, now.waiting))}>Send now</SmallAct>}
      {isBehind
        ? <SmallAct label={isNamed ? `Take back from ${name}` : undefined} disabled={isLocked} onClick={withdraw}>Take back</SmallAct>
        : <StopButton className={AT_END} aria-label={isNamed ? `Stop ${name}` : undefined} disabled={isLocked} onClick={withdraw} />}
    </div>
  );
};

/** Stop of a running answer, in a chat without a main session. There the composer, the tasks and the members have it. */
const StopAnswer = ({ row, chat }: { row: Row; chat: Chat }): JSX.Element => {
  const { isAsked, stop } = useStopAnswer(row, chat);
  return <StopButton className="-ms-2 -mb-3 self-start" disabled={isAsked} onClick={stop}>{isAsked ? "Stopping…" : "Stop"}</StopButton>;
};

interface UnderRowProps {
  row: Row;
  chat: Chat;
  note?: RowNote;
  /** Opens its thread. Absent where it has none. */
  onOpen?: () => void;
}

/** What stands under a message besides its words. */
export const UnderRow = ({ row, chat, note, onOpen }: UnderRowProps): JSX.Element => {
  const nav = useNav();
  const isClassic = !chat.mainSessionParticipantId;
  const isLate = useIsLate(row);
  const { unsent, waits, unknown, replies } = note ?? {};
  return (
    <>
      {row.sending?.status === "refused" && (
        <div className="self-end">
          <StatusLine tone="danger" action={{ label: "Send log", onClick: () => nav.show({ name: "send-log" }) }}>{`Not taken by your server: ${row.sending.lastError ?? "No reason was given."}`}</StatusLine>
        </div>
      )}
      {isLate && unsent && <UnsentLine turns={unsent} chat={chat} />}
      {unknown && <UnknownNames names={unknown} />}
      {waits?.map((wait) => <WaitLine key={wait.turn.runId} wait={wait} chat={chat} isNamed={wait.member.id !== chat.mainSessionParticipantId && (wait.at !== "behind" || (row.addressees?.length ?? 0) > 1)} />)}
      {isClassic && row.role === "participant" && row.status === "pending" && row.runId && !row.queued && <StopAnswer row={row} chat={chat} />}
      {onOpen && (replies ? (
        <Button variant="text" className="-ms-3 -mb-3 self-start text-note text-ui-link" onClick={onOpen}>{replies === 1 ? "1 reply" : `${replies} replies`}<ArrowRightIcon size={16} /></Button>
      ) : (
        // A tap on the message opens it, which a screen reader cannot see.
        <button type="button" className="sr-only" onClick={onOpen}>Open its thread</button>
      ))}
    </>
  );
};
