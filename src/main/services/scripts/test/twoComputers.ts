import type test from "node:test";
import type { MachineScriptsOperation } from "../../../../shared/machineLink";
import { handleScriptsOperation } from "../../scripts";
import { ScriptHub } from "../../scriptHub";
import { harness } from "./scriptHarness";

/** The User's computer and one machine ("box"), each with its own scheduled
 *  tasks, and the desktop's hub between them. What crosses the link is
 *  carried as JSON, as the real one carries it. */
export async function twoComputers(t: test.TestContext, platform: NodeJS.Platform = "darwin") {
  const desktop = await harness(t, { platform });
  const machine = await harness(t, { hostId: "machine:box-origin", hostLabel: "Box", hostPhrase: "the machine Box", platform: "linux" });
  const link = {
    connected: true,
    movesSupported: true,
    /** Breaks a request before the machine does it, or its answer after. */
    breaks: undefined as ((operation: MachineScriptsOperation) => "before" | "after" | undefined) | undefined
  };
  const hub = new ScriptHub(desktop.service, () => ({
    scriptHosts: () => [{ machineId: "box", name: "Box", connected: link.connected, supported: true, movesSupported: link.movesSupported }],
    scriptsRequest: async (_machineId, operation) => {
      const broken = link.breaks?.(operation);
      if (!link.connected || broken === "before") throw new Error("The machine is not connected.");
      const result = await handleScriptsOperation(machine.service, JSON.parse(JSON.stringify(operation)) as MachineScriptsOperation);
      if (broken === "after") throw new Error("The machine did not answer.");
      return result === undefined ? undefined : JSON.parse(JSON.stringify(result)) as unknown;
    }
  }));
  return { desktop, machine, hub, link };
}
