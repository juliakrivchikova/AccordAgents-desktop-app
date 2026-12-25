import { BellRingingIcon, CheckCircleIcon } from "@phosphor-icons/react";
import { urgentAlertAlarming, urgentAlertOutcome } from "../../shared/urgentAlerts";
import { usePhone } from "../app/nav";
import { useStore } from "../data/store";
import { Record } from "../kit/record";
import type { AlertEvent } from "../view/alerts";
import type { Row } from "../view/rows";
import { AlertCard, AlertSource, AlertState } from "./alert-card";

/** An alert in its place in the chat: open until it is closed, then one line that opens again. While it waits for Got it, it stands above the composer instead. */
export const AlertRow = ({ row }: { row: Row }): JSX.Element => {
  const { folds } = usePhone();
  const event = row as AlertEvent;
  const { id, closedAt } = event.urgentAlert;
  const open = useStore(folds.opened, (opened) => opened[id] === true);
  if (!closedAt) return <AlertCard event={event} />;
  const { short, done } = urgentAlertOutcome(event.urgentAlert);
  return (
    <Record
      icon={<BellRingingIcon size={20} aria-hidden className={urgentAlertAlarming(event.urgentAlert) ? "text-ui-danger" : undefined} />}
      title={<><span className="sr-only">Urgent alert: </span><span className={open ? "whitespace-pre-wrap" : undefined}>{event.content}</span></>}
      outcome={{ text: short, ...(done ? { icon: CheckCircleIcon, tone: "success" } : { tone: "danger" }) }}
      open={open}
      onToggle={() => folds.toggle(id)}
    >
      <AlertSource event={event} />
      <AlertState event={event} />
    </Record>
  );
};
