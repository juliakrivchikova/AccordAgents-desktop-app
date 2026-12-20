import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import { MachineOperations } from "./machineOperations";
import type { MachineConnection } from "./types";

/** A machine of this computer that greeted with `project.copy`, and what is
 *  sent to it. */
function stand() {
  const sent: Array<{ type: string; input?: { kind: string } }> = [];
  const connection = {
    record: { id: "m-1", name: "Mac VM", lastHello: { maintenance: { operations: ["project.copy"] } } },
    pairing: { issuer: { originId: "desktop-1" } },
    machineDeviceId: "device-m",
    helloSeen: true,
    pendingOperations: new Map()
  } as unknown as MachineConnection;
  const operations = new MachineOperations({
    machineConnections: { connections: new Map([["m-1", connection]]), emitter: new EventEmitter(), machineRecord: () => undefined },
    machineMessages: { send: async (_connection: MachineConnection, body: { type: string; input?: { kind: string } }) => { sent.push(body); } },
    settingsPublication: {}
  } as never, {
    now: () => new Date(),
    options: { desktopDeviceId: "desktop-1" },
    debugLogs: { write: async () => undefined }
  } as never);
  return { operations, connection, sent };
}

const COPY = { op: "project.copy", copy: { copyId: "c", slug: "app", bytes: 1, sha256: "x", pieceBytes: 1 } } as never;

test("Stop ends an operation of a machine that dropped off at once, not after its silence", async () => {
  const s = stand();
  const stop = new AbortController();
  const started = Date.now();
  const operation = s.operations.operate("m-1", COPY, { signal: stop.signal, silenceMs: 15 * 60_000 });
  await new Promise((resolve) => setImmediate(resolve));
  (s.connection as { machineDeviceId?: string }).machineDeviceId = undefined;
  stop.abort();
  await assert.rejects(operation, /Stopped/);
  assert.ok(Date.now() - started < 1_000);
  assert.equal(s.connection.pendingOperations.size, 0);
});

test("Stop of a connected machine asks it to cancel and ends with its answer", async () => {
  const s = stand();
  const stop = new AbortController();
  const operation = s.operations.operate("m-1", COPY, { signal: stop.signal });
  await new Promise((resolve) => setImmediate(resolve));
  stop.abort();
  await new Promise((resolve) => setImmediate(resolve));
  assert.ok(s.sent.some((body) => body.type === "machine.maintenance.input" && body.input?.kind === "cancel"));
  const [requestId] = [...s.connection.pendingOperations.keys()];
  s.operations.receiveResult(s.connection, { type: "machine.maintenance.result", requestId, ok: false, end: "cancelled", error: "" } as never);
  await assert.rejects(operation, /Stopped/);
});
