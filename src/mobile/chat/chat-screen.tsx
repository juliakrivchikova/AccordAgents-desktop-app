import { useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Spinner } from "@/components/ui/spinner";
import { UrgentAlerts } from "../alerts/urgent-alerts";
import { leadOn } from "../app/history";
import { ScreenContext, useNav } from "../app/nav";
import { ReadState } from "../app/read-state";
import { Body, Dock, Header } from "../app/screen";
import { WaitingRequests } from "../cards/waiting-requests";
import { Composer } from "../composer/composer";
import { failureIn } from "../data/load";
import { AccordLine } from "../documents/accord-line";
import { ProviderMark } from "../kit/marks";
import { FIRST_LOAD_DELAY_MS } from "../kit/status";
import { ChatMenu } from "../members/chat-menu";
import { MembersButton } from "../members/members-button";
import { isUnreached } from "../protocol/failures";
import type { Chat } from "../protocol/chats";
import { SessionsTimeline } from "../sessions/sessions-timeline";
import { SendLogButton } from "../settings/send-log-button";
import { listedMembers } from "../view/members";
import { chatRowsOf } from "../view/timeline";
import { ChatNotes } from "./chat-notes";
import { ChatRow } from "./chat-row";
import { MessageList, type MessageListHandle } from "./message-list";
import { useOpenChat, type OpenChat } from "./open-chat";

/** A chat: its head, its messages, and what stands above the keyboard. */
export const ChatScreen = ({ chatId, messageId, compose }: { chatId: string; messageId?: string; compose?: boolean }): JSX.Element => {
  const open = useOpenChat(chatId, [messageId]);
  const { chat, page, newest, refresh, isKnown } = open;
  const list = useRef<MessageListHandle>(null);
  const title = useRef<HTMLDivElement>(null);
  const hasSessions = chat?.mainSessionParticipantId !== undefined;
  const menu = hasSessions ? "chat-menu" : "members";
  const target = useThreadOf(open, messageId);
  const [isPulled, setPulled] = useState(false);
  if (isPulled && newest.state !== "reading") setPulled(false);
  const pulled = { ...open, refresh: () => { setPulled(true); return refresh(); } };
  const failed = failureIn(newest);
  const failure = isKnown && failed && !isUnreached(failed) ? { text: failed.reason, onRetry: refresh } : undefined;
  const unread = <Body><ReadState loading="Loading chat" failed="This chat could not be opened" load={newest} onRetry={refresh} /></Body>;
  if (!chat) return <><Header title="Chat" />{unread}</>;
  return (
    <ChatNotes chatId={chatId}>
      <Header title={chat.title} detail={page?.archived ? "Archived" : <About chat={chat} />} failure={failure}
        menu={{ anchor: title, layer: menu }}
        tools={<><SendLogButton /><MembersButton chat={chat} /></>} />
      {!isKnown ? unread : (
        <Checking on={isPulled}>
          {hasSessions
            ? <SessionsTimeline open={pulled} chat={chat} messageId={messageId} list={list} />
            : <ClassicList open={pulled} chat={chat} landOn={target} list={list} />}
        </Checking>
      )}
      <Dock>
        <UrgentAlerts chatId={chat.id} />
        <WaitingRequests chat={chat} />
        <AccordLine chat={chat} />
      </Dock>
      <Composer chat={chat} to={{}} autoFocus={compose} onSent={() => list.current?.toEnd()} />
      <ChatMenu chat={chat} anchor={title} />
    </ChatNotes>
  );
};

/** What runs in it and for which project. */
const About = ({ chat }: { chat: Chat }): JSX.Element => {
  const main = chat.members?.find((member) => member.id === chat.mainSessionParticipantId);
  const members = listedMembers(chat).length;
  const said = main ? [main.runtime?.model, chat.group] : [members === 1 ? "1 member" : `${members} members`, chat.group];
  return (
    <span className="flex items-center gap-1.5">
      {main && <ProviderMark provider={main.kind} size={14} />}
      <span className="truncate">{said.filter(Boolean).join(", ")}</span>
    </span>
  );
};

interface ClassicListProps {
  open: OpenChat;
  chat: Chat;
  landOn?: string;
  list: React.Ref<MessageListHandle>;
}

const ClassicList = ({ open: { rows, apart, earlier, refresh }, chat, landOn, list }: ClassicListProps): JSX.Element => {
  const items = useMemo(() => chatRowsOf(rows, apart).filter((row) => !row.threadRootId), [rows, apart]);
  return <MessageList items={items} keyOf={(row) => row.id} draw={(row) => <ChatRow row={row} chat={chat} />} earlier={earlier} landOn={landOn} onRefresh={refresh} handle={list} />;
};

/** A message she came for that stands in a thread opens it there; Back from it leads to the chat. Gives back the message to look for in the chat itself. */
const useThreadOf = ({ chat, rows }: OpenChat, messageId: string | undefined): string | undefined => {
  const nav = useNav();
  const { top } = useContext(ScreenContext);
  const chatId = chat?.id;
  const rootId = chat && !chat.mainSessionParticipantId ? rows.find((row) => row.id === messageId)?.threadRootId : undefined;
  useEffect(() => {
    if (!chatId || !rootId || !top) return;
    leadOn(nav, () => {
      nav.replace({ kind: "chat", chatId });
      nav.go({ kind: "thread", chatId, rootId, messageId });
    });
  }, [nav, chatId, rootId, messageId, top]);
  return rootId ? undefined : messageId;
};

/** So long the strip stays at least: long enough to be read. */
const CHECKING_SHOWN_MS = 700;

/** Says over the lower edge of the messages that they are being read again, because she has pulled them down. It moves nothing, and lies over the last line: a read that starts by itself does not show it. */
const Checking = ({ on, children }: { on: boolean; children: ReactNode }): JSX.Element => {
  const [isShown, setShown] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setShown(on), on ? FIRST_LOAD_DELAY_MS : CHECKING_SHOWN_MS);
    return () => clearTimeout(timer);
  }, [on]);
  return (
    <div data-checking={isShown || undefined} className="relative flex min-h-0 flex-1 flex-col">
      {children}
      {isShown && (
        <div role="status" className="pointer-events-none absolute inset-x-0 bottom-0 flex items-center justify-center gap-2 border-t border-ui-border-subtle bg-ui-bg py-1.5 text-note text-ui-text-2">
          <Spinner />Looking for new messages
        </div>
      )}
    </div>
  );
};
