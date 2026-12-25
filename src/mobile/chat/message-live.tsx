import { useEffect, useLayoutEffect, useRef } from "react";
import { stripChatControlBlocks } from "../../shared/chatControlBlocks";
import { usePhone } from "../app/nav";
import { useStore } from "../data/store";
import { Button } from "../kit/button";
import { Sheet } from "../kit/sheet";
import type { Chat } from "../protocol/chats";
import { isKind } from "../queue/entry";
import { stopTurn, turnOf } from "../queue/operations";
import type { Row } from "../view/rows";
import { writtenIn } from "../view/turn";
import { useAct } from "./use-act";

/** So near its end she still reads along. */
const END_PX = 24;

/** The words of an answer as they are written, plain, on a screen of their own. It stays when the answer is done. */
export const LiveReply = ({ row, chat }: { row: Row; chat: Chat }): JSX.Element => {
  const phone = usePhone();
  const connected = useStore(phone.connected);
  const title = useStore(phone.sessions, (sessions) => sessions && (sessions.members.get(row.participantId ?? "")?.title ?? "Reply"));
  const text = stripChatControlBlocks(writtenIn(row)).trim();
  const isRunning = row.status === "pending";
  const state = isRunning ? connected ? "Writing…" : "Writing… (reconnecting)" : row.stopped ? "Stopped" : row.status === "error" ? "Error" : "Done";
  return (
    <Sheet fill footer={isRunning && <StopButton row={row} chat={chat} />}
      title={<><span dir="auto" className="block truncate">{title ?? row.participantLabel ?? "Agent"}</span><span role="status" className="block text-caption text-quiet">{state}</span></>}>
      {text ? <FollowedText text={text} /> : <p className="text-note text-ui-text-2">Nothing written yet.</p>}
    </Sheet>
  );
};

const FollowedText = ({ text }: { text: string }): JSX.Element => {
  const words = useRef<HTMLParagraphElement>(null);
  const isAtEnd = useRef(true);
  const scroller = (): Element => words.current!.closest(".phone-scroll")!;
  useEffect(() => {
    const box = scroller();
    const look = (): void => { isAtEnd.current = box.scrollHeight - box.scrollTop - box.clientHeight < END_PX; };
    box.addEventListener("scroll", look, { passive: true });
    return () => box.removeEventListener("scroll", look);
  }, []);
  useLayoutEffect(() => {
    if (isAtEnd.current) scroller().scrollTop = scroller().scrollHeight;
  }, [text]);
  return <p ref={words} dir="auto" className="text-reading whitespace-pre-wrap">{text}</p>;
};

const StopButton = ({ row, chat }: { row: Row; chat: Chat }): JSX.Element | null => {
  const { busy, act } = useAct();
  const isAsked = useStore(usePhone().queue.state, ({ entries }) =>
    entries.some((entry) => isKind(entry, "turn.stop") && !entry.payload.sendNow && entry.status !== "refused" && entry.payload.rowRunId === row.runId));
  const turn = turnOf(row, chat.members ?? []);
  if (!turn) return null;
  return <Button disabled={busy || isAsked} onClick={() => act(stopTurn(chat.id, turn))}>{busy || isAsked ? "Stopping…" : "Stop"}</Button>;
};
