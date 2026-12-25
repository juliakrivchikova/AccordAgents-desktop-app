import { useContext, useEffect, useMemo, useRef } from "react";
import { UrgentAlerts } from "../alerts/urgent-alerts";
import { ScreenContext, useNav } from "../app/nav";
import { Body, Header } from "../app/screen";
import { WaitingRequests } from "../cards/waiting-requests";
import { Composer } from "../composer/composer";
import { Button } from "../kit/button";
import { Empty, Loading } from "../kit/status";
import { chatRowsOf, isInThread } from "../view/timeline";
import { ChatNotes } from "./chat-notes";
import { ChatRow } from "./chat-row";
import { MessageList, type MessageListHandle } from "./message-list";
import { useOpenChat } from "./open-chat";

/** A message of a chat without a main session and the answers in its thread. */
export const ThreadScreen = ({ chatId, rootId, messageId }: { chatId: string; rootId: string; messageId?: string }): JSX.Element => {
  const nav = useNav();
  const { top } = useContext(ScreenContext);
  const { chat, rows, newest, refresh } = useOpenChat(chatId, messageId ?? rootId);
  const list = useRef<MessageListHandle>(null);
  const composer = useRef<HTMLDivElement>(null);
  const items = useMemo(() => chatRowsOf(rows).filter((row) => isInThread(row, rootId)), [rows, rootId]);
  const hasSessions = chat?.mainSessionParticipantId !== undefined;
  useEffect(() => {
    // There every message stands in its member's session, which the chat finds.
    if (hasSessions && top) nav.open([{ kind: "chat", chatId, messageId: messageId ?? rootId }]);
  }, [hasSessions, top, nav, chatId, messageId, rootId]);
  if (!chat || hasSessions || items.length === 0) {
    return (
      <>
        <Header title="Thread" />
        <Body>{newest.state === "reading" || hasSessions
          ? <Loading label="Loading thread" />
          : <Empty title="This thread is not here" note={newest.state === "failed" ? newest.failure.reason : "Its first message is not in this chat any more."} action={<Button onClick={refresh}>Try again</Button>} />}</Body>
      </>
    );
  }
  return (
    <ChatNotes chatId={chatId} inThread>
      <Header title="Thread" detail={chat.title} />
      <MessageList items={items} keyOf={(row) => row.id} draw={(row) => <ChatRow row={row} chat={chat} inThread />} landOn={messageId} onRefresh={refresh} handle={list} />
      {items.length === 1 && (
        <div className="flex justify-center px-4 pb-2">
          <Button onClick={() => composer.current?.querySelector("textarea")?.focus()}>Reply in thread</Button>
        </div>
      )}
      <UrgentAlerts chatId={chat.id} />
      <WaitingRequests chat={chat} />
      <div ref={composer}><Composer chat={chat} to={{ threadRootId: rootId }} onSent={() => list.current?.toEnd()} /></div>
    </ChatNotes>
  );
};
