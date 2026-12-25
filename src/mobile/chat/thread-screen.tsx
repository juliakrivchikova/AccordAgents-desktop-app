import { useContext, useEffect, useMemo, useRef } from "react";
import { UrgentAlerts } from "../alerts/urgent-alerts";
import { ScreenContext, useNav } from "../app/nav";
import { Body, Dock, Header } from "../app/screen";
import { WaitingRequests } from "../cards/waiting-requests";
import { Composer } from "../composer/composer";
import { Button } from "../kit/button";
import { Empty, Loading } from "../kit/status";
import { MembersButton } from "../members/members-button";
import { isUnreached } from "../protocol/failures";
import { SendLogButton } from "../settings/send-log-button";
import { chatRowsOf, isInThread } from "../view/timeline";
import { ChatNotes } from "./chat-notes";
import { ChatRow } from "./chat-row";
import { MessageList, type MessageListHandle } from "./message-list";
import { useOpenChat } from "./open-chat";

/** A message of a chat without a main session and the answers in its thread. */
export const ThreadScreen = ({ chatId, rootId, messageId }: { chatId: string; rootId: string; messageId?: string }): JSX.Element => {
  const nav = useNav();
  const { top } = useContext(ScreenContext);
  const { chat, rows, apart, page, newest, earlier, isSeeking, refresh } = useOpenChat(chatId, rootId, messageId);
  const list = useRef<MessageListHandle>(null);
  const composer = useRef<HTMLDivElement>(null);
  const title = useRef<HTMLDivElement>(null);
  const items = useMemo(() => chatRowsOf(rows, apart).filter((row) => isInThread(row, rootId)), [rows, apart, rootId]);
  const hasSessions = chat?.mainSessionParticipantId !== undefined;
  const isWhole = [rootId, messageId ?? rootId].every((id) => rows.some((row) => row.id === id));
  const failed = newest.state === "failed" ? { ...newest.failure, retry: refresh } : !isWhole && earlier?.load.state === "failed" ? { ...earlier.load.failure, retry: earlier.read } : undefined;
  const isNowhere = page !== undefined && rows.length > 0 && newest.state === "idle" && items.length === 0 && !isSeeking && !failed;
  useEffect(() => {
    // With a main session every message stands in its member's session, which the chat finds.
    if (top && hasSessions) nav.open([{ kind: "chat", chatId, messageId: messageId ?? rootId }]);
    // Too long ago, or not there any more: the chat at its end is the nearest to it.
    else if (top && isNowhere) nav.open([{ kind: "chat", chatId }]);
  }, [hasSessions, isNowhere, top, nav, chatId, messageId, rootId]);
  if (!chat || hasSessions || items.length === 0) {
    return (
      <>
        <Header title="Thread" />
        <Body>{failed
          ? <Empty title="This thread could not be opened" note={failed.reason} action={<Button onClick={failed.retry}>Try again</Button>} />
          : <Loading label="Loading thread" />}</Body>
      </>
    );
  }
  return (
    <ChatNotes chatId={chatId} inThread>
      <Header title="Thread" detail={page?.archived ? "Archived" : chat.title} menu={{ anchor: title, layer: "members" }} tools={<><SendLogButton /><MembersButton chat={chat} /></>}
        failure={failed && !(isWhole && isUnreached(failed)) ? { text: failed.reason, onRetry: failed.retry } : undefined} />
      <MessageList items={items} keyOf={(row) => row.id} draw={(row) => <ChatRow row={row} chat={chat} inThread />} whole landOn={messageId} onRefresh={refresh} handle={list} />
      {items.length === 1 && items[0]!.id === rootId && (
        <div className="flex justify-center px-4 pb-2">
          <Button onClick={() => composer.current?.querySelector("textarea")?.focus()}>Reply in thread</Button>
        </div>
      )}
      <Dock>
        <UrgentAlerts chatId={chat.id} />
        <WaitingRequests chat={chat} />
      </Dock>
      <div ref={composer}><Composer chat={chat} to={{ threadRootId: rootId }} onSent={() => list.current?.toEnd()} /></div>
    </ChatNotes>
  );
};
