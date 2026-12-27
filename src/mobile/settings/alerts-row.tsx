import { BellIcon } from "@phosphor-icons/react";
import { usePhone } from "../app/nav";
import { useStore } from "../data/store";
import { Button } from "../kit/button";
import { StatusLine } from "../kit/status";

/** In the list of chats, until she has decided about alerts and her server knows of it; and when they cannot come, why. */
export const AlertsRow = (): JSX.Element | null => {
  const { messageAlerts: alerts } = usePhone();
  const { is, renewal } = useStore(alerts.state);
  if (typeof renewal === "object" && is !== "on") {
    return <div className="px-4 py-3"><StatusLine action={{ label: "Try again", onClick: () => void alerts.turnOn() }}>Message alerts are not on yet. {renewal.reason}</StatusLine></div>;
  }
  if (is === "off" || (is === "turning-on" && renewal === "running")) {
    return <Button variant="text" busy={is !== "off"} className="mx-1 my-1 self-start text-ui-link" onClick={() => void alerts.turnOn()}><BellIcon />Enable message alerts</Button>;
  }
  return is === "refused"
    ? <p className="px-4 py-3 text-note text-ui-text-2">Alerts aren't available in this browser. Messages still arrive when you open the app.</p>
    : null;
};
