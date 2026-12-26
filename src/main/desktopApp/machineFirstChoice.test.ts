import assert from "node:assert/strict";
import test from "node:test";
import type { MachineLinkStatus } from "../../shared/machineLink";
import type { DesktopApp } from "./desktopApp";
import { copyChosenProjects, resumeProjectCopies } from "./machineFirstChoice";

test("a project the machine refuses is left to its first chat; those it was away for are copied when it is back", async () => {
  let connected = true;
  let left = ["/site", "/api", "/docs"];
  let changed: (machines: MachineLinkStatus[]) => void = () => undefined;
  const resumed: string[] = [];
  const app = {
    settingsService: {
      getMachineSharing: async () => ({ projectsToCopy: left }),
      settleProjectCopies: async (_id: string, projects: string[]) => { left = left.filter((item) => !projects.includes(item)); }
    },
    cloudRunPreparation: {
      prepareProject: async (_id: string, project: string) => {
        if (project === "/site") throw new Error("Not a git repository.");
        connected = false;
        throw new Error("The machine is not connected.");
      }
    },
    machineLinkService: {
      isMachineConnected: () => connected, machineSupports: () => true,
      onStatus: (listener: typeof changed) => { changed = listener; return () => undefined; }
    },
    remoteVmSetup: { resumeCopies: (id: string) => { resumed.push(id); } },
    debugLogService: { write: async () => undefined }
  } as unknown as DesktopApp;
  const status = async (up: boolean): Promise<void> => {
    changed([{ machineId: "vm-1", name: "VM", connected: up }]);
    await new Promise((resolve) => setTimeout(resolve, 0));
  };
  await assert.rejects(copyChosenProjects(app, "vm-1", left, () => undefined), /not connected/);
  assert.deepEqual(left, ["/api", "/docs"]);

  resumeProjectCopies(app);
  await status(false);
  await status(true);
  await status(true);
  assert.deepEqual(resumed, ["vm-1"], "once per connection");
  await status(false);
  left = [];
  await status(true);
  assert.deepEqual(resumed, ["vm-1"], "nothing left, nothing started");
});
