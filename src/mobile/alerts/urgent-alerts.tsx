import { BellRingingIcon } from "@phosphor-icons/react";
import { urgentAlertAwaitsGotIt, urgentAlertStatus } from "../../shared/urgentAlerts";
import { useNav, usePhone } from "../app/nav";
import { useStore } from "../data/store";
import { Row } from "../kit/row";
import type { Chat } from "../protocol/chats";
import { openAlerts, waitingAlerts, type AlertEvent } from "../view/alerts";
import { AlertCard } from "./alert-card";
import { useTimeUntil } from "./time-until";

/** Urgent alerts that nobody has closed: above the composer of their chat, and for the list of chats as rows of its first frame. Nothing while there are none. */
export const UrgentAlerts = ({ chatId }: { chatId?: string }): JSX.Element | null => chatId === undefined ? <AlertsOfChats /> : <AlertsHere />;

const AlertsHere = (): JSX.Element | null => {
  const alerts = useStore(usePhone().rows, waitingAlerts);
  if (alerts.length === 0) return null;
  return <div className="flex flex-col gap-2 px-4 py-1">{alerts.map((event) => <AlertCard key={event.id} event={event} />)}</div>;
};

const AlertsOfChats = (): JSX.Element => {
  const open = useStore(usePhone().chats, (chats) => chats.flatMap((chat) => openAlerts(chat.activity ?? []).map((event) => ({ chat, event }))));
  return <>{open.map(({ chat, event }) => <ChatAlert key={event.id} chat={chat} event={event} />)}</>;
};

const ChatAlert = ({ chat, event }: { chat: Chat; event: AlertEvent }): JSX.Element => {
  const nav = useNav();
  const { lead, countdown } = urgentAlertStatus(event.urgentAlert, "", useTimeUntil(Date.parse(event.urgentAlert.callAt ?? "")));
  return (
    <Row
      start={<BellRingingIcon size={20} weight="fill" aria-hidden className="text-ui-danger" />}
      caption={(
        <span className="flex flex-wrap justify-between gap-x-3 text-note text-ui-danger">
          <span className="font-semibold">Urgent alert</span>
          <span className="tabular-nums">{countdown ? `Call in ${countdown.text}` : lead}</span>
        </span>
      )}
      title={<span dir="auto" className="line-clamp-1 narrow:line-clamp-2">{chat.title}</span>}
      // One that waits stands above the composer, not among the messages.
      onClick={() => nav.go({ kind: "chat", chatId: chat.id, ...(urgentAlertAwaitsGotIt(event.urgentAlert) ? {} : { messageId: event.id }) })}
    />
  );
};
