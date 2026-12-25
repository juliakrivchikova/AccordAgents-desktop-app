import { BellRingingIcon, CheckCircleIcon } from "@phosphor-icons/react";
import { urgentAlertOutcome } from "../../shared/urgentAlerts";
import { usePhone } from "../app/nav";
import { useStore } from "../data/store";
import { Record } from "../kit/record";
import type { Chat } from "../protocol/chats";
import type { AlertEvent } from "../view/alerts";
import type { Row } from "../view/rows";
import { AlertCard, AlertText } from "./alert-card";

/** An alert in its place in the chat: open until it is closed, then one line that opens again. While it waits for Got it, it stands above the composer instead. */
export const AlertRow = ({ row, chat }: { row: Row; chat: Chat }): JSX.Element => {
  const { folds } = usePhone();
  const event = row as AlertEvent;
  const { id, closedAt } = event.urgentAlert;
  const open = useStore(folds.opened, (opened) => opened[id] === true);
  if (!closedAt) return <AlertCard event={event} chat={chat} />;
  const { short, done } = urgentAlertOutcome(event.urgentAlert);
  return (
    <Record icon={<BellRingingIcon size={20} aria-hidden />} title="Urgent alert" outcome={{ text: short, ...(done ? { icon: CheckCircleIcon, tone: "success" } : { tone: "danger" }) }}
      open={open} onToggle={() => folds.toggle(id)}>
      <AlertText event={event} chat={chat} />
    </Record>
  );
};
