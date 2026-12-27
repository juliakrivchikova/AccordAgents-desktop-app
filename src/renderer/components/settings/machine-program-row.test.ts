import assert from "node:assert/strict";
import test from "node:test";

import type { MachineProgramReport } from "../../../shared/machineProgram";
import { machineProgramView } from "./machine-program-row";

const RUNNING = { version: "1.11.24", digest: "d24" };
const release = (version: string) => ({ release: `r-${version}`, version, digest: `d-${version}` });

test("a release swapped back says why and offers Try again only while it is newer than what runs", () => {
  const back: MachineProgramReport = { running: RUNNING, rolledBack: { ...release("1.11.25"), reason: "It did not start 3 times.", log: "boom", at: 1 },
    pending: { version: "1.11.26", digest: "d26", state: "downloading" } };
  const view = machineProgramView(back, "VM");
  assert.equal(view.error, "Version 1.11.25 did not work, so the VM went back to 1.11.24: it did not start 3 times. It is not installed again by itself.");
  assert.deepEqual([view.retry, view.log], [true, { version: "1.11.25", text: "boom" }]);
  // Once a newer one runs, the old swap is history: the row says what comes.
  const later = machineProgramView({ ...back, running: { version: "1.11.25", digest: "d25b" } }, "VM");
  assert.deepEqual([later.error, later.desc], [undefined, "Downloading version 1.11.26…"]);
});

test("Try again says the release installs again until it runs, then the row is back to what it says itself", () => {
  const failed: MachineProgramReport = { running: RUNNING, failed: { ...release("1.11.25"), reason: "No space left.", at: 1 } };
  assert.equal(machineProgramView(failed, "instance").error, "Could not switch to version 1.11.25: no space left.");
  const again: MachineProgramReport = { running: RUNNING, pending: { version: "1.11.25", digest: "d25", state: "installing" } };
  assert.equal(machineProgramView(again, "instance", "1.11.25").desc, "Installing version 1.11.25 again…");
  assert.equal(machineProgramView(again, "instance").desc, "Preparing version 1.11.25…");
});

test("a waiting release says what it waits for in its own words", () => {
  const waiting = (waitsFor?: "server" | "space", reason?: string): string | undefined =>
    machineProgramView({ running: RUNNING, pending: { version: "1.11.25", digest: "d25", state: "waiting", ...(waitsFor ? { waitsFor } : {}), ...(reason ? { reason } : {}) } }, "VM").desc;
  assert.equal(waiting("server"), "Version 1.11.25 waits until the server runs it. The server updates first, after AccordAgents on this computer.");
  assert.equal(waiting("space"), "Version 1.11.25 waits for free space: there is not enough free disk space on the VM to install it.");
  assert.equal(waiting(undefined, "An agent is working."), "Version 1.11.25 waits: an agent is working.");
  assert.equal(machineProgramView({ running: RUNNING }, "VM").desc, "Up to date. Updates install by themselves when no agent is working.");
});
