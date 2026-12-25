import { BellRingingIcon } from "@phosphor-icons/react";
import { urgentAlertAwaitsGotIt, urgentAlertStatus } from "../../shared/urgentAlerts";
import { useNav, usePhone } from "../app/nav";
import { useStore } from "../data/store";
import { Row, Rows } from "../kit/row";
import type { Chat } from "../protocol/chats";
import { openAlerts, waitingAlerts, withClosedAlerts, type AlertEvent } from "../view/alerts";
import { AlertCard } from "./alert-card";
import { useTimeUntil } from "./time-until";

/** Urgent alerts that nobody has closed, above the list of chats and above the composer of their chat. Nothing while there are none. */
export const UrgentAlerts = ({ chatId }: { chatId?: string }): JSX.Element | null => chatId === undefined ? <AlertsOfChats /> : <AlertsHere />;

const AlertsHere = (): JSX.Element | null => {
  const phone = usePhone();
  const chat = useStore(phone.chat);
  const alerts = useStore(phone.rows, waitingAlerts);
  if (!chat || alerts.length === 0) return null;
  return (
    <div className="phone-scroll flex max-h-[60cqh] shrink-0 flex-col gap-2 px-4 py-1">
      {alerts.map((event) => <AlertCard key={event.id} event={event} chat={chat} />)}
    </div>
  );
};

const AlertsOfChats = (): JSX.Element | null => {
  const { chats, data, alerts } = usePhone();
  const listed = useStore(chats);
  const listAskedAt = useStore(data.list, ({ askedAt }) => askedAt ?? "");
  const closed = useStore(alerts.closed);
  const pages = useStore(data.opened, (opened) => Object.fromEntries(Object.entries(opened).flatMap(([id, { page }]) => page ? [[id, { askedAt: page.askedAt, open: openAlerts(page.events) }]] : [])));
  // The list brings only each member's last words; a page read later than the list says more.
  const open = listed.flatMap((chat) => {
    const page = pages[chat.id];
    const known = page && page.askedAt > listAskedAt ? page.open : chat.activity ?? [];
    return openAlerts(withClosedAlerts(known, closed)).map((event) => ({ chat, event }));
  });
  if (open.length === 0) return null;
  return <div className="px-4 py-3"><Rows label="Urgent alerts">{open.map(({ chat, event }) => <ChatAlert key={event.id} chat={chat} event={event} />)}</Rows></div>;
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
