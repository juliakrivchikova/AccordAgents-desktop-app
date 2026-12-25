import { BellRingingIcon, BellSlashIcon, CheckCircleIcon, PhoneXIcon, XIcon, type Icon } from "@phosphor-icons/react";
import { cn } from "@/lib/utils";
import { urgentAlertAlarming, urgentAlertAwaitsGotIt, urgentAlertFailureText, urgentAlertStatus, type UrgentAlertStatus } from "../../shared/urgentAlerts";
import { usePhone } from "../app/nav";
import { useStore } from "../data/store";
import { Button, IconButton } from "../kit/button";
import { StatusLine } from "../kit/status";
import type { Chat } from "../protocol/chats";
import type { AlertEvent } from "../view/alerts";
import { actorIn, wordsIn } from "../view/names";
import { clockOf } from "../view/time";
import { useTimeUntil } from "./time-until";

interface AlertProps {
  event: AlertEvent;
  chat: Chat;
}

const ICONS: Record<UrgentAlertStatus["icon"], Icon> = {
  clock: BellRingingIcon,
  ringing: BellRingingIcon,
  sent: BellRingingIcon,
  missed: PhoneXIcon,
  check: CheckCircleIcon,
  off: BellSlashIcon,
  failed: BellSlashIcon
};

/** Who raised it and when, what it says, and what happens now. */
export const AlertText = ({ event, chat }: AlertProps): JSX.Element => {
  const { urgentAlert: alert, participantLabel = "" } = event;
  const now = useTimeUntil(Date.parse(alert.callAt ?? ""));
  const { icon, lead, countdown, tail, detail, action } = urgentAlertStatus(alert, participantLabel || "the agent", now);
  const alarming = urgentAlertAlarming(alert);
  const StatusIcon = ICONS[icon];
  return (
    <>
      <p className="text-caption text-quiet">{[actorIn(chat, participantLabel), clockOf(event.createdAt)].filter(Boolean).join(", ")}</p>
      <p dir="auto" className="whitespace-pre-wrap text-body wrap-anywhere">{event.content}</p>
      <div className="mt-3 border-t border-ui-border-subtle pt-3">
        <p className={cn("flex items-start gap-2 text-row", alarming ? "text-ui-danger" : "text-ui-success")}>
          <StatusIcon size={18} weight="fill" aria-hidden className="h-lh shrink-0" />
          <span className="min-w-0 tabular-nums">{lead}{countdown?.text}{tail}</span>
        </p>
        {detail && <p className="mt-1 text-note text-ui-text-2 wrap-anywhere">{wordsIn(chat, detail)}</p>}
        {action === "set-up" && <p className="mt-1 text-note text-ui-text-2">Set up alerts on your computer: Settings → Alerts.</p>}
      </div>
    </>
  );
};

/**
 * An alert that stands open: with a cross that closes it on every device, or
 * while it waits above the composer with Got it, which stays in sight however
 * long the message is.
 */
export const AlertCard = ({ event, chat }: AlertProps): JSX.Element => {
  const { alerts } = usePhone();
  const alert = event.urgentAlert;
  const closing = useStore(alerts.closing, (all) => all[alert.id]);
  const awaits = urgentAlertAwaitsGotIt(alert);
  const alarming = urgentAlertAlarming(alert);
  const sending = closing?.state === "sending";
  const failure = closing?.state === "failed" && closing.awaited === awaits ? urgentAlertFailureText(alert, closing.reason) : undefined;
  const close = (): void => void alerts.close(alert);
  return (
    <section aria-label="Urgent alert" className={cn("flex flex-col rounded-ui-12 border border-ui-border bg-ui-panel", awaits && "max-h-[50cqh] shrink-0 keyboard:max-h-[36cqh]")}>
      <div className="flex min-h-11 shrink-0 items-center gap-2 px-3">
        <BellRingingIcon size={20} weight="fill" aria-hidden className={cn("shrink-0", alarming ? "text-ui-danger" : "text-ui-text-2")} />
        <h2 className={cn("flex-1 text-heading", alarming && "text-ui-danger")}>Urgent alert</h2>
        {!awaits && <IconButton icon={XIcon} label="Close alert" busy={sending} className="-me-2" onClick={close} />}
      </div>
      <div className={cn("px-3", awaits ? "phone-scroll min-h-0 pb-1" : "pb-3")}><AlertText event={event} chat={chat} /></div>
      {(awaits || failure) && (
        <div className="flex shrink-0 flex-col gap-2 px-3 pt-2 pb-3">
          {failure && <div className="wrap-anywhere"><StatusLine tone="danger">{failure}</StatusLine></div>}
          {awaits && <Button variant="primary" className="w-full" busy={sending} onClick={close}>Got it</Button>}
        </div>
      )}
    </section>
  );
};
