import assert from "node:assert/strict";
import test from "node:test";
import type { MachineRecord } from "../../shared/machineLink";
import { awaitMoveOffSsh, type MoveOffSshApp } from "./awsMoveOffSsh";

const TIMING = { waitMs: 600, pollMs: 10, awayResumeMs: 100 };

/** An instance set up over SSH whose move was cut short: its program is
 *  stopped, so the machine never connects until its move is resumed. */
function cutShortInstance(resumeMoves: boolean): { app: MoveOffSshApp; retries: string[]; moved: () => boolean } {
  const retries: string[] = [];
  let updatesItself = false;
  let noted = false;
  const machine = (): MachineRecord => ({
    id: "m-1",
    name: "Cloud run",
    ...(updatesItself ? { lastHello: { maintenance: { updatesItself: true } } } : {})
  }) as MachineRecord;
  const app = {
    cloudRunAwsService: {
      machinesToMove: async () => [machine()],
      noteMachinesMoved: async () => { noted = true; }
    },
    settingsService: { listMachineInstalls: async () => [] },
    machineLinkService: { isMachineConnected: () => updatesItself },
    retryMachineUpdate: async (id: string) => {
      retries.push(id);
      if (resumeMoves) updatesItself = true;
    },
    evaluateMachineUpdates: () => undefined
  } as unknown as MoveOffSshApp;
  return { app, retries, moved: () => noted };
}

test("a machine that stays away while a turn waits for its move has the move resumed once, and the turn goes on", async () => {
  const { app, retries, moved } = cutShortInstance(true);
  const said: string[] = [];
  await awaitMoveOffSsh(app, (message) => said.push(message), "Try again", TIMING);
  assert.deepEqual(retries, ["m-1"], "the cut-short move is resumed over SSH once");
  assert.ok(moved(), "the moved instance is noted");
  assert.deepEqual(said, ["Waiting for your cloud machine to connect…"]);
});

test("a machine that stays away after its resumed move is not resumed again, and the turn ends with why", async () => {
  const { app, retries } = cutShortInstance(false);
  await assert.rejects(awaitMoveOffSsh(app, () => undefined, "Try again", TIMING), /did not connect to your server/);
  assert.deepEqual(retries, ["m-1"]);
});
