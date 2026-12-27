import { useState } from "react";
import type { HubMachineStatus } from "../../shared/hubProtocol";
import { formatCompactRelativeTime } from "../../shared/timeWords";
import { usePhone } from "../app/nav";
import { Button } from "../kit/button";
import { useNow } from "../kit/now";
import { Row } from "../kit/row";
import { StatusLine } from "../kit/status";
import { failureOf } from "../protocol/failures";
import { SettingsGroup } from "./settings-group";

/** What came of her tap on Wake, until the server knows something newer of the machine. That an old failure is gone comes of the tap itself. */
interface Woken {
  says: string;
  asking?: boolean;
  failed?: boolean;
  machine: HubMachineStatus;
}

const isNews = (now: HubMachineStatus, then: HubMachineStatus): boolean => now.lastSeenAt !== then.lastSeenAt || (now.wakeError !== undefined && now.wakeError !== then.wakeError);

const stateOf = ({ waking, wakeError, lastSeenAt, canWake }: HubMachineStatus, now: number): string => {
  if (waking) return "Starting… It appears once its runtime connects.";
  if (wakeError) return wakeError;
  if (!lastSeenAt) return canWake ? "Asleep? Wake it to keep working." : "This machine has never connected to your server.";
  const age = formatCompactRelativeTime(lastSeenAt, now);
  return age === "now" ? "Last seen just now." : `Last seen ${age} ago.`;
};

const wakeProblem = (error: unknown): string => {
  const failure = failureOf(error);
  return failure.cause === "network" ? "Could not reach your server: check the phone's connection and try again." : failure.reason;
};

/** Her machines, once the server has named any. It wakes one itself when work waits for it; the button asks it to now. */
export const Machines = ({ machines }: { machines: readonly HubMachineStatus[] }): JSX.Element | null => {
  const { server, account } = usePhone();
  const now = useNow(15_000);
  const [woken, setWoken] = useState<Record<string, Woken>>({});
  if (machines.length === 0) return null;
  const wake = async (machine: HubMachineStatus): Promise<void> => {
    const note = (last: Omit<Woken, "machine">): void => setWoken((all) => ({ ...all, [machine.machineId]: { ...last, machine } }));
    note({ says: "Asking your server to start the machine…", asking: true });
    note(await server.wakeMachine(machine.machineId).then((says) => ({ says }), (error: unknown) => ({ says: wakeProblem(error), failed: true })));
    account.read();
  };
  return (
    <SettingsGroup label="Machines">
      {machines.map((machine) => {
        const last = woken[machine.machineId];
        const own = last && (last.asking || !isNews(machine, last.machine)) ? last : undefined;
        const waking = own?.asking || machine.waking;
        const failed = own ? own.failed : !waking && machine.wakeError;
        return (
          <Row key={machine.machineId} title={<span dir="auto">{machine.name || "Cloud machine"}</span>} note={<StatusLine tone={failed ? "danger" : "quiet"}>{own?.says ?? stateOf(machine, now)}</StatusLine>}
            action={machine.canWake && <Button className="my-2 me-2" disabled={waking} onClick={() => void wake(machine)}>{waking ? "Waking…" : "Wake"}</Button>} />
        );
      })}
    </SettingsGroup>
  );
};
