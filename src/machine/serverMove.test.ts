import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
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

const until = async (done: () => boolean) => {
  for (let tries = 0; !done(); tries += 1) {
    if (tries > 400) assert.fail("It did not get there.");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
};
const noted = async (dir: string) => existsSync(path.join(dir, SERVER_MOVED_FROM_FILE))
  ? (JSON.parse(await readFile(path.join(dir, SERVER_MOVED_FROM_FILE), "utf8")) as MachineServerAddress[]).map((server) => server.url) : [];

async function stand(t: test.TestContext, options: { encrypted: boolean; kept?: MachineDiskKeyRecord; next?: boolean; role?: string; boot?: "cut" | "refused" | "partly"; checked?: Promise<void>; stuck?: boolean }) {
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
    // Stuck: the program stops while the new server takes its record.
    moveMachineDiskKey: (value: MachineDiskKeyRecord) => { moved = value; return options.stuck ? new Promise(() => undefined) : Promise.resolve({ ok: true }); },
    machineDiskKey: async () => ({ ok: true, current: options.kept ?? moved })
  } as unknown as HubClient;
  const move = () => moveToServer({
    target: newServer, enrollmentPath, userDataDir: dir, identity: async () => identity, current, encrypted: options.encrypted,
    helper: (args) => {
      helperCalls.push(args);
      if (args[0] === "disk-pass-check" && options.checked) return options.checked.then(() => "");
      if (args[0] !== "disk-server" || !options.boot) return Promise.resolve("");
      // Cut short there (the VM lost power: its program starts again), timed
      // out, or refused by the root helper before it wrote anything.
      if (options.boot === "partly") return Promise.reject(new Error("The root helper timed out."));
      return Promise.reject(options.boot === "cut" ? new Error("The VM lost power.") : new DiskHelperRefused("Not a server."));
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
  assert.deepEqual(await noted(machine.dir), [oldServer.url], "kept until the old server forgot its record");
});

test("a move cut short once its boot named the new server ends as the program starts again, before it reaches either server; a refused one leaves nothing to end", async (t) => {
  const machine = await stand(t, { encrypted: true, boot: "cut" });
  await assert.rejects(machine.move(), /lost power/);
  assert.equal((await machine.enrollment()).hubUrl, oldServer.url, "cut short: its enrollment names the old server");
  const calls: string[][] = [];
  const finish = () => finishCutShortMove({ enrollmentPath: machine.enrollmentPath, userDataDir: machine.dir, helper: async (args) => { calls.push(args); return ""; }, log: () => undefined });
  assert.equal(await finish(), true);
  assert.deepEqual(calls, [["disk-server", newServer.url, newServer.hubId, newServer.hubKey]]);
  assert.equal((await machine.enrollment()).hubUrl, newServer.url);
  assert.deepEqual(await noted(machine.dir), [oldServer.url]);
  assert.equal(await finish(), false, "nothing left to end");
  // Its owner named the server it is on again before it ended: given up.
  const given = await stand(t, { encrypted: true, boot: "cut" });
  await assert.rejects(given.move(), /lost power/);
  const back: string[][] = [];
  await abandonCutShortMove({ enrollmentPath: given.enrollmentPath, userDataDir: given.dir, helper: async (args) => { back.push(args); return ""; }, log: () => undefined });
  assert.deepEqual(back, [["disk-server", oldServer.url, oldServer.hubId, oldServer.hubKey]], "its boot names the server it is on");
  assert.equal(existsSync(path.join(given.dir, SERVER_MOVING_FILE)), false);
  assert.equal((await given.enrollment()).hubUrl, oldServer.url);
  assert.deepEqual(await noted(given.dir), [newServer.url], "the server it gave up holds its record: it forgets it");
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
  assert.deepEqual(await noted(partly.dir), [newServer.url], "only the server it gave up");
  const refused = await stand(t, { encrypted: true, boot: "refused" });
  await assert.rejects(refused.move(), /Not a server/);
  assert.equal(existsSync(path.join(refused.dir, SERVER_MOVING_FILE)), false);
  assert.equal((await refused.enrollment()).hubUrl, oldServer.url);
  assert.deepEqual(await noted(refused.dir), [newServer.url], "the new server took its record");
  // Refused, but a move before it is unfinished: that one may have written /boot, so the intent stays.
  const after = await stand(t, { encrypted: true, boot: "refused" });
  await writeFile(path.join(after.dir, SERVER_MOVING_FILE), JSON.stringify({ target: newServer, movedFrom: oldServer }));
  await assert.rejects(after.move(), /Not a server/);
  assert.equal(existsSync(path.join(after.dir, SERVER_MOVING_FILE)), true);
});

test("the server it leaves is noted before its enrollment names the new one; a note that cannot be written keeps the move unfinished", async (t) => {
  let check: () => void = () => undefined;
  const machine = await stand(t, { encrypted: true, checked: new Promise<void>((resolve) => { check = resolve; }) });
  const note = path.join(machine.dir, SERVER_MOVED_FROM_FILE);
  const moving = machine.move();
  moving.catch(() => undefined);
  await until(() => machine.helperCalls.length > 0);
  await mkdir(`${note}.moving`);
  check();
  await assert.rejects(moving);
  assert.equal((await machine.enrollment()).hubUrl, oldServer.url, "its enrollment still names the server it is on");
  assert.equal(existsSync(path.join(machine.dir, SERVER_MOVING_FILE)), true);
  await rm(`${note}.moving`, { recursive: true });
  assert.equal(await finishCutShortMove({ enrollmentPath: machine.enrollmentPath, userDataDir: machine.dir, helper: async () => "", log: () => undefined }), true);
  assert.equal((await machine.enrollment()).hubUrl, newServer.url);
  assert.deepEqual(await noted(machine.dir), [oldServer.url]);
  // Not noted as one to forget at, the new server is not given its record.
  const unnoted = await stand(t, { encrypted: true });
  await mkdir(path.join(unnoted.dir, `${SERVER_MOVED_FROM_FILE}.moving`));
  await assert.rejects(unnoted.move());
  assert.equal(unnoted.moved(), undefined);
  // Stopped while the new server takes its record: started again (its files
  // as they were), there is no move to end, and the new server is asked to forget.
  const stopped = await stand(t, { encrypted: true, stuck: true });
  void stopped.move();
  await until(() => stopped.moved() !== undefined);
  const again = await mkdtemp(path.join(tmpdir(), "machine-move-"));
  t.after(() => rm(again, { recursive: true, force: true }));
  await cp(stopped.dir, again, { recursive: true });
  const enrollmentPath = path.join(again, "enrollment.json");
  assert.equal(await finishCutShortMove({ enrollmentPath, userDataDir: again, helper: async () => "", log: () => undefined }), false);
  const asked: string[] = [];
  assert.equal(await finishServerMove({
    userDataDir: again, enrollmentPath, connectedTo: oldServer.url, identity: async () => stopped.identity, log: () => undefined,
    client: (server) => ({ forgetMachineDiskKey: async () => { asked.push(server.url); return { ok: true }; } }) as unknown as HubClient
  }), true);
  assert.deepEqual(asked, [newServer.url]);
  // Its intent cannot be written once the new server took its record: that server is one to forget at.
  const unwritten = await stand(t, { encrypted: true });
  await mkdir(path.join(unwritten.dir, `${SERVER_MOVING_FILE}.moving`));
  await assert.rejects(unwritten.move());
  assert.deepEqual(await noted(unwritten.dir), [newServer.url]);
  assert.ok(!unwritten.helperCalls.some((call) => call[0] === "disk-server"));
});

test("a record the new server keeps otherwise, a change of pass midway, or a server that does not know it as a machine: it stays", async (t) => {
  for (const [options, refusal, left] of [
    [{ encrypted: true, kept: { ...record, wrappedKey: hex("e") } }, ServerMoveRefused, [newServer.url]],
    [{ encrypted: true, next: true }, /not finished/, []],
    [{ encrypted: false, role: "phone" }, ServerMoveRefused, []]
  ] as const) {
    const machine = await stand(t, options);
    await assert.rejects(machine.move(), refusal);
    assert.equal((await machine.enrollment()).hubUrl, oldServer.url, "its enrollment still names the server it is on");
    assert.ok(!machine.helperCalls.some((call) => call[0] === "disk-server"), "its boot still names it too");
    assert.deepEqual(await noted(machine.dir), left, "a server given its record is asked to forget it");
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

test("the servers it left are noted together: one not yet forgotten, the one it leaves, and one an unfinished move went to", async (t) => {
  const elsewhere: MachineServerAddress = { url: "https://elsewhere.example", hubId: "hub-x", hubKey: "eA==" };
  const machine = await stand(t, { encrypted: true });
  await writeFile(path.join(machine.dir, SERVER_MOVED_FROM_FILE), JSON.stringify([elsewhere, newServer]));
  await writeFile(path.join(machine.dir, SERVER_MOVING_FILE), JSON.stringify({ target: elsewhere, movedFrom: oldServer }));
  await machine.move();
  assert.equal((await machine.enrollment()).hubUrl, newServer.url);
  assert.deepEqual((await noted(machine.dir)).sort(), [elsewhere.url, oldServer.url].sort(), "never the server its boot names");
});

test("a server is never asked to forget while a move puts its record there", async (t) => {
  let check: () => void = () => undefined;
  const machine = await stand(t, { encrypted: true, checked: new Promise<void>((resolve) => { check = resolve; }) });
  await writeFile(path.join(machine.dir, SERVER_MOVED_FROM_FILE), JSON.stringify([newServer]));
  const moving = machine.move();
  await until(() => machine.helperCalls.length > 0);
  const asked: string[] = [];
  const forgetting = finishServerMove({
    userDataDir: machine.dir, enrollmentPath: machine.enrollmentPath, connectedTo: oldServer.url, identity: async () => machine.identity, log: () => undefined,
    client: (server) => ({ forgetMachineDiskKey: async () => { asked.push(server.url); return { ok: true }; } }) as unknown as HubClient
  });
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.deepEqual(asked, [], "it waits for the move");
  assert.deepEqual(await noted(machine.dir), [newServer.url], "cut short here, it is still one to forget at");
  check();
  await moving;
  assert.equal(await forgetting, false);
  assert.deepEqual(asked, [], "not the one it moved to, nor the one it still talks to until it starts again");
  assert.deepEqual(await noted(machine.dir), [oldServer.url]);
});

test("started on the new server, the server it left forgets its record; asked again until it did, unless it no longer knows the machine", async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "machine-move-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const identity = createDeviceIdentity(new Date().toISOString());
  const file = path.join(dir, SERVER_MOVED_FROM_FILE);
  const enrollmentPath = path.join(dir, "enrollment.json");
  const asked: string[] = [];
  const finish = async (answer: () => Promise<{ ok: boolean }>, on = newServer.url, connectedTo = on) => {
    await writeFile(enrollmentPath, JSON.stringify({ hubUrl: on }));
    return finishServerMove({
      userDataDir: dir, enrollmentPath, connectedTo, identity: async () => identity, log: () => undefined,
      client: (server) => ({ forgetMachineDiskKey: async () => { asked.push(server.url); return answer(); } }) as unknown as HubClient
    });
  };
  assert.equal(await finish(async () => ({ ok: true })), true, "nothing to do");
  assert.deepEqual(asked, []);
  await writeFile(file, JSON.stringify([oldServer]));
  assert.equal(await finish(async () => { throw new HubHttpError(503, "down"); }), false);
  assert.equal(existsSync(file), true);
  assert.equal(await finish(async () => ({ ok: true })), true);
  assert.equal(existsSync(file), false);
  await writeFile(file, JSON.stringify([oldServer]));
  assert.equal(await finish(async () => { throw new HubHttpError(401, "unknown device"); }), true, "a server that no longer knows it holds nothing of it");
  assert.deepEqual(asked, [oldServer.url, oldServer.url, oldServer.url]);
  // Moved, but not started again yet: the server it still talks to waits.
  await writeFile(file, JSON.stringify(oldServer));
  assert.equal(await finish(async () => ({ ok: true }), newServer.url, oldServer.url), false);
  assert.equal(asked.length, 3);
  // Still on the server it noted (its enrollment never switched): that one keeps its record.
  await writeFile(file, JSON.stringify([oldServer]));
  assert.equal(await finish(async () => ({ ok: true }), `${oldServer.url}/`), true);
  assert.equal(existsSync(file), false);
  assert.equal(asked.length, 3, "never asked");
  // A move unfinished: every server its intent lists may be named by its boot, so each waits.
  const third = { ...newServer, url: "https://third.example" };
  const fourth = { ...newServer, url: "https://fourth.example" };
  await writeFile(file, JSON.stringify([oldServer, third, fourth]));
  await writeFile(path.join(dir, SERVER_MOVING_FILE), JSON.stringify({ target: oldServer, movedFrom: newServer, left: [fourth] }));
  assert.equal(await finish(async () => ({ ok: true })), false);
  assert.deepEqual(asked.slice(3), [third.url]);
  assert.deepEqual(await noted(dir), [oldServer.url, fourth.url]);
});
