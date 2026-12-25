import { Bar } from "../app/bar";
import { usePhone } from "../app/nav";
import { Body, Header } from "../app/screen";
import type { AlertsState, MessageAlerts } from "../data/message-alerts";
import { useStore } from "../data/store";
import { Button } from "../kit/button";
import { Row } from "../kit/row";
import { AlertCalls } from "./alert-calls";
import { Machines } from "./machines";
import { SendLogLayer, useOpenSendLog } from "./send-log";
import { thingsHaveNotArrived, thingsOwed, timeOfTry } from "./send-log-words";
import { SettingsGroup } from "./settings-group";

const PairingRow = (): JSX.Element => {
  const outdated = useStore(usePhone().outdated);
  return (
    <Row title="Paired with your server" note={outdated
      ? <span className="text-ui-warning">Update AccordAgents on your computer: its server runs an older program than this app.</span>
      : "Chats, replies and alerts come from your own server, with or without your computer."} />
  );
};

const SendLogRow = (): JSX.Element => {
  const { queue, sendLog } = usePhone();
  const openLog = useOpenSendLog();
  const owed = useStore(queue.state, ({ entries }) => thingsOwed(entries));
  const last = useStore(sendLog.failures, ([newest]) => newest?.at);
  const note = owed > 0 ? `${thingsHaveNotArrived(owed)}; it is tried again while the app is open.`
    : last ? `Everything you sent has reached your server. Last failed try ${timeOfTry(last)}.`
    : "Nothing failed to send.";
  return <Row title="Send log" note={note} action={<Button className="me-2" onClick={openLog}>View</Button>} />;
};

const alertsWords = (state: AlertsState): string => {
  switch (state.is) {
    case "off":
      return "When a member replies or needs you.";
    case "denied":
      return "Off. Turn them on for AccordAgents in your phone's settings, under Notifications.";
    case "unsupported":
    case "refused":
      return "Not available in this browser. Messages still arrive when you open the app.";
    case "on":
      if (state.renewal === "running") return "Reconnecting this phone to alerts…";
      if (state.renewal === "done") return "On, and reconnected to this phone just now.";
      return state.renewal ? `On, but reconnecting did not go through. ${state.renewal.reason}` : "On. You hear about replies and questions while the app is closed.";
  }
};

const alertsAction = (state: AlertsState, alerts: MessageAlerts): JSX.Element | undefined => {
  if (state.is === "off") return <Button className="me-2" onClick={() => void alerts.turnOn()}>Turn on</Button>;
  if (state.is === "on") return <Button className="me-2" busy={state.renewal === "running"} onClick={() => void alerts.reconnect()}>Reconnect</Button>;
  return undefined;
};

const AlertsSetting = (): JSX.Element => {
  const { messageAlerts: alerts } = usePhone();
  const state = useStore(alerts.state);
  return <Row title="Message alerts" note={<span role="status">{alertsWords(state)}</span>} action={alertsAction(state, alerts)} />;
};

/** What this phone can change about itself, and nothing more: everything else is set on the computer. */
export const SettingsScreen = (): JSX.Element => {
  const { pairing } = usePhone();
  return (
    <>
      <Header title="Settings" />
      <Body>
        <div className="grid gap-6 p-4">
          <SettingsGroup label="This phone">
            <PairingRow />
            <SendLogRow />
          </SettingsGroup>
          <SettingsGroup label="Notifications">
            <AlertsSetting />
            <AlertCalls />
          </SettingsGroup>
          {/* A phone paired for one chat asks for nothing of the whole account. */}
          {pairing.scope.scope === "device" && <Machines />}
        </div>
      </Body>
      <Bar current="settings" />
      <SendLogLayer />
    </>
  );
};
