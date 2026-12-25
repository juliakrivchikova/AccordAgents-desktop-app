import { useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Spinner } from "@/components/ui/spinner";
import { UrgentAlerts } from "../alerts/urgent-alerts";
import { ScreenContext, useNav } from "../app/nav";
import { Body, Header } from "../app/screen";
import { WaitingRequests } from "../cards/waiting-requests";
import { Composer } from "../composer/composer";
import { useStore } from "../data/store";
import { AccordLine } from "../documents/accord-line";
import { Button } from "../kit/button";
import { ProviderMark } from "../kit/marks";
import { Empty, FIRST_LOAD_DELAY_MS, Loading } from "../kit/status";
import { ChatMenu } from "../members/chat-menu";
import { MembersButton } from "../members/members-button";
import { isUnreached } from "../protocol/failures";
import type { Chat } from "../protocol/chats";
import { SessionsTimeline } from "../sessions/sessions-timeline";
import { SendLogButton } from "../settings/send-log-button";
import { chatRowsOf } from "../view/timeline";
import { ChatNotes } from "./chat-notes";
import { ChatRow } from "./chat-row";
import { MessageList, type MessageListHandle } from "./message-list";
import { useOpenChat, type OpenChat } from "./open-chat";

/** A chat: its head, its messages, and what stands above the keyboard. */
export const ChatScreen = ({ chatId, messageId }: { chatId: string; messageId?: string }): JSX.Element => {
  const nav = useNav();
  const open = useOpenChat(chatId, messageId);
  const { chat, rows, page, newest, refresh } = open;
  const list = useRef<MessageListHandle>(null);
  const title = useRef<HTMLButtonElement>(null);
  const layers = useStore(nav.where, (where) => where.layers);
  const hasSessions = chat?.mainSessionParticipantId !== undefined;
  const menu = hasSessions ? "chat-menu" : "members";
  const target = useThreadOf(open, messageId);
  const failure = newest.state === "failed" && !isUnreached(newest.failure) ? { text: newest.failure.reason, onRetry: refresh } : undefined;
  if (!chat || (!page && rows.length === 0)) {
    return (
      <>
        <Header title={chat?.title ?? "Chat"} />
        <Body>{newest.state === "failed" ? <Empty title="This chat could not be opened" note={newest.failure.reason} action={<Button onClick={refresh}>Try again</Button>} /> : <Loading label="Loading chat" />}</Body>
      </>
    );
  }
  return (
    <ChatNotes chatId={chatId}>
      <Header title={chat.title} detail={page?.archived ? "Archived" : <About chat={chat} />} failure={failure}
        menu={{ anchor: title, open: layers.some((layer) => layer.name === menu), onOpen: () => nav.show({ name: menu }) }}
        tools={<><SendLogButton /><MembersButton chat={chat} /></>} />
      <Checking on={newest.state === "reading"}>
        {hasSessions
          ? <SessionsTimeline chat={chat} messageId={messageId} list={list} />
          : <ClassicList open={open} chat={chat} landOn={target} list={list} />}
      </Checking>
      <UrgentAlerts chatId={chat.id} />
      <AccordLine chat={chat} />
      <WaitingRequests chat={chat} />
      <Composer chat={chat} to={{}} onSent={() => list.current?.toEnd()} />
      <ChatMenu chat={chat} anchor={title} />
    </ChatNotes>
  );
};

/** What runs in it and for which project. */
const About = ({ chat }: { chat: Chat }): JSX.Element => {
  const main = chat.members?.find((member) => member.id === chat.mainSessionParticipantId);
  const members = chat.members?.length ?? 0;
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

const ClassicList = ({ open: { rows, earlier, refresh }, chat, landOn, list }: ClassicListProps): JSX.Element => {
  const items = useMemo(() => chatRowsOf(rows).filter((row) => !row.threadRootId || row.finishedNote), [rows]);
  if (items.length === 0 && !earlier) return <Body onRefresh={refresh}><Empty title="No messages yet" /></Body>;
  return <MessageList items={items} keyOf={(row) => row.id} draw={(row) => <ChatRow row={row} chat={chat} />} earlier={earlier} landOn={landOn} onRefresh={refresh} handle={list} />;
};

/** A message she came for that stands in a thread opens it there; Back from it leads to the chat. Gives back the message to look for in the chat itself. */
const useThreadOf = ({ chat, rows }: OpenChat, messageId: string | undefined): string | undefined => {
  const nav = useNav();
  const { top } = useContext(ScreenContext);
  const chatId = chat?.id;
  const rootId = chat && !chat.mainSessionParticipantId ? rows.find((row) => row.id === messageId && !row.finishedNote)?.threadRootId : undefined;
  useEffect(() => {
    if (!chatId || !rootId || !top) return;
    nav.replace({ kind: "chat", chatId });
    nav.go({ kind: "thread", chatId, rootId, messageId });
  }, [nav, chatId, rootId, messageId, top]);
  return rootId ? undefined : messageId;
};

/** So long the strip stays at least: long enough to be read. */
const CHECKING_SHOWN_MS = 700;

/** Says over the lower edge of the messages that they may not be the latest yet. It moves nothing. */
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
