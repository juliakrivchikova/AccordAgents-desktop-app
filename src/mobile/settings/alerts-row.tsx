import { BellIcon } from "@phosphor-icons/react";
import { usePhone } from "../app/nav";
import { useStore } from "../data/store";
import { Button } from "../kit/button";

/** In the list of chats, until she has decided about alerts; and when they cannot come, why. */
export const AlertsRow = (): JSX.Element | null => {
  const { messageAlerts: alerts } = usePhone();
  const { is } = useStore(alerts.state);
  if (is === "off") {
    return <Button variant="text" className="mx-1 my-1 self-start text-ui-link" onClick={() => void alerts.turnOn()}><BellIcon />Enable message alerts</Button>;
  }
  return is === "refused"
    ? <p className="px-4 py-3 text-note text-ui-text-2">Alerts aren't available in this browser. Messages still arrive when you open the app.</p>
    : null;
};
