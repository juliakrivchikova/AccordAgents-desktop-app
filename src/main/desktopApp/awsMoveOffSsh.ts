import { machineThroughServer } from "../../shared/machineLink";
import type { DesktopApp } from "./desktopApp";

/** What waiting for the one-time move needs of the desktop. */
export type MoveOffSshApp = Pick<DesktopApp, "cloudRunAwsService" | "settingsService" | "machineLinkService" | "retryMachineUpdate" | "evaluateMachineUpdates">;

export interface MoveOffSshTiming {
  /** How long a turn waits for the move: the program and its watchdog are
   *  copied and built on the machine. */
  waitMs: number;
  pollMs: number;
  /** How long the machine stays away before its move is resumed over SSH. */
  awayResumeMs: number;
}

const MOVE_TIMING: MoveOffSshTiming = { waitMs: 20 * 60_000, pollMs: 5_000, awayResumeMs: 60_000 };

/**
 * An instance set up over SSH by an earlier version: its machines move to the
 * server once each is connected and idle, by their automatic update, the last
 * time SSH reaches them (agreement «единый механизм…», 2.9). A turn and the
 * setup on the AWS page wait for that instead of reaching the machine over
 * SSH as they once did. `again` says how to try again after a timeout.
 */
export async function awaitMoveOffSsh(desktopApp: MoveOffSshApp, say: (message: string) => void, again: string, timing: MoveOffSshTiming = MOVE_TIMING): Promise<void> {
  const startedAt = new Date().toISOString();
  const deadline = Date.now() + timing.waitMs;
  let said = "";
  let retried = false;
  let awaySince: number | undefined;
  let resumed = false;
  const tell = (message: string): void => { if (message !== said) { said = message; say(message); } };
  for (;;) {
    const machines = await desktopApp.cloudRunAwsService.machinesToMove();
    if (!machines) return;
    if (!machines.length) {
      throw new Error("This computer has no machine on this AWS instance, and an instance set up over SSH by an earlier version cannot take one any more.");
    }
    const waiting = machines.filter((machine) => !machineThroughServer(machine));
    if (!waiting.length) {
      await desktopApp.cloudRunAwsService.noteMachinesMoved();
      return;
    }
    const installs = await desktopApp.settingsService.listMachineInstalls();
    const connected = waiting.every((machine) => desktopApp.machineLinkService?.isMachineConnected(machine.id));
    for (const machine of waiting) {
      const last = installs.find((record) => record.machineId === machine.id)?.lastOperation;
      if (last?.phase !== "error" && last?.phase !== "needs-attention") continue;
      // An attempt that failed while this turn waited is its answer; one
      // that failed before is tried again, as its Retry would.
      if (last.updatedAt > startedAt) throw new Error(`The program on your cloud machine could not be updated: ${last.error ?? last.message}`);
      if (connected && !retried) void desktopApp.retryMachineUpdate?.(machine.id);
    }
    retried ||= connected;
    // A move cut short (the desktop closed or SSH dropped mid-drain) can leave
    // the program stopped, and then the machine never connects: once it has
    // stayed away a while, its move is resumed over SSH, once, as Reconnect
    // on the AWS page does (2.9).
    awaySince = connected ? undefined : awaySince ?? Date.now();
    if (awaySince !== undefined && !resumed && Date.now() - awaySince >= timing.awayResumeMs) {
      resumed = true;
      for (const machine of waiting) {
        if (!desktopApp.machineLinkService?.isMachineConnected(machine.id)) void desktopApp.retryMachineUpdate?.(machine.id);
      }
    }
    tell(connected ? "Updating the program on your cloud machine to work through your server…" : "Waiting for your cloud machine to connect…");
    if (connected) desktopApp.evaluateMachineUpdates?.();
    if (Date.now() >= deadline) {
      throw new Error(connected
        ? `The program on your cloud machine is still being updated. ${again} in a few minutes.`
        : "Your cloud machine did not connect to your server. Check it in Settings → Machines → AWS instance.");
    }
    await new Promise((resolve) => setTimeout(resolve, timing.pollMs));
  }
}
