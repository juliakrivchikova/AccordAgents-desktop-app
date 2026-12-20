import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { HubHttpError, type HubClient } from "../main/services/hubClient";
import { createDeviceIdentity } from "../main/services/deviceIdentity";
import type { MachineDiskKeyRecord } from "../shared/machineDiskKey";
import type { MachineServerAddress } from "../shared/machineLink";
import { SERVER_MOVED_FROM_FILE, SERVER_MOVING_FILE, ServerMoveRefused, abandonCutShortMove, finishCutShortMove, finishServerMove, moveToServer, namesAnotherServer } from "./serverMove";
import { DiskHelperRefused } from "./diskPass";

/**
 * A machine whose owner's server moved (agreement «единый механизм…», 2.2;
 * on disk encryption, §11): it keeps its disk key record on the new server
 * and moves only once that record is exactly its own and opens its key; the
 * server it left forgets the record once it started on the new one.
 */
const hex = (c: string) => c.repeat(64);
const record: MachineDiskKeyRecord = { generation: 3, confirmKey: hex("c"), wrappedKey: hex("d") };
const oldServer: MachineServerAddress = { url: "https://old.example", hubId: "hub-old", hubKey: "b2xk" };
const newServer: MachineServerAddress = { url: "https://new.example", hubId: "hub-new", hubKey: "bmV3" };

async function stand(t: test.TestContext, options: { encrypted: boolean; kept?: MachineDiskKeyRecord; next?: boolean; role?: string; boot?: "cut" | "refused" | "partly" }) {
  const dir = await mkdtemp(path.join(tmpdir(), "machine-move-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const enrollmentPath = path.join(dir, "enrollment.json");
  await writeFile(enrollmentPath, JSON.stringify({ version: 1, purpose: "machine-host", rendezvousId: "room", hubUrl: oldServer.url, hubId: oldServer.hubId, hubKey: oldServer.hubKey }));
  const identity = createDeviceIdentity(new Date().toISOString());
  const helperCalls: string[][] = [];
  let moved: MachineDiskKeyRecord | undefined;
  const current = { machineDiskKey: async () => ({ ok: true, current: record, ...(options.next ? { next: { ...record, generation: 4 } } : {}) }) } as unknown as HubClient;
  const next = {
    me: async () => ({ deviceId: identity.originId, role: options.role ?? "machine", name: "VM" }),
    moveMachineDiskKey: async (value: MachineDiskKeyRecord) => { moved = value; return { ok: true }; },
    machineDiskKey: async () => ({ ok: true, current: options.kept ?? moved })
  } as unknown as HubClient;
  const move = () => moveToServer({
    target: newServer, enrollmentPath, userDataDir: dir, identity: async () => identity, current, encrypted: options.encrypted,
    helper: (args) => {
      helperCalls.push(args);
      if (args[0] !== "disk-server" || !options.boot) return Promise.resolve("");
      // Cut short there (the VM lost power), refused by the root helper before it wrote anything, or timed out.
      if (options.boot === "partly") return Promise.reject(new Error("The root helper timed out."));
      return options.boot === "cut" ? new Promise<string>(() => undefined) : Promise.reject(new DiskHelperRefused("Not a server."));
    }, log: () => undefined, client: () => next
  });
  const enrollment = async () => JSON.parse(await readFile(enrollmentPath, "utf8")) as Record<string, unknown>;
  return { dir, enrollmentPath, move, enrollment, helperCalls, moved: () => moved, identity };
}

test("a machine moves to the server its document names, by its address", () => {
  assert.equal(namesAnotherServer({ hubUrl: "https://old.example/" }, newServer), true);
  assert.equal(namesAnotherServer({ hubUrl: "https://new.example/" }, newServer), false, "the same address, written with a slash");
  assert.equal(namesAnotherServer({ hubUrl: "https://old.example" }, undefined), false);
});

test("an encrypted machine keeps its record on the new server, checks it, names the new server on its boot, then in its enrollment", async (t) => {
  const machine = await stand(t, { encrypted: true });
  await machine.move();
  assert.deepEqual(machine.moved(), record);
  assert.deepEqual(machine.helperCalls, [
    ["disk-pass-check", "3", record.confirmKey, record.wrappedKey],
    ["disk-server", newServer.url, newServer.hubId, newServer.hubKey]
  ]);
  const enrollment = await machine.enrollment();
  assert.deepEqual([enrollment.hubUrl, enrollment.hubId, enrollment.hubKey, enrollment.rendezvousId], [newServer.url, newServer.hubId, newServer.hubKey, "room"]);
  assert.deepEqual(JSON.parse(await readFile(path.join(machine.dir, SERVER_MOVED_FROM_FILE), "utf8")), oldServer, "kept until the old server forgot its record");
});

test("a move cut short once its boot named the new server ends as the program starts again, before it reaches either server; a refused one leaves nothing to end", async (t) => {
  const machine = await stand(t, { encrypted: true, boot: "cut" });
  void machine.move();
  while (!machine.helperCalls.some((args) => args[0] === "disk-server")) await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal((await machine.enrollment()).hubUrl, oldServer.url, "cut short: its enrollment names the old server");
  const calls: string[][] = [];
  const finish = () => finishCutShortMove({ enrollmentPath: machine.enrollmentPath, userDataDir: machine.dir, helper: async (args) => { calls.push(args); return ""; }, log: () => undefined });
  assert.equal(await finish(), true);
  assert.deepEqual(calls, [["disk-server", newServer.url, newServer.hubId, newServer.hubKey]]);
  assert.equal((await machine.enrollment()).hubUrl, newServer.url);
  assert.deepEqual(JSON.parse(await readFile(path.join(machine.dir, SERVER_MOVED_FROM_FILE), "utf8")), oldServer);
  assert.equal(await finish(), false, "nothing left to end");
  // Its owner named the server it is on again before it ended: given up.
  const given = await stand(t, { encrypted: true, boot: "cut" });
  void given.move();
  while (!given.helperCalls.some((args) => args[0] === "disk-server")) await new Promise((resolve) => setTimeout(resolve, 5));
  const back: string[][] = [];
  await abandonCutShortMove({ enrollmentPath: given.enrollmentPath, userDataDir: given.dir, helper: async (args) => { back.push(args); return ""; }, log: () => undefined });
  assert.deepEqual(back, [["disk-server", oldServer.url, oldServer.hubId, oldServer.hubKey]], "its boot names the server it is on");
  assert.equal(existsSync(path.join(given.dir, SERVER_MOVING_FILE)), false);
  assert.equal((await given.enrollment()).hubUrl, oldServer.url);
  // Timed out (or stopped part-way through /boot): its intent stays, to be finished or given up.
  const partly = await stand(t, { encrypted: true, boot: "partly" });
  await assert.rejects(partly.move(), /timed out/);
  assert.equal(existsSync(path.join(partly.dir, SERVER_MOVING_FILE)), true);
  assert.equal((await partly.enrollment()).hubUrl, oldServer.url);
  // Given up and then cut short itself: it ends on the server it is on, which is never asked to forget its record.
  await assert.rejects(abandonCutShortMove({ enrollmentPath: partly.enrollmentPath, userDataDir: partly.dir, helper: async () => { throw new Error("cut"); }, log: () => undefined }));
  const ended: string[][] = [];
  assert.equal(await finishCutShortMove({ enrollmentPath: partly.enrollmentPath, userDataDir: partly.dir, helper: async (args) => { ended.push(args); return ""; }, log: () => undefined }), true);
  assert.deepEqual(ended, [["disk-server", oldServer.url, oldServer.hubId, oldServer.hubKey]]);
  assert.equal((await partly.enrollment()).hubUrl, oldServer.url);
  assert.equal(existsSync(path.join(partly.dir, SERVER_MOVED_FROM_FILE)), false);
  const refused = await stand(t, { encrypted: true, boot: "refused" });
  await assert.rejects(refused.move(), /Not a server/);
  assert.equal(existsSync(path.join(refused.dir, SERVER_MOVING_FILE)), false);
  assert.equal((await refused.enrollment()).hubUrl, oldServer.url);
  // Refused, but a move before it is unfinished: that one may have written /boot, so the intent stays.
  const after = await stand(t, { encrypted: true, boot: "refused" });
  await writeFile(path.join(after.dir, SERVER_MOVING_FILE), JSON.stringify({ target: newServer, movedFrom: oldServer }));
  await assert.rejects(after.move(), /Not a server/);
  assert.equal(existsSync(path.join(after.dir, SERVER_MOVING_FILE)), true);
});

test("the server it leaves is noted before its enrollment names the new one; a note that cannot be written keeps the move unfinished", async (t) => {
  const machine = await stand(t, { encrypted: true });
  const note = path.join(machine.dir, SERVER_MOVED_FROM_FILE);
  await mkdir(`${note}.moving`);
  await assert.rejects(machine.move());
  assert.equal((await machine.enrollment()).hubUrl, oldServer.url, "its enrollment still names the server it is on");
  assert.equal(existsSync(path.join(machine.dir, SERVER_MOVING_FILE)), true);
  await rm(`${note}.moving`, { recursive: true });
  assert.equal(await finishCutShortMove({ enrollmentPath: machine.enrollmentPath, userDataDir: machine.dir, helper: async () => "", log: () => undefined }), true);
  assert.equal((await machine.enrollment()).hubUrl, newServer.url);
  assert.deepEqual(JSON.parse(await readFile(note, "utf8")), oldServer);
});

test("a record the new server keeps otherwise, a change of pass midway, or a server that does not know it as a machine: it stays", async (t) => {
  for (const [options, refusal] of [
    [{ encrypted: true, kept: { ...record, wrappedKey: hex("e") } }, ServerMoveRefused],
    [{ encrypted: true, next: true }, /not finished/],
    [{ encrypted: false, role: "phone" }, ServerMoveRefused]
  ] as const) {
    const machine = await stand(t, options);
    await assert.rejects(machine.move(), refusal);
    assert.equal((await machine.enrollment()).hubUrl, oldServer.url, "its enrollment still names the server it is on");
    assert.ok(!machine.helperCalls.some((call) => call[0] === "disk-server"), "its boot still names it too");
    assert.equal(existsSync(path.join(machine.dir, SERVER_MOVED_FROM_FILE)), false);
  }
});

test("a machine whose disk is not encrypted only names the new server", async (t) => {
  const machine = await stand(t, { encrypted: false });
  await machine.move();
  assert.equal(machine.moved(), undefined);
  assert.deepEqual(machine.helperCalls, []);
  assert.equal((await machine.enrollment()).hubUrl, newServer.url);
  assert.equal(existsSync(path.join(machine.dir, SERVER_MOVED_FROM_FILE)), false, "no key record to forget");
});

test("started on the new server, the server it left forgets its record; asked again until it did, unless it no longer knows the machine", async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "machine-move-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const identity = createDeviceIdentity(new Date().toISOString());
  const file = path.join(dir, SERVER_MOVED_FROM_FILE);
  const asked: string[] = [];
  const finish = (answer: () => Promise<{ ok: boolean }>, serverUrl = newServer.url) => finishServerMove({
    userDataDir: dir, identity: async () => identity, log: () => undefined, serverUrl,
    client: (server) => ({ forgetMachineDiskKey: async () => { asked.push(server.url); return answer(); } }) as unknown as HubClient
  });
  assert.equal(await finish(async () => ({ ok: true })), true, "nothing to do");
  assert.deepEqual(asked, []);
  await writeFile(file, JSON.stringify(oldServer));
  assert.equal(await finish(async () => { throw new HubHttpError(503, "down"); }), false);
  assert.equal(existsSync(file), true);
  assert.equal(await finish(async () => ({ ok: true })), true);
  assert.equal(existsSync(file), false);
  await writeFile(file, JSON.stringify(oldServer));
  assert.equal(await finish(async () => { throw new HubHttpError(401, "unknown device"); }), true, "a server that no longer knows it holds nothing of it");
  assert.deepEqual(asked, [oldServer.url, oldServer.url, oldServer.url]);
  // Still on the server it noted (its enrollment never switched): that one keeps its record.
  await writeFile(file, JSON.stringify(oldServer));
  assert.equal(await finish(async () => ({ ok: true }), `${oldServer.url}/`), true);
  assert.equal(existsSync(file), false);
  assert.equal(asked.length, 3, "never asked");
});
