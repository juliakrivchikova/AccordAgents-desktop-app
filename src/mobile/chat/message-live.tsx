import { useEffect, useRef, useState } from "react";
import { stripChatControlBlocks } from "../../shared/chatControlBlocks";
import { usePhone } from "../app/nav";
import { useStore } from "../data/store";
import { LinkedText } from "../documents/linked-text";
import { Button } from "../kit/button";
import { Sheet } from "../kit/sheet";
import type { Chat } from "../protocol/chats";
import type { Row } from "../view/rows";
import { endedWith, writtenIn } from "../view/turn";
import { useStopAnswer } from "./use-act";

/** So near its end she still reads along. */
const END_PX = 24;

/** The words of an answer as they are written, plain, on a screen of their own. All of them stay when the answer is done. */
export const LiveReply = ({ row, chat }: { row: Row; chat: Chat }): JSX.Element => {
  const phone = usePhone();
  const connected = useStore(phone.connected);
  const title = useStore(phone.sessions, (sessions) => sessions && (sessions.members.get(row.participantId ?? "")?.title ?? "Reply"));
  const isRunning = row.status === "pending";
  const now = writtenIn(row);
  const [written, setWritten] = useState(now);
  if (isRunning && now !== written) setWritten(now);
  const text = stripChatControlBlocks(isRunning ? now : endedWith(written, now)).trim();
  const state = isRunning ? connected ? "Writing…" : "Writing… (reconnecting)" : row.stopped ? "Stopped" : row.status === "error" ? "Error" : "Done";
  return (
    <Sheet fill footer={isRunning && <StopButton row={row} chat={chat} />}
      title={<><span dir="auto" className="block truncate">{title ?? row.participantLabel ?? "Agent"}</span><span role="status" className="block text-caption text-quiet">{state}</span></>}>
      {text ? <FollowedText text={text} chatId={chat.id} /> : <p className="text-note text-ui-text-2">Nothing written yet.</p>}
    </Sheet>
  );
};

/** Stays at the end until she scrolls away from it. */
const FollowedText = ({ text, chatId }: { text: string; chatId: string }): JSX.Element => {
  const words = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    const box = words.current!.closest(".phone-scroll")!;
    let isAtEnd = true;
    const look = (): void => { isAtEnd = box.scrollHeight - box.scrollTop - box.clientHeight < END_PX; };
    // The sheet has put it at its beginning by then.
    const sizes = new ResizeObserver(() => { if (isAtEnd) box.scrollTop = box.scrollHeight; });
    sizes.observe(box);
    sizes.observe(words.current!);
    box.addEventListener("scroll", look, { passive: true });
    return () => {
      sizes.disconnect();
      box.removeEventListener("scroll", look);
    };
  }, []);
  return <p ref={words} dir="auto" className="text-reading whitespace-pre-wrap wrap-anywhere"><LinkedText text={text} chatId={chatId} /></p>;
};

const StopButton = ({ row, chat }: { row: Row; chat: Chat }): JSX.Element => {
  const { isAsked, stop } = useStopAnswer(row, chat);
  return <Button disabled={isAsked} onClick={stop}>{isAsked ? "Stopping…" : "Stop"}</Button>;
};
