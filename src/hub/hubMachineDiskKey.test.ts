import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHmac, hkdfSync, randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { createDeviceIdentity } from "../main/services/deviceIdentity";
import { sha256Hex, signHubRequest, signHubText, type HubSigningIdentity } from "../main/services/hubAuth";
import { machineClaimConfirmation, machineJoinKeys, newMachineJoinSecret } from "../main/services/machineJoinCrypto";
import { sealChannelPayload } from "../main/services/machineChannelSealing";
import { StorageService } from "../main/services/storage";
import {
  MACHINE_DISK_KEY_CONFIRM_PATH, MACHINE_DISK_KEY_MOVE_PATH, MACHINE_DISK_KEY_PATH, MACHINE_STARTS_CONFIRM_PATH, MACHINE_STARTS_DISMISS_PATH, MACHINE_STARTS_PATH,
  MACHINE_STARTS_REMOVE_PATH, MACHINE_UNLOCK_NONCE_PATH, MACHINE_UNLOCK_PATH,
  machineDiskConfirmInfo, machineDiskKeyConfirmText, machineDiskKeyRecordText, machineDiskWrapInfo, machineUnlockText, type MachineDiskKeyRecord,
  type MachineStartsResponse
} from "../shared/machineDiskKey";
import { hubMachineClaimSigningText, hubMachineInviteSigningText, type HubMachineClaim, type HubMachineInvite } from "../shared/machineJoin";
import { plainAddress } from "./hubServer/machineDiskKeys";
import { composeHub } from "./main";
import { pairPhone } from "./test/hubPhoneFixtures";

type Identity = HubSigningIdentity;

/** The servers open on each data folder: closed before the folder goes. */
const openOn = new Map<string, Array<() => Promise<void>>>();

/** A data folder for servers, removed once every server on it closed (a
 *  test's hooks run in the order they were added, before its servers'). */
async function dataDir(t: test.TestContext, prefix = "accord-disk-keys-"): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), prefix));
  t.after(async () => {
    for (const close of openOn.get(dir) ?? []) await close();
    openOn.delete(dir);
    await rm(dir, { recursive: true, force: true });
  });
  return dir;
}

/** A server on a data folder that outlives it: restarted, or restored from a
 *  copy of its database, on the instance it says it runs on. */
async function server(t: test.TestContext, dir: string, owner: Identity & { originId: string; publicKeyDerBase64: string }, instanceId?: string) {
  const storage = new StorageService({ dbPath: path.join(dir, "hub.sqlite3"), sqliteExecutable: "sqlite3" });
  await storage.init();
  await storage.hub().setOwner({ deviceId: owner.originId, publicKeyDerBase64: owner.publicKeyDerBase64, name: "Mac", addedAt: new Date().toISOString() });
  const rings: string[] = [];
  const fetchImpl = (async (url: string | URL) => {
    rings.push(String(url));
    return new Response("", { status: 201 });
  }) as typeof fetch;
  const { generateKeyPairSync } = await import("node:crypto");
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const jwk = publicKey.export({ format: "jwk" });
  const keys = { publicKey: Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x!, "base64url"), Buffer.from(jwk.y!, "base64url")]).toString("base64url"),
    privateJwk: privateKey.export({ format: "jwk" }) };
  const composed = composeHub({ storage, hubId: "hub-phone-test", version: "test", keys, log: () => undefined, fetchImpl, pushDebounceMs: 30 });
  await composed.server.noteInstance(instanceId);
  const http = await composed.server.listenHttp(0, "127.0.0.1");
  const base = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;
  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    await composed.close();
  };
  t.after(close);
  openOn.set(dir, [...(openOn.get(dir) ?? []), close]);
  const call = async (identity: Identity, method: string, pathWithQuery: string, body?: unknown) => {
    const text = body === undefined ? "" : JSON.stringify(body);
    const response = await fetch(`${base}${pathWithQuery}`, {
      method, headers: { authorization: signHubRequest(identity, { method, pathWithQuery, body: text }), ...(body === undefined ? {} : { "content-type": "application/json" }) },
      ...(body === undefined ? {} : { body: text })
    });
    return { status: response.status, body: await response.json() as Record<string, unknown> };
  };
  const post = async (pathname: string, body: unknown) => {
    const response = await fetch(`${base}${pathname}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    return { status: response.status, body: await response.json() as Record<string, unknown> };
  };
  return { storage, base, call, post, rings, close, db: path.join(dir, "hub.sqlite3"), owner };
}

type Server = Awaited<ReturnType<typeof server>>;

async function freshServer(t: test.TestContext, instanceId?: string) {
  const dir = await dataDir(t);
  return { dir, s: await server(t, dir, createDeviceIdentity(new Date().toISOString()), instanceId) };
}

/** A virtual machine as its boot and its program hold it: K, its passes by
 *  generation, and its identity. */
class Machine {
  readonly identity = createDeviceIdentity(new Date().toISOString());
  readonly k = randomBytes(32);
  readonly passes = new Map<number, Buffer>();

  get deviceId(): string {
    return this.identity.originId;
  }

  record(generation: number, pass = randomBytes(32)): MachineDiskKeyRecord {
    this.passes.set(generation, pass);
    const derive = (info: string) => Buffer.from(hkdfSync("sha256", pass, Buffer.alloc(0), info, 32));
    const w = derive(machineDiskWrapInfo(generation));
    return {
      generation, confirmKey: derive(machineDiskConfirmInfo(generation)).toString("hex"),
      wrappedKey: Buffer.from(this.k.map((byte, index) => byte ^ w[index])).toString("hex")
    };
  }

  unwrap(generation: number, wrappedKey: string): Buffer {
    const w = Buffer.from(hkdfSync("sha256", this.passes.get(generation)!, Buffer.alloc(0), machineDiskWrapInfo(generation), 32));
    return Buffer.from(Buffer.from(wrappedKey, "hex").map((byte, index) => byte ^ w[index]));
  }

  confirmKey(generation: number): Buffer {
    return Buffer.from(hkdfSync("sha256", this.passes.get(generation)!, Buffer.alloc(0), machineDiskConfirmInfo(generation), 32));
  }
}

const mac = (key: Buffer, text: string) => createHmac("sha256", key).update(text).digest("hex");

/** A Server link, and the machine's claim with its first disk key record. */
async function claim(s: Server, machine: Machine, options: { record?: MachineDiskKeyRecord } = {}) {
  const secret = newMachineJoinSecret();
  const keys = machineJoinKeys(secret);
  const invite: HubMachineInvite = {
    version: 1, inviteId: `machine-invite-${crypto.randomUUID()}`, hubId: "hub-phone-test", issuerDeviceId: s.owner.originId, tokenHash: keys.tokenHash,
    issuedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60 * 60_000).toISOString()
  };
  const sealedPackage = await sealChannelPayload({ version: 1, inviteId: invite.inviteId }, keys.sealKey);
  assert.equal((await s.call(s.owner, "PUT", "/v1/machine-invites", { invite, signature: signHubText(s.owner, hubMachineInviteSigningText(invite)), sealedPackage })).status, 200);
  const record = options.record ?? machine.record(1);
  const body = (diskKey: MachineDiskKeyRecord = record) => {
    const filed: HubMachineClaim = {
      version: 1, inviteId: invite.inviteId, hubId: "hub-phone-test", deviceId: machine.deviceId, publicKeyDerBase64: machine.identity.publicKeyDerBase64,
      name: "Lena’s VM", platform: "linux-arm64", claimedAt: new Date().toISOString(), diskKeyHash: sha256Hex(machineDiskKeyRecordText(machine.deviceId, diskKey))
    };
    return { token: keys.token, claim: filed, claimSignature: signHubText(machine.identity, hubMachineClaimSigningText(filed)),
      confirmation: machineClaimConfirmation(keys.confirmKey, filed), diskKey };
  };
  const answer = await s.post("/v1/machine/enroll", body());
  return { invite, record, answer, again: (diskKey?: MachineDiskKeyRecord) => s.post("/v1/machine/enroll", body(diskKey)) };
}

/** The owner's computer takes the machine: its claim accepted, on the roster. */
async function accept(s: Server, machine: Machine, inviteId: string) {
  assert.equal((await s.call(s.owner, "PUT", "/v1/roster", { devices: roster(s, [machine]) })).status, 200);
  const sealedEnrollment = await sealChannelPayload({ hello: "machine" }, randomBytes(32).toString("base64url"));
  assert.equal((await s.call(s.owner, "PUT", "/v1/machine-claims", { inviteId, deviceId: machine.deviceId, outcome: "accepted", sealedEnrollment })).status, 200);
}

function roster(s: Server, machines: Machine[]) {
  return [
    { deviceId: s.owner.originId, publicKeyDerBase64: s.owner.publicKeyDerBase64, role: "desktop", name: "This computer" },
    ...machines.map((machine, index) => ({ deviceId: machine.deviceId, publicKeyDerBase64: machine.identity.publicKeyDerBase64, role: "machine", name: `VM ${index}`, machineId: `m-${index}` }))
  ];
}

/** One poll of a start, as the boot's unlock program makes it. */
async function poll(s: Server, machine: Machine, start: string, options: { generation?: number; badMac?: boolean } = {}) {
  const startHash = sha256Hex(start);
  const given = await s.post(MACHINE_UNLOCK_NONCE_PATH, { deviceId: machine.deviceId, startHash });
  if (given.status !== 200) return given;
  const generations = given.body.generations as number[];
  const generation = options.generation ?? [...generations].reverse().find((g) => machine.passes.has(g));
  if (generation === undefined) return { status: 0, body: { state: "old-copy" } };
  const nonce = given.body.nonce as string;
  const proof = options.badMac ? randomBytes(32).toString("hex") : mac(machine.confirmKey(generation), machineUnlockText(machine.deviceId, generation, nonce, startHash));
  return s.post(MACHINE_UNLOCK_PATH, { deviceId: machine.deviceId, generation, nonce, start, mac: proof });
}

async function starts(s: Server, who: Identity = s.owner) {
  const answer = await s.call(who, "GET", MACHINE_STARTS_PATH);
  return answer.body as unknown as MachineStartsResponse & { ok: boolean };
}

async function confirmStart(s: Server, who: Identity = s.owner, index = 0) {
  const waiting = (await starts(s)).requests[index];
  assert.ok(waiting, "a start waits");
  return s.call(who, "POST", MACHINE_STARTS_CONFIRM_PATH, { requestId: waiting.requestId, startHash: waiting.startHash });
}

const newStart = () => randomBytes(32).toString("hex");

/** A phone paired for one chat, as an older server still holds one (new
 *  invites are for the whole account only). */
function oldChatPhone(s: Server, endpoint?: string) {
  const phone = createDeviceIdentity(new Date().toISOString());
  sql(s, `insert into hub_devices(device_id, public_key, role, name, added_at, scope_json, invite_id) values ('${phone.originId}', '${phone.publicKeyDerBase64}', 'phone',
    'Old phone', '${new Date().toISOString()}', '{"scope":"conversation","conversationId":"chat-1"}', 'invite-${randomBytes(8).toString("hex")}');`);
  if (endpoint) {
    sql(s, `insert into hub_push_subscriptions(device_id, endpoint, subscription_json, created_at) values ('${phone.originId}', '${endpoint}',
      '${JSON.stringify({ endpoint, keys: { p256dh: "x", auth: "y" } })}', '${new Date().toISOString()}');`);
  }
  return phone;
}

function sql(s: Server, statement: string): string {
  return execFileSync("sqlite3", [s.db, statement]).toString().trim();
}

test("a start's address reads as people know it: IPv4 from a dual-stack socket loses its ::ffff: prefix", () => {
  assert.equal(plainAddress("::ffff:31.153.39.57"), "31.153.39.57");
  assert.equal(plainAddress("2a02:587::1"), "2a02:587::1");
  assert.equal(plainAddress("::ffff:abcd"), "::ffff:abcd");
});

test("a machine's first start waits for its owner's yes, not for being accepted, and gets its own key only with the start it was given to", async (t) => {
  const { s } = await freshServer(t);
  const machine = new Machine();
  const filed = await claim(s, machine);
  assert.equal(filed.answer.status, 200);
  assert.equal(filed.answer.body.diskKeyHash, sha256Hex(machineDiskKeyRecordText(machine.deviceId, filed.record)), "the hash of what the server stored");
  assert.ok(!sql(s, "select claim_json from hub_machine_invites;").includes(filed.record.confirmKey), "no C in the claim");
  assert.ok(!sql(s, "select claim_json from hub_machine_invites;").includes(filed.record.wrappedKey), "no K⊕W in the claim");

  const boot = newStart();
  assert.deepEqual((await poll(s, machine, boot)).body.state, "waiting-owner", "a pending claim's start is asked about");
  await accept(s, machine, filed.invite.inviteId);
  assert.equal((await poll(s, machine, boot)).body.state, "waiting-owner", "being accepted and on the roster confirms nothing");

  const listed = (await starts(s)).requests;
  assert.deepEqual(listed.map((item) => [item.deviceId, item.machineName, item.addressChanged]), [[machine.deviceId, "VM 0", false]]);
  assert.equal((await confirmStart(s)).status, 200);
  // Another boot asking with its own L meanwhile gets nothing and does not
  // take the yes away.
  const copy = newStart();
  assert.equal((await poll(s, machine, copy)).body.state, "waiting-owner");
  const released = await poll(s, machine, boot);
  assert.equal(released.body.state, "released");
  assert.deepEqual(machine.unwrap(1, released.body.wrappedKey as string), machine.k);
  assert.equal(sql(s, "select count(*) from hub_machine_disk_key_releases;"), "1", "the release is logged");
  // The answer was lost: the same start needs a new yes.
  assert.equal((await poll(s, machine, boot)).body.state, "waiting-owner");
  assert.equal((await starts(s)).requests.length, 1);
});

test("a wrong pass, an unknown generation and a number used twice are refused, and none of them tells the owner anything", async (t) => {
  const { s } = await freshServer(t);
  const machine = new Machine();
  const filed = await claim(s, machine);
  await accept(s, machine, filed.invite.inviteId);
  const boot = newStart();
  assert.equal((await poll(s, machine, boot, { badMac: true })).status, 401);
  machine.passes.set(7, randomBytes(32));
  assert.equal((await poll(s, machine, boot, { generation: 7 })).status, 401);
  // A number is spent by its first poll.
  const startHash = sha256Hex(boot);
  const given = await s.post(MACHINE_UNLOCK_NONCE_PATH, { deviceId: machine.deviceId, startHash });
  const body = { deviceId: machine.deviceId, generation: 1, nonce: given.body.nonce, start: boot,
    mac: mac(machine.confirmKey(1), machineUnlockText(machine.deviceId, 1, given.body.nonce as string, startHash)) };
  assert.equal((await s.post(MACHINE_UNLOCK_PATH, body)).status, 200);
  assert.equal((await s.post(MACHINE_UNLOCK_PATH, body)).status, 401);
  // Only the valid poll made a start; nothing made an event.
  const listed = await starts(s);
  assert.equal(listed.requests.length, 1);
  assert.deepEqual(listed.events, []);
  // An old copy has no pass for the generation the server takes: it does
  // not even ask.
  const old = new Machine();
  Object.assign(old, { identity: machine.identity });
  assert.equal((await poll(s, old, newStart())).body.state, "old-copy");
});

test("while the machine is connected a copy is refused and its owner told; a socket that does not answer does not hold a start back", async (t) => {
  const { s } = await freshServer(t);
  const machine = new Machine();
  const filed = await claim(s, machine);
  await accept(s, machine, filed.invite.inviteId);
  const auth = signHubRequest(machine.identity, { method: "GET", pathWithQuery: "/v1/live" });
  const live = new WebSocket(`${s.base.replace("http", "ws")}/v1/live?auth=${encodeURIComponent(auth)}`);
  await new Promise((resolve, reject) => { live.addEventListener("open", resolve); live.addEventListener("error", reject); });
  const copy = newStart();
  assert.equal((await poll(s, machine, copy)).status, 409);
  assert.equal((await poll(s, machine, copy)).status, 409);
  const listed = await starts(s);
  assert.deepEqual(listed.events.map((event) => [event.deviceId, event.kind]), [[machine.deviceId, "copy-while-running"]], "one event for one copy");
  assert.deepEqual(listed.requests, []);
  live.close();

  // A machine that crashed: its connection is still open but answers nothing.
  const dead = connect((new URL(s.base)).port ? Number(new URL(s.base).port) : 80, "127.0.0.1");
  await new Promise((resolve) => dead.once("connect", resolve));
  dead.write(`GET /v1/live?auth=${encodeURIComponent(signHubRequest(machine.identity, { method: "GET", pathWithQuery: "/v1/live" }))} HTTP/1.1\r\n` +
    `Host: 127.0.0.1\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${randomBytes(16).toString("base64")}\r\nSec-WebSocket-Version: 13\r\n\r\n`);
  await new Promise((resolve) => dead.once("data", resolve));
  t.after(() => { dead.destroy(); });
  const started = Date.now();
  assert.equal((await poll(s, machine, newStart())).body.state, "waiting-owner");
  assert.ok(Date.now() - started < 15_000, "it waits for the ping, not the heartbeat");
});

test("only the owner's desktop or a phone that sees the whole account confirms, once, for 15 minutes", async (t) => {
  const { s } = await freshServer(t);
  const machine = new Machine();
  const filed = await claim(s, machine);
  await accept(s, machine, filed.invite.inviteId);
  const chatPhone = oldChatPhone(s);
  const boot = newStart();
  await poll(s, machine, boot);
  const waiting = (await starts(s)).requests[0];
  const confirm = (who: Identity) => s.call(who, "POST", MACHINE_STARTS_CONFIRM_PATH, { requestId: waiting.requestId, startHash: waiting.startHash });
  assert.equal((await confirm(machine.identity)).status, 403, "a machine cannot");
  assert.equal((await confirm(createDeviceIdentity(new Date().toISOString()))).status, 401, "a stranger is not on the roster");
  assert.equal((await confirm(chatPhone)).status, 403, "a phone of one chat cannot");
  const phone = await pairPhone(s as unknown as Parameters<typeof pairPhone>[0]);
  await phone.client.registerPushSubscription({ endpoint: "https://fcm.googleapis.com/fcm/send/phone-1", keys: { p256dh: "x", auth: "y" } });
  assert.deepEqual((await phone.client.postJson(MACHINE_STARTS_CONFIRM_PATH, { requestId: waiting.requestId, startHash: waiting.startHash })), { ok: true });
  // The first yes counts; a second one is no change.
  assert.equal((await confirm(s.owner)).status, 200);
  assert.notEqual(sql(s, "select confirmed_by from hub_machine_starts;"), s.owner.originId, "the phone's yes was first");
  // Unused for 15 minutes, the yes lapses.
  sql(s, `update hub_machine_starts set confirmed_at = '${new Date(Date.now() - 16 * 60_000).toISOString()}';`);
  assert.equal((await poll(s, machine, boot)).body.state, "waiting-owner");
  assert.equal((await confirm(s.owner)).status, 200, "and can be given again");
  assert.equal((await poll(s, machine, boot)).body.state, "released");
});

test("a new boot replaces a start nobody polls any more, while one still polled holds it", async (t) => {
  const { s } = await freshServer(t);
  const machine = new Machine();
  const filed = await claim(s, machine);
  await accept(s, machine, filed.invite.inviteId);
  const first = newStart();
  await poll(s, machine, first);
  const held = (await starts(s)).requests[0];
  await poll(s, machine, newStart());
  assert.equal((await starts(s)).requests[0].requestId, held.requestId, "polled a moment ago: it holds");
  // Its boot stopped polling: the next boot's start takes its place.
  sql(s, `update hub_machine_starts set polled_at = '${new Date(Date.now() - 20_000).toISOString()}';`);
  const second = newStart();
  await poll(s, machine, second);
  const replaced = (await starts(s)).requests;
  assert.equal(replaced.length, 1);
  assert.notEqual(replaced[0].requestId, held.requestId);
  assert.equal(replaced[0].startHash, sha256Hex(second));
  // A yes for the start that went counts for nothing.
  assert.equal((await s.call(s.owner, "POST", MACHINE_STARTS_CONFIRM_PATH, { requestId: held.requestId, startHash: held.startHash })).status, 410);
});

test("a removed machine, a refused claim and a machine removed between yes and release get no key, and a claim sent again brings none back", async (t) => {
  const { s } = await freshServer(t);
  const machine = new Machine();
  const filed = await claim(s, machine);
  await accept(s, machine, filed.invite.inviteId);
  const boot = newStart();
  await poll(s, machine, boot);
  await confirmStart(s);
  // Removed after the yes, before the machine took its key.
  assert.equal((await s.call(s.owner, "PUT", "/v1/roster", { devices: roster(s, []) })).status, 200);
  assert.equal((await poll(s, machine, boot)).status, 410);
  assert.equal(sql(s, "select count(*) from hub_machine_disk_keys;"), "0", "its record went with it");
  assert.equal((await filed.again()).status, 200, "the same claim again is answered");
  assert.equal(sql(s, "select count(*) from hub_machine_disk_keys;"), "0", "and brings nothing back");
  assert.equal((await poll(s, machine, boot)).status, 410);

  const refused = new Machine();
  const other = await claim(s, refused);
  await poll(s, refused, newStart());
  assert.equal((await s.call(s.owner, "PUT", "/v1/machine-claims", { inviteId: other.invite.inviteId, deviceId: refused.deviceId, outcome: "refused" })).status, 200);
  assert.equal((await poll(s, refused, newStart())).status, 410);
  assert.equal(sql(s, "select count(*) from hub_machine_starts;"), "0");
});

test("a claim's record must be the one it names, and a retry cannot change it", async (t) => {
  const { s } = await freshServer(t);
  const machine = new Machine();
  const named = machine.record(1);
  const forged = await claim(s, machine, { record: named });
  assert.equal(forged.answer.status, 200);
  const swapped = await forged.again(new Machine().record(1));
  assert.equal(swapped.status, 200, "the same machine asking again is answered");
  assert.equal(swapped.body.diskKeyHash, sha256Hex(machineDiskKeyRecordText(machine.deviceId, named)), "with the record it filed first");
  // A record the claim does not name is refused outright.
  const other = new Machine();
  const secret = newMachineJoinSecret();
  const keys = machineJoinKeys(secret);
  const invite: HubMachineInvite = { version: 1, inviteId: `machine-invite-${crypto.randomUUID()}`, hubId: "hub-phone-test", issuerDeviceId: s.owner.originId,
    tokenHash: keys.tokenHash, issuedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60_000).toISOString() };
  await s.call(s.owner, "PUT", "/v1/machine-invites", { invite, signature: signHubText(s.owner, hubMachineInviteSigningText(invite)),
    sealedPackage: await sealChannelPayload({ version: 1 }, keys.sealKey) });
  const record = other.record(1);
  const filed: HubMachineClaim = { version: 1, inviteId: invite.inviteId, hubId: "hub-phone-test", deviceId: other.deviceId, publicKeyDerBase64: other.identity.publicKeyDerBase64,
    name: "VM", platform: "linux-arm64", claimedAt: new Date().toISOString(), diskKeyHash: sha256Hex(machineDiskKeyRecordText(other.deviceId, record)) };
  const send = (diskKey?: MachineDiskKeyRecord) => s.post("/v1/machine/enroll", { token: keys.token, claim: filed, claimSignature: signHubText(other.identity, hubMachineClaimSigningText(filed)),
    confirmation: machineClaimConfirmation(keys.confirmKey, filed), ...(diskKey ? { diskKey } : {}) });
  assert.equal((await send({ ...record, wrappedKey: randomBytes(32).toString("hex") })).status, 400);
  assert.equal((await send()).status, 400, "a claim that names a record must carry it");
  assert.equal((await send(record)).status, 200);
});

test("a new pass is filed only with the machine's own key, waits until the machine confirms it, and a bad one leaves the old one working", async (t) => {
  const { s } = await freshServer(t);
  const machine = new Machine();
  const filed = await claim(s, machine);
  await accept(s, machine, filed.invite.inviteId);
  const next = machine.record(2);
  // Whoever has only a copy of the boot partition has P, not the key.
  const copy = createDeviceIdentity(new Date().toISOString());
  assert.equal((await s.call(copy, "PUT", MACHINE_DISK_KEY_PATH, { basedOn: 1, next })).status, 401);
  assert.equal((await s.call(s.owner, "PUT", MACHINE_DISK_KEY_PATH, { basedOn: 1, next })).status, 403);
  assert.equal((await s.call(machine.identity, "PUT", MACHINE_DISK_KEY_PATH, { basedOn: 2, next: { ...next, generation: 3 } })).status, 409);
  // Stored badly (as if the server's copy were damaged): the machine reads
  // it back, cannot open K with it, and never confirms it.
  assert.equal((await s.call(machine.identity, "PUT", MACHINE_DISK_KEY_PATH, { basedOn: 1, next: { ...next, wrappedKey: randomBytes(32).toString("hex") } })).status, 200);
  const read = (await s.call(machine.identity, "GET", MACHINE_DISK_KEY_PATH)).body as { current: MachineDiskKeyRecord; next: MachineDiskKeyRecord };
  assert.notDeepEqual(machine.unwrap(2, read.next.wrappedKey), machine.k);
  const boot = newStart();
  await poll(s, machine, boot, { generation: 1 });
  await confirmStart(s);
  assert.equal((await poll(s, machine, boot, { generation: 1 })).body.state, "released", "the old generation still opens it");

  // Sent twice (its first answer lost), then confirmed: the old one goes.
  for (let i = 0; i < 2; i += 1) assert.equal((await s.call(machine.identity, "PUT", MACHINE_DISK_KEY_PATH, { basedOn: 1, next })).status, 200);
  const stored = ((await s.call(machine.identity, "GET", MACHINE_DISK_KEY_PATH)).body as { next: MachineDiskKeyRecord }).next;
  assert.deepEqual(machine.unwrap(2, stored.wrappedKey), machine.k);
  const yes = mac(machine.confirmKey(2), machineDiskKeyConfirmText(machine.deviceId, 2, sha256Hex(machineDiskKeyRecordText(machine.deviceId, stored))));
  assert.equal((await s.call(machine.identity, "POST", MACHINE_DISK_KEY_CONFIRM_PATH, { generation: 2, mac: randomBytes(32).toString("hex") })).status, 409);
  assert.equal((await s.call(machine.identity, "POST", MACHINE_DISK_KEY_CONFIRM_PATH, { generation: 2, mac: yes })).status, 200);
  assert.equal((await s.call(machine.identity, "POST", MACHINE_DISK_KEY_CONFIRM_PATH, { generation: 2, mac: yes })).status, 200, "its lost answer, asked again");
  assert.equal(sql(s, "select group_concat(generation) from hub_machine_disk_keys;"), "2");
  // A copy from before the change has only generation 1: an old copy.
  machine.passes.delete(2);
  assert.equal((await poll(s, machine, newStart())).body.state, "old-copy");
});

test("polling every 5 seconds stays within the limits, for many machines behind one address, and an old copy's guesses use none of a machine's", async (t) => {
  const { s } = await freshServer(t);
  const machines = Array.from({ length: 8 }, () => new Machine());
  for (const machine of machines) {
    const filed = await claim(s, machine);
    assert.equal(filed.answer.status, 200);
  }
  // Twelve polls each is a minute of waiting, all from this one address.
  for (let round = 0; round < 12; round += 1) {
    const answers = await Promise.all(machines.map((machine) => poll(s, machine, newStart())));
    assert.ok(answers.every((answer) => answer.status === 200), JSON.stringify(answers.find((answer) => answer.status !== 200)));
  }
  // Wrong passes do not count against the machine they name.
  for (let i = 0; i < 70; i += 1) assert.equal((await poll(s, machines[0], newStart(), { badMac: true })).status, 401);
  assert.equal((await poll(s, machines[0], newStart())).status, 200);
});

test("a server restored from a snapshot releases nothing until its owner's computer puts its roster, which takes off a machine removed since", async (t) => {
  const dir = await dataDir(t);
  const owner = createDeviceIdentity(new Date().toISOString());
  let s = await server(t, dir, owner, "i-0aaaaaaaaaaaaaaaa");
  const kept = new Machine();
  const removed = new Machine();
  for (const machine of [kept, removed]) {
    const filed = await claim(s, machine);
    assert.equal(filed.answer.status, 200);
    await s.call(s.owner, "PUT", "/v1/machine-claims", { inviteId: filed.invite.inviteId, deviceId: machine.deviceId, outcome: "accepted",
      sealedEnrollment: await sealChannelPayload({ hello: 1 }, randomBytes(32).toString("base64url")) });
  }
  assert.equal((await s.call(s.owner, "PUT", "/v1/roster", { devices: roster(s, [kept, removed]) })).status, 200);
  // A start confirmed before the snapshot.
  const before = newStart();
  await poll(s, kept, before);
  await confirmStart(s);
  execFileSync("sqlite3", [s.db, `.backup ${path.join(dir, "snapshot.sqlite3")}`]);
  // After the snapshot: the owner removes one machine.
  assert.equal((await s.call(s.owner, "PUT", "/v1/roster", { devices: roster(s, [kept]) })).status, 200);
  await s.close();

  // Restored on a new instance.
  await rm(path.join(dir, "hub.sqlite3-wal"), { force: true });
  await rm(path.join(dir, "hub.sqlite3-shm"), { force: true });
  execFileSync("cp", [path.join(dir, "snapshot.sqlite3"), path.join(dir, "hub.sqlite3")]);
  s = await server(t, dir, owner, "i-0bbbbbbbbbbbbbbbb");
  assert.equal((await poll(s, removed, newStart())).status, 423, "no key before the owner's computer checked");
  assert.equal((await poll(s, kept, before)).status, 423);
  assert.equal((await s.call(s.owner, "GET", "/v1/roster")).body.diskKeysLocked, true, "the owner's computer is told to put its roster");
  assert.equal((await s.call(s.owner, "PUT", "/v1/roster", { devices: roster(s, [kept]) })).status, 200);
  assert.equal((await s.call(s.owner, "GET", "/v1/roster")).body.diskKeysLocked, undefined);
  assert.equal((await poll(s, removed, newStart())).status, 410, "removed again, with its key");
  // The yes from before the restore counts for nothing; an old copy whose
  // generation the snapshot holds again opens only with a new yes.
  assert.equal((await poll(s, kept, before)).body.state, "waiting-owner");
  await confirmStart(s);
  const released = await poll(s, kept, before);
  assert.equal(released.body.state, "released");
  assert.deepEqual(kept.unwrap(1, released.body.wrappedKey as string), kept.k);
});

test("a server that knew its instance and cannot read it at start waits for the roster as a restored one does", async (t) => {
  const dir = await dataDir(t);
  const owner = createDeviceIdentity(new Date().toISOString());
  let s = await server(t, dir, owner, "i-0dddddddddddddddd");
  const machine = new Machine();
  await accept(s, machine, (await claim(s, machine)).invite.inviteId);
  await s.close();
  s = await server(t, dir, owner);
  assert.equal((await poll(s, machine, newStart())).status, 423);
  assert.equal((await s.call(s.owner, "PUT", "/v1/roster", { devices: roster(s, [machine]) })).status, 200);
  assert.equal((await poll(s, machine, newStart())).status, 200);
});

test("a restart keeps a start and its yes; the number from before it is asked again", async (t) => {
  const dir = await dataDir(t);
  const owner = createDeviceIdentity(new Date().toISOString());
  let s = await server(t, dir, owner, "i-0cccccccccccccccc");
  const machine = new Machine();
  const filed = await claim(s, machine);
  await accept(s, machine, filed.invite.inviteId);
  const boot = newStart();
  await poll(s, machine, boot);
  await confirmStart(s);
  const startHash = sha256Hex(boot);
  const given = await s.post(MACHINE_UNLOCK_NONCE_PATH, { deviceId: machine.deviceId, startHash });
  await s.close();
  s = await server(t, dir, owner, "i-0cccccccccccccccc");
  const stale = await s.post(MACHINE_UNLOCK_PATH, { deviceId: machine.deviceId, generation: 1, nonce: given.body.nonce, start: boot,
    mac: mac(machine.confirmKey(1), machineUnlockText(machine.deviceId, 1, given.body.nonce as string, startHash)) });
  assert.equal(stale.status, 401);
  assert.equal((await poll(s, machine, boot)).body.state, "released", "the same instance is no restore");
});

test("a start rings a phone that sees the whole account, not one of a chat", async (t) => {
  const { s } = await freshServer(t);
  const phone = await pairPhone(s as unknown as Parameters<typeof pairPhone>[0]);
  await phone.client.registerPushSubscription({ endpoint: "https://fcm.googleapis.com/fcm/send/whole", keys: { p256dh: "x", auth: "y" } });
  const machine = new Machine();
  const filed = await claim(s, machine);
  await accept(s, machine, filed.invite.inviteId);
  oldChatPhone(s, "https://fcm.googleapis.com/fcm/send/chat");
  await poll(s, machine, newStart());
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.deepEqual(s.rings, ["https://fcm.googleapis.com/fcm/send/whole"]);
});

test("a machine whose owner's server moved brings its record once, a damaged copy is seen, and the server it left never releases its key", async (t) => {
  const old = await freshServer(t);
  const machine = new Machine();
  const filed = await claim(old.s, machine);
  await accept(old.s, machine, filed.invite.inviteId);
  const record = ((await old.s.call(machine.identity, "GET", MACHINE_DISK_KEY_PATH)).body as { current: MachineDiskKeyRecord }).current;

  // The new server: its owner put the machine on its roster.
  const dir = await dataDir(t, "accord-disk-keys-moved-");
  const s = await server(t, dir, old.s.owner);
  assert.equal((await s.call(s.owner, "PUT", "/v1/roster", { devices: roster(s, [machine]) })).status, 200);
  // Not the machine, or not on the roster: nothing is kept.
  const stranger = new Machine();
  assert.equal((await s.call(stranger.identity, "PUT", MACHINE_DISK_KEY_MOVE_PATH, { record })).status, 401);
  assert.equal((await s.call(s.owner, "PUT", MACHINE_DISK_KEY_MOVE_PATH, { record })).status, 403);
  // Kept as it was; the same again (a lost answer) is the same yes; another is refused.
  assert.equal((await s.call(machine.identity, "PUT", MACHINE_DISK_KEY_MOVE_PATH, { record })).status, 200);
  assert.equal((await s.call(machine.identity, "PUT", MACHINE_DISK_KEY_MOVE_PATH, { record })).status, 200);
  assert.equal((await s.call(machine.identity, "PUT", MACHINE_DISK_KEY_MOVE_PATH, { record: { ...record, wrappedKey: randomBytes(32).toString("hex") } })).status, 409);
  // The machine reads it back: exactly its record (no key is released to read it).
  const kept = ((await s.call(machine.identity, "GET", MACHINE_DISK_KEY_PATH)).body as { current: MachineDiskKeyRecord }).current;
  assert.equal(machineDiskKeyRecordText(machine.deviceId, kept), machineDiskKeyRecordText(machine.deviceId, record));
  // Its next start there waits for its owner and gets its key.
  const boot = newStart();
  assert.equal((await poll(s, machine, boot)).body.state, "waiting-owner");
  assert.equal((await confirmStart(s)).status, 200);
  assert.deepEqual(machine.unwrap(1, (await poll(s, machine, boot)).body.wrappedKey as string), machine.k);

  // The server it left forgets it: a start there is refused, even confirmed.
  assert.equal((await old.s.call(machine.identity, "DELETE", MACHINE_DISK_KEY_PATH)).status, 200);
  assert.equal((await old.s.call(machine.identity, "DELETE", MACHINE_DISK_KEY_PATH)).status, 200, "forgotten twice is still forgotten");
  assert.equal((await poll(old.s, machine, newStart())).status, 410, "as for a removed machine");
  assert.equal(sql(old.s, "select count(*) from hub_machine_disk_keys;"), "0");
});

test("a move cut short is tried again with the record its pass changed to meanwhile, kept until this server released its key", async (t) => {
  const old = await freshServer(t);
  const machine = new Machine();
  const filed = await claim(old.s, machine);
  await accept(old.s, machine, filed.invite.inviteId);
  const s = await server(t, await dataDir(t, "accord-disk-keys-retry-"), old.s.owner);
  assert.equal((await s.call(s.owner, "PUT", "/v1/roster", { devices: roster(s, [machine]) })).status, 200);
  const move = async (record: MachineDiskKeyRecord) => (await s.call(machine.identity, "PUT", MACHINE_DISK_KEY_MOVE_PATH, { record })).status;
  assert.equal(await move(filed.record), 200);
  // Its pass changed on the server it is still on before it tried again.
  const changed = machine.record(2);
  assert.equal(await move(changed), 200);
  assert.equal(await move(filed.record), 409, "never back to an older one");
  const kept = ((await s.call(machine.identity, "GET", MACHINE_DISK_KEY_PATH)).body as { current: MachineDiskKeyRecord }).current;
  assert.equal(machineDiskKeyRecordText(machine.deviceId, kept), machineDiskKeyRecordText(machine.deviceId, changed));
  // Once it started here, its record changes only as a pass change does.
  const boot = newStart();
  assert.equal((await poll(s, machine, boot)).body.state, "waiting-owner");
  assert.equal((await confirmStart(s)).status, 200);
  assert.ok((await poll(s, machine, boot)).body.wrappedKey);
  assert.equal(await move(machine.record(3)), 409);
});

test("a server's damaged copy of a moved record does not open the key, so the machine does not move", async (t) => {
  const { s } = await freshServer(t);
  const machine = new Machine();
  const record = machine.record(4);
  assert.equal((await s.call(s.owner, "PUT", "/v1/roster", { devices: roster(s, [machine]) })).status, 200);
  // As if the server stored C right and K⊕W damaged: what the machine reads back differs from what it sent.
  const damaged = { ...record, wrappedKey: randomBytes(32).toString("hex") };
  assert.equal((await s.call(machine.identity, "PUT", MACHINE_DISK_KEY_MOVE_PATH, { record: damaged })).status, 200);
  const kept = ((await s.call(machine.identity, "GET", MACHINE_DISK_KEY_PATH)).body as { current: MachineDiskKeyRecord }).current;
  assert.notEqual(sha256Hex(machineDiskKeyRecordText(machine.deviceId, kept)), sha256Hex(machineDiskKeyRecordText(machine.deviceId, record)));
  assert.notDeepEqual(machine.unwrap(4, kept.wrappedKey), machine.k);
});

test("a machine removed where its start is answered gets no key from then on, before the owner's computer takes it off the roster; a copy's event read once is gone for every device", async (t) => {
  const { s } = await freshServer(t);
  const machine = new Machine();
  const filed = await claim(s, machine);
  await accept(s, machine, filed.invite.inviteId);
  const boot = newStart();
  await poll(s, machine, boot);
  await new Promise((resolve) => setTimeout(resolve, 300));
  const notice = sql(s, "select title || ' | ' || body from hub_notices order by seq desc limit 1;");
  assert.equal(notice, "“VM 0” is waiting for start confirmation | Remote VM. Start to be confirmed.", "the phone's words, no new network before any release");
  const chatPhone = oldChatPhone(s);
  assert.equal((await s.call(chatPhone, "POST", MACHINE_STARTS_REMOVE_PATH, { deviceId: machine.deviceId })).status, 403, "a phone of one chat cannot");
  assert.equal((await s.call(s.owner, "POST", MACHINE_STARTS_REMOVE_PATH, { deviceId: "machine-nobody" })).status, 404);
  const phone = await pairPhone(s as unknown as Parameters<typeof pairPhone>[0]);
  assert.deepEqual(await phone.client.postJson(MACHINE_STARTS_REMOVE_PATH, { deviceId: machine.deviceId }), { ok: true });
  const listed = await starts(s);
  assert.deepEqual(listed.requests, [], "its start is answered");
  assert.deepEqual(listed.removals?.map((removal) => removal.deviceId), [machine.deviceId], "for the owner's computer to finish");
  assert.equal((await poll(s, machine, boot)).status, 410, "no key, though it is still on the roster");
  await filed.again();
  assert.equal(sql(s, "select count(*) from hub_machine_disk_keys;"), "0", "a claim sent again brings none back");
  // The computer takes it off the roster: the removal is finished.
  assert.equal((await s.call(s.owner, "PUT", "/v1/roster", { devices: roster(s, []) })).status, 200);
  assert.deepEqual((await starts(s)).removals, []);

  // A copy of another machine tried to start while it ran: read on one device, gone on all.
  const other = new Machine();
  const second = await claim(s, other);
  await accept(s, other, second.invite.inviteId);
  const auth = signHubRequest(other.identity, { method: "GET", pathWithQuery: "/v1/live" });
  const live = new WebSocket(`${s.base.replace("http", "ws")}/v1/live?auth=${encodeURIComponent(auth)}`);
  await new Promise((resolve, reject) => { live.addEventListener("open", resolve); live.addEventListener("error", reject); });
  t.after(() => live.close());
  const copy = newStart();
  assert.equal((await poll(s, other, copy)).status, 409);
  const [event] = (await starts(s)).events;
  assert.ok(event);
  assert.equal((await s.call(chatPhone, "POST", MACHINE_STARTS_DISMISS_PATH, { eventId: event.eventId })).status, 403);
  assert.deepEqual(await phone.client.postJson(MACHINE_STARTS_DISMISS_PATH, { eventId: event.eventId }), { ok: true });
  assert.deepEqual((await starts(s)).events, []);
  // The same copy trying again is not news; another copy is.
  assert.equal((await poll(s, other, copy)).status, 409);
  assert.deepEqual((await starts(s)).events, [], "read once, not asked about again");
  assert.equal((await poll(s, other, newStart())).status, 409);
  assert.equal((await starts(s)).events.length, 1, "another copy's try");
});
