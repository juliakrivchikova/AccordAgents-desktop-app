import { ArrowsDownUpIcon, BellRingingIcon, BellSlashIcon, CheckCircleIcon, PhoneXIcon, XIcon, type Icon } from "@phosphor-icons/react";
import { useLayoutEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import { urgentAlertAlarming, urgentAlertAwaitsGotIt, urgentAlertFailureText, urgentAlertStatus, type UrgentAlertStatus } from "../../shared/urgentAlerts";
import { usePhone } from "../app/nav";
import { useNames } from "../app/use-names";
import { useStore } from "../data/store";
import { Button, IconButton } from "../kit/button";
import { StatusLine } from "../kit/status";
import type { AlertEvent } from "../view/alerts";
import { actorIn, wordsIn } from "../view/names";
import { clockOf } from "../view/time";
import { useTimeUntil } from "./time-until";

const ICONS: Record<UrgentAlertStatus["icon"], Icon> = {
  clock: BellRingingIcon,
  ringing: BellRingingIcon,
  sent: BellRingingIcon,
  missed: PhoneXIcon,
  check: CheckCircleIcon,
  off: BellSlashIcon,
  failed: BellSlashIcon
};

/** Who raised it and when. */
export const AlertSource = ({ event }: { event: AlertEvent }): JSX.Element => (
  <span className="min-w-0 text-caption text-quiet wrap-anywhere">{[actorIn(useNames(), event.participantLabel ?? ""), clockOf(event.createdAt)].filter(Boolean).join(", ")}</span>
);

/** What happens with it now, or how it ended. */
export const AlertState = ({ event: { urgentAlert: alert, participantLabel } }: { event: AlertEvent }): JSX.Element => {
  const names = useNames();
  const now = useTimeUntil(Date.parse(alert.callAt ?? ""));
  const { icon, lead, countdown, tail, detail, action } = urgentAlertStatus(alert, participantLabel || "the agent", now);
  const StatusIcon = ICONS[icon];
  return (
    <div>
      <p className={cn("flex items-start gap-2 text-row", urgentAlertAlarming(alert) ? "text-ui-danger" : "text-ui-success")}>
        <StatusIcon size={18} weight="fill" aria-hidden className="h-lh shrink-0" />
        <span className="min-w-0 tabular-nums">{lead}{countdown?.text}{tail}</span>
      </p>
      {detail && <p className="mt-1 text-note text-ui-text-2 wrap-anywhere keyboard:hidden">{wordsIn(names, detail)}</p>}
      {action === "set-up" && <p className="mt-1 text-note text-ui-text-2">Set up alerts on your computer: Settings → Alerts.</p>}
    </div>
  );
};

/** The message. Where the card leaves it too little room it moves inside it, and says that it does. */
const Words = ({ text }: { text: string }): JSX.Element => {
  const box = useRef<HTMLDivElement>(null);
  const [isLong, setLong] = useState(false);
  useLayoutEffect(() => {
    const frame = box.current!;
    const sizes = new ResizeObserver(() => setLong(frame.scrollHeight > frame.clientHeight));
    for (const part of [frame, frame.firstElementChild!]) sizes.observe(part);
    return () => sizes.disconnect();
  }, []);
  return (
    <>
      {isLong && <div className="flex shrink-0 items-center gap-2 border-b border-ui-border-subtle px-3 pb-1 text-caption text-quiet compact:hidden"><ArrowsDownUpIcon size={16} aria-hidden />Scroll message</div>}
      <div ref={box} className="min-h-0 overflow-y-auto"><p dir="auto" className="whitespace-pre-wrap px-3 pb-2 text-body wrap-anywhere">{text}</p></div>
    </>
  );
};

/**
 * An alert that stands open: with a cross that closes it on every device, or
 * while it waits above the composer with Got it. There it is no higher than
 * the dock, or than what the header and the composer leave of a small screen:
 * its frame stays whole and a long message scrolls in it. While she types Got
 * it shares a line with what happens: the message needs the room.
 */
export const AlertCard = ({ event }: { event: AlertEvent }): JSX.Element => {
  const { alerts } = usePhone();
  const alert = event.urgentAlert;
  const closing = useStore(alerts.closing, (all) => all[alert.id]);
  const awaits = urgentAlertAwaitsGotIt(alert);
  const alarming = urgentAlertAlarming(alert);
  const sending = closing?.state === "sending";
  const failure = closing?.state === "failed" && closing.awaited === awaits ? urgentAlertFailureText(alert, closing.reason) : undefined;
  const close = (): void => void alerts.close(alert);
  return (
    <section aria-label="Urgent alert" className={cn("overflow-clip rounded-ui-12 border bg-ui-panel", awaits && "flex flex-col tall:max-h-[calc(min(60cqh,100cqh-9rem)-0.5rem)]", alarming ? "border-ui-danger" : "border-ui-border")}>
      <div className={cn("flex min-h-11 shrink-0 items-center gap-2 px-3 py-1", awaits && "top-0 bg-ui-panel tall:sticky")}>
        <BellRingingIcon size={20} weight="fill" aria-hidden className={cn("shrink-0", alarming ? "text-ui-danger" : "text-ui-text-2")} />
        <div className="flex min-w-0 flex-1 flex-wrap items-baseline justify-between gap-x-3">
          <h2 className={cn("text-heading", alarming && "text-ui-danger")}>Urgent alert</h2>
          <AlertSource event={event} />
        </div>
        {!awaits && <IconButton icon={XIcon} label="Close alert" busy={sending} className="-me-2" onClick={close} />}
      </div>
      <Words text={event.content} />
      <div className={cn("flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-t border-ui-border-subtle px-3 pt-2 pb-3 keyboard:pb-2", awaits && "bottom-0 bg-ui-panel tall:sticky")}>
        <div className="w-full keyboard:w-auto keyboard:flex-[1_1_10em]"><AlertState event={event} /></div>
        {failure && <div className="w-full wrap-anywhere"><StatusLine tone="danger">{failure}</StatusLine></div>}
        {awaits && <Button variant="primary" className="w-full keyboard:w-auto" busy={sending} onClick={close}>Got it</Button>}
      </div>
    </section>
  );
};
