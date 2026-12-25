import { useCallback, useContext, useEffect, useState } from "react";
import type { HubMachineStatus } from "../../shared/hubProtocol";
import { ScreenContext, usePhone } from "../app/nav";
import { Button } from "../kit/button";
import { Row } from "../kit/row";
import { failureOf } from "../protocol/failures";
import { shortAge } from "../view/time";
import { SettingsGroup } from "./settings-group";

const READ_AGAIN_MS = 15_000;

/** Read while Settings is in front of her. Without a connection the last ones stay. */
const useMachines = () => {
  const { server } = usePhone();
  const { top } = useContext(ScreenContext);
  const [machines, setMachines] = useState<readonly HubMachineStatus[]>([]);
  const read = useCallback(() => {
    server.machines().then(setMachines, (error: unknown) => console.warn("The machines were not read.", error));
  }, [server]);
  useEffect(() => {
    if (!top) return;
    read();
    const timer = setInterval(() => { if (document.visibilityState === "visible") read(); }, READ_AGAIN_MS);
    return () => clearInterval(timer);
  }, [read, top]);
  return { machines, read };
};

/** What came of her tap on Wake, until the server knows something newer of the machine. */
interface Woken {
  says: string;
  asking: boolean;
  machine: HubMachineStatus;
}

const isNews = (now: HubMachineStatus, then: HubMachineStatus): boolean => now.lastSeenAt !== then.lastSeenAt || now.wakeError !== then.wakeError;

const stateOf = ({ waking, wakeError, lastSeenAt }: HubMachineStatus): string => {
  if (waking) return "Starting… It appears once its runtime connects.";
  if (wakeError) return wakeError;
  if (!lastSeenAt) return "Asleep? Wake it to keep working.";
  const age = shortAge(lastSeenAt, Date.now());
  return age === "now" ? "Last seen just now." : `Last seen ${age} ago.`;
};

const wakeProblem = (error: unknown): string => {
  const failure = failureOf(error);
  return failure.cause === "network" ? "Could not reach your server: check the phone's connection and try again." : failure.reason;
};

/** Her machines, once the server has named any. It wakes one itself when work waits for it; the button asks it to now. */
export const Machines = (): JSX.Element | null => {
  const { server } = usePhone();
  const { machines, read } = useMachines();
  const [woken, setWoken] = useState<Record<string, Woken>>({});
  if (machines.length === 0) return null;
  const wake = async (machine: HubMachineStatus): Promise<void> => {
    const note = (says: string, asking: boolean): void => setWoken((all) => ({ ...all, [machine.machineId]: { says, asking, machine } }));
    note("Asking your server to start the machine…", true);
    note(await server.wakeMachine(machine.machineId).catch(wakeProblem), false);
    read();
  };
  return (
    <SettingsGroup label="Machines">
      {machines.map((machine) => {
        const last = woken[machine.machineId];
        const own = last && (last.asking || !isNews(machine, last.machine)) ? last : undefined;
        const waking = own?.asking || machine.waking;
        return (
          <Row key={machine.machineId} title={<span dir="auto">{machine.name || "Cloud machine"}</span>} note={<span role="status">{own?.says ?? stateOf(machine)}</span>}
            action={machine.canWake && <Button className="me-2" disabled={waking} onClick={() => void wake(machine)}>{waking ? "Waking…" : "Wake"}</Button>} />
        );
      })}
    </SettingsGroup>
  );
};
