import { ArrowRightIcon } from "@phosphor-icons/react";
import type { ReactNode } from "react";
import { sessionsMemberTitle } from "../../shared/mainSessionView";
import { useNav } from "../app/nav";
import { Button } from "../kit/button";
import { StatusLine } from "../kit/status";
import type { Chat } from "../protocol/chats";
import { sendNow, stopTurn, turnOf } from "../queue/operations";
import type { Row } from "../view/rows";
import type { RowNote, Wait } from "../view/timeline";
import { useAct } from "./use-act";

/** A small act of a row, as words at the end of its line. */
const SmallAct = ({ label, disabled, onClick, children }: { label?: string; disabled?: boolean; onClick: () => void; children: ReactNode }): JSX.Element => (
  <Button variant="text" className="-my-2 text-note" aria-label={label} disabled={disabled} onClick={onClick}>{children}</Button>
);

const wordsOf = ({ at, member }: Wait): string => {
  if (at === "behind") return "Not taken yet";
  if (at === "unsent") return "Waiting to sync…";
  return member.homeMachineId ? `Waiting for ${member.homeMachineName ?? "its machine"}…` : "Waiting for your computer to start it…";
};

const WaitLine = ({ wait, chat, isNamed }: { wait: Wait; chat: Chat; isNamed: boolean }): JSX.Element => {
  const { busy, act } = useAct();
  const { turn, at, member, now, pressed } = wait;
  const isBehind = at === "behind";
  const name = chat.mainSessionParticipantId ? sessionsMemberTitle(member) : member.displayName;
  const isLocked = busy || pressed;
  return (
    <div className="flex max-w-full items-center justify-end">
      <StatusLine>{!isBehind && isLocked ? "Stopping…" : wordsOf(wait)}{isNamed && (isBehind ? ` by ${name}` : ` (${name})`)}</StatusLine>
      {now && <SmallAct disabled={isLocked} onClick={() => act(sendNow(chat.id, now.running, now.waiting))}>Send now</SmallAct>}
      <SmallAct label={isNamed ? `${isBehind ? "Take back from" : "Stop"} ${name}` : undefined} disabled={isLocked} onClick={() => act(stopTurn(chat.id, turn))}>
        {isBehind ? "Take back" : "Stop"}
      </SmallAct>
    </div>
  );
};

/** Stop of a running answer, in a chat without a main session. There the composer, the tasks and the members have it. */
const StopAnswer = ({ row, chat, isStopping }: { row: Row; chat: Chat; isStopping?: boolean }): JSX.Element => {
  const { busy, act } = useAct();
  const stop = (): void => act(stopTurn(chat.id, turnOf(row, chat.members ?? []) ?? { runId: row.runId ?? "", messageId: "", participantId: row.participantId ?? "" }));
  const isAsked = busy || isStopping;
  return <Button variant="text" className="-ms-3 -mb-3 self-start text-note" disabled={isAsked} onClick={stop}>{isAsked ? "Stopping…" : "Stop"}</Button>;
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
  const { waits, replies, isStopping } = note ?? {};
  return (
    <>
      {row.sending?.status === "refused" && (
        <div className="self-end">
          <StatusLine tone="danger" action={{ label: "Send log", onClick: () => nav.show({ name: "send-log" }) }}>Not taken by your server: {row.sending.lastError ?? "No reason was given."}</StatusLine>
        </div>
      )}
      {waits?.map((wait) => <WaitLine key={wait.turn.runId} wait={wait} chat={chat} isNamed={wait.member.id !== chat.mainSessionParticipantId && (wait.at !== "behind" || (row.addressees?.length ?? 0) > 1)} />)}
      {isClassic && row.role === "participant" && row.status === "pending" && row.runId && !row.queued && <StopAnswer row={row} chat={chat} isStopping={isStopping} />}
      {onOpen && (
        // Without replies a tap on the message opens it, which a screen reader cannot see.
        <Button variant="text" className={replies ? "-ms-3 -mb-3 self-start text-note text-ui-link" : "sr-only"} onClick={onOpen}>
          {replies ? <>{replies === 1 ? "1 reply" : `${replies} replies`}<ArrowRightIcon size={16} /></> : "Open its thread"}
        </Button>
      )}
    </>
  );
};
