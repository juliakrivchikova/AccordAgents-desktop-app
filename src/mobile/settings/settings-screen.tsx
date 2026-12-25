import { useContext, useEffect } from "react";
import { Bar } from "../app/bar";
import { ScreenContext, useNav, usePhone } from "../app/nav";
import { Body, Header } from "../app/screen";
import type { AlertsState, MessageAlerts } from "../data/message-alerts";
import { useStore } from "../data/store";
import { Button } from "../kit/button";
import { Row } from "../kit/row";
import { isOwed } from "../queue/entry";
import { AlertCalls } from "./alert-calls";
import { Machines } from "./machines";
import { SendLogLayer } from "./send-log";
import { timeOfTry, whatArrived } from "./send-log-words";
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
  const nav = useNav();
  const { queue, sendLog } = usePhone();
  const { entries } = useStore(queue.state);
  const failures = useStore(sendLog.failures);
  const last = failures.reduce((latest, { at }) => at > latest ? at : latest, "");
  const note = failures.length === 0 && entries.every((entry) => !isOwed(entry)) ? "Nothing failed to send." : `${whatArrived(entries, failures)}${last ? ` Last failed try ${timeOfTry(last)}.` : ""}`;
  return <Row title="Send log" note={note} action={<Button className="my-2 me-2" onClick={() => nav.show({ name: "send-log" })}>View</Button>} />;
};

const alertsWords = ({ is, renewal }: AlertsState): string => {
  const failed = typeof renewal === "object" ? renewal.reason : undefined;
  switch (is) {
    case "off":
    case "turning-on":
      if (failed) return `Not on yet. ${failed}`;
      return is === "off" ? "When a member replies or needs you." : "Turning on message alerts…";
    case "denied":
      return "Off. Turn them on for AccordAgents in your phone's settings, under Notifications.";
    case "unsupported":
    case "refused":
      return "Not available in this browser. Messages still arrive when you open the app.";
    case "on":
      if (renewal === "running") return "Reconnecting this phone to alerts…";
      if (renewal === "done") return "On, and reconnected to this phone just now.";
      return failed ? `On, but reconnecting did not go through. ${failed}` : "On. You hear about replies and questions while the app is closed.";
  }
};

const alertsAction = ({ is, renewal }: AlertsState, alerts: MessageAlerts): JSX.Element | undefined => {
  const failed = typeof renewal === "object";
  switch (is) {
    case "off":
    case "turning-on":
      return <Button className="my-2 me-2" busy={is === "turning-on" && !failed} onClick={() => void alerts.turnOn()}>{failed ? "Try again" : "Turn on"}</Button>;
    case "on":
      return <Button className="my-2 me-2" busy={renewal === "running"} onClick={alerts.reconnect}>Reconnect</Button>;
    case "denied":
    case "unsupported":
    case "refused":
      return undefined;
  }
};

const AlertsSetting = (): JSX.Element => {
  const { messageAlerts: alerts } = usePhone();
  const state = useStore(alerts.state);
  return <Row title="Message alerts" note={<span role="status">{alertsWords(state)}</span>} action={alertsAction(state, alerts)} />;
};

/** What this phone can change about itself, and nothing more: everything else is set on the computer. */
export const SettingsScreen = (): JSX.Element => {
  const { account } = usePhone();
  const { top } = useContext(ScreenContext);
  const { machines = [], callFrom } = useStore(account.state) ?? {};
  useEffect(() => {
    if (top) account.read();
  }, [account, top]);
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
            {callFrom && <AlertCalls number={callFrom} />}
          </SettingsGroup>
          <Machines machines={machines} />
        </div>
      </Body>
      <Bar current="settings" />
      <SendLogLayer />
    </>
  );
};
