import { useRef } from "react";
import { UrgentAlerts } from "../alerts/urgent-alerts";
import { usePhone } from "../app/nav";
import { Dock, Header } from "../app/screen";
import { WaitingRequests } from "../cards/waiting-requests";
import { Composer } from "../composer/composer";
import { useStore } from "../data/store";
import { AccordLine } from "../documents/accord-line";
import { ChatMenu } from "../members/chat-menu";
import { MembersButton } from "../members/members-button";
import { SessionsTimeline } from "../sessions/sessions-timeline";
import { SendLogButton } from "../settings/send-log-button";
import { mainSessionOf } from "../view/members";
import { ChatRow } from "./chat-row";
import { MessageList, type MessageListHandle } from "./message-list";

export const ChatScreen = ({ chatId, messageId, compose }: { chatId: string; messageId?: string; compose?: boolean }): JSX.Element => {
  const phone = usePhone();
  const chat = useStore(phone.chat);
  const { apart } = useStore(phone.documents);
  const rows = useStore(phone.rows, (all) => all.filter((row) => !(row.id in apart)));
  const list = useRef<MessageListHandle>(null);
  const title = useRef<HTMLDivElement>(null);
  if (chat?.id !== chatId) return <Header title="Chat" />;
  // Under the title: the commands of a main session, else the members.
  const under = mainSessionOf(chat) ? "chat-menu" : "members";
  return (
    <>
      <Header title={chat.title} menu={{ anchor: title, layer: under }} tools={<><SendLogButton /><MembersButton chat={chat} /></>} />
      {chat.mainSessionParticipantId
        ? <SessionsTimeline chat={chat} messageId={messageId} list={list} />
        : <MessageList items={rows} keyOf={(row) => row.id} draw={(row) => <ChatRow row={row} chat={chat} />} landOn={messageId} handle={list} />}
      <Dock>
        <UrgentAlerts chatId={chat.id} />
        <WaitingRequests chat={chat} />
        <AccordLine chat={chat} />
      </Dock>
      <Composer chat={chat} to={{}} autoFocus={compose} onSent={() => list.current?.toEnd()} />
      <ChatMenu chat={chat} anchor={title} />
    </>
  );
};
