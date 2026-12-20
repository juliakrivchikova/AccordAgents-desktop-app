import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { MachineStartsResponse } from "../../shared/machineDiskKey";
import type { HubClient } from "./hubClient";
import { MachineStartsWatch } from "./machineStartsWatch";

const START = {
  requestId: "r1", deviceId: "dev-lena", machineName: "Lena", requestedAt: "2026-12-20T09:41:00.000Z", address: "85.12.4.7",
  addressChanged: true, startHash: "h1"
};
const EVENT = { eventId: "e1", deviceId: "dev-lena", machineName: "Lena", kind: "copy-while-running" as const, at: "2026-12-20T09:42:00.000Z", address: "85.12.4.9" };

function watch(options: { answers: Array<MachineStartsResponse | Promise<MachineStartsResponse>>; removeFails?: boolean; liveOnRemove?: boolean; toldPath?: string }) {
  const notices: string[] = [];
  const removed: string[] = [];
  const posted: string[] = [];
  let reads = 0;
  const client = {
    machineStarts: () => options.answers[Math.min(reads++, options.answers.length - 1)]!,
    removeMachineByDevice: async (deviceId: string) => {
      posted.push(deviceId);
      if (options.removeFails) throw new Error("server down");
      // The server tells this computer live that the machine was removed.
      if (options.liveOnRemove) void machines.refresh();
    }
  } as unknown as HubClient;
  const machines = new MachineStartsWatch({
    client: () => client,
    // A machine removed here is gone from this computer's machines.
    machines: async () => [{ id: "m-lena", deviceId: "dev-lena", online: false }].filter((machine) => !removed.includes(machine.id)),
    notify: (notice) => notices.push(notice.title),
    finishRemoval: async (machineId) => { await new Promise((resolve) => setImmediate(resolve)); removed.push(machineId); },
    log: () => undefined,
    ...(options.toldPath ? { toldPath: options.toldPath } : {}),
    pollMs: 3_600_000
  });
  return { machines, notices, removed, posted };
}

const answer = (part: Partial<MachineStartsResponse>): MachineStartsResponse => ({ ok: true, requests: [], events: [], ...part });

test("each start and each copy's event is told once, however often it is read; a confirmed start is not", async () => {
  const stand = watch({ answers: [answer({ requests: [START, { ...START, requestId: "r0", confirmedAt: "2026-12-20T09:40:00.000Z" }], events: [EVENT] })] });
  await stand.machines.refresh();
  await stand.machines.refresh();
  assert.deepEqual(stand.notices, ["“Lena” is waiting for start confirmation", "A copy of “Lena” tried to start while the machine is running"]);
  const view = stand.machines.view();
  assert.deepEqual(view.requests.map((request) => [request.requestId, request.machineId, request.online]), [["r1", "m-lena", false], ["r0", "m-lena", false]]);
});

test("a removal made on the phone is finished here once, also when reads overlap", async () => {
  const stand = watch({ answers: [answer({ removals: [{ deviceId: "dev-lena", requestedAt: "2026-12-20T09:43:00.000Z" }] })] });
  await Promise.all([stand.machines.refresh(), stand.machines.refresh(), stand.machines.refresh()]);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(stand.removed, ["m-lena"]);
});

test("what the server before said is dropped when the server changes mid-read", async () => {
  let release: (value: MachineStartsResponse) => void = () => undefined;
  const late = new Promise<MachineStartsResponse>((resolve) => { release = resolve; });
  const stand = watch({ answers: [late, answer({})] });
  const reading = stand.machines.refresh();
  stand.machines.serverChanged();
  release(answer({ requests: [START] }));
  await reading;
  await stand.machines.refresh();
  assert.deepEqual(stand.machines.view().requests, []);
  assert.deepEqual(stand.notices, []);
  stand.machines.stop();
});

test("Remove machine… on a card removes a known machine here even when the server cannot be reached; an unknown one says why", async () => {
  const stand = watch({ answers: [answer({})], removeFails: true });
  await stand.machines.remove("dev-lena");
  assert.deepEqual([stand.posted, stand.removed], [["dev-lena"], ["m-lena"]]);
  await assert.rejects(stand.machines.remove("dev-other"), /server down/);
  assert.deepEqual(stand.removed, ["m-lena"]);
});

test("Remove machine… on a card removes once, though the server's live word about it comes meanwhile", async () => {
  const stand = watch({ answers: [answer({ removals: [{ deviceId: "dev-lena", requestedAt: "2026-12-20T09:43:00.000Z" }] })], liveOnRemove: true });
  await stand.machines.remove("dev-lena");
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(stand.removed, ["m-lena"]);
});

test("a start or a copy's event told before the app restarted is not told again; a new one is", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "machine-starts-told-"));
  const toldPath = path.join(dir, "hub", "told.json");
  const first = watch({ answers: [answer({ requests: [START], events: [EVENT] })], toldPath });
  await first.machines.refresh();
  const again = watch({ answers: [answer({ requests: [START, { ...START, requestId: "r2", addressChanged: false }], events: [EVENT] })], toldPath });
  await again.machines.refresh();
  assert.deepEqual([first.notices.length, again.notices], [2, ["“Lena” is waiting for start confirmation"]]);
  await rm(dir, { recursive: true, force: true });
});
