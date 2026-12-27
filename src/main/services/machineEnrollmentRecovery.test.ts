import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { SettingsService } from "./settings";
import { settingsDependencies, settingsParts } from "./settings/test/settingsParts";
import { MachineLinkService } from "./machineLink";
import { createHeadlessPlatform, setHostPlatform } from "../platform";
import { assertRecoverableMachineEnrollment, recoverableMachineEnrollment } from "../../shared/machineEnrollmentRecovery";
import type { MobilePairingPackage } from "../../shared/mobilePairing";

function recoveryPairing(room: string): MobilePairingPackage {
  return { version: 1, purpose: "machine-host", issuer: { originId: "desktop", keyId: "key", publicKeyDerBase64: "public-key" },
    rendezvousId: room, stableRoutingId: "stable-owner-route", relaySealKeyBase64: Buffer.alloc(32, 3).toString("base64url"),
    hubUrl: "https://hub.example/", fingerprint: "capability", createdAt: "2026-09-01T00:00:00.000Z",
    expiresAt: "2036-09-01T00:00:00.000Z", capabilities: [{ scope: "device", canRead: true, canWrite: true, canRunCloudParticipants: true, canListConversations: true }] };
}

test("restoring an enrollment commits the sealed route before reconnect, survives restart and refuses stale or foreign recovery", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "accord-enrollment-recovery-"));
  setHostPlatform(createHeadlessPlatform({ userDataDir: dir }));
  const make = () => { const s = new SettingsService(); settingsDependencies(s).settingsPath = path.join(dir, "settings.json"); return s; };
  const requested = recoveryPairing("recreated"), installed = recoveryPairing("installed");
  const clients: EventEmitter[] = [];
  const connections: string[] = [];
  const settings = make();
  const link = new MachineLinkService(settings, { write: async () => {} }, {
    appVersion: "test", desktopDeviceId: "desktop", deviceIdentity: {} as any,
    createClient: pairing => {
      const client = Object.assign(new EventEmitter(), { close: () => {}, connect: async () => {
        const disk = make();
        assert.equal((await disk.listMachines())[0].pairingKey, pairing.rendezvousId);
        assert.deepEqual(await disk.getMachinePairing(pairing.rendezvousId), pairing);
        connections.push(pairing.rendezvousId);
      } });
      clients.push(client); return client as any;
    }
  });
  try {
    const record = { id: "machine", name: "Cloud run", deviceId: "", pairingKey: requested.rendezvousId, createdAt: requested.createdAt };
    await settings.saveMachine(record, requested);
    await settings.saveMachineProjects(record.id, { "/Users/lena/app": "/home/ubuntu/app" });
    await link.connectMachine(record);
    const restore = link.restoreEnrollment(record.id, JSON.stringify(requested), JSON.stringify(installed), "original-home");
    assert.equal(link.restoreEnrollment(record.id, JSON.stringify(requested), JSON.stringify(installed), "original-home"), restore);
    await assert.rejects(link.restoreEnrollment(record.id, JSON.stringify(requested), JSON.stringify(recoveryPairing("conflicting"))), /Another connection recovery/);
    assert.equal(await restore, "original-home");
    assert.deepEqual(connections, ["recreated", "installed"]);
    clients[0].emit("peer", { type: "peer-connected", peer: { role: "machine", deviceId: "late-old-peer" } });
    assert.equal(link.isMachineConnected(record.id), false, "retired client events cannot resurrect the previous link");
    assert.equal((await make().listMachines())[0].pairingKey, "installed");
    assert.deepEqual(await make().listMachineProjects(), { "original-home": { "/Users/lena/app": "/home/ubuntu/app" } }, "its project copies go with its id");
    await settings.restoreMachineEnrollment(record.id, requested, installed, "original-home"); // redelivery
    const before = await readFile(path.join(dir, "settings.json"), "utf8");
    assert.ok(!before.includes(installed.relaySealKeyBase64));
    await assert.rejects(settings.restoreMachineEnrollment("original-home", requested, recoveryPairing("a-third-room")), /changed during setup/);
    await assert.rejects(settings.restoreMachineEnrollment(record.id, installed, { ...installed, issuer: { ...installed.issuer, originId: "other-desktop" } }), /another environment/);
    assert.equal(await readFile(path.join(dir, "settings.json"), "utf8"), before);
    await settings.removeMachine("original-home");
    await assert.rejects(settings.restoreMachineEnrollment(record.id, requested, installed), /not found/);
  } finally { link.close(); setHostPlatform(undefined); await rm(dir, { recursive: true, force: true }); }
});

test("a failed enrollment save retains the old in-memory and on-disk route for retry", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "accord-recovery-disk-"));
  const platform = createHeadlessPlatform({ userDataDir: dir });
  setHostPlatform(platform);
  const settings = new SettingsService();
  settingsDependencies(settings).settingsPath = path.join(dir, "settings.json");
  const old = recoveryPairing("new"), installed = recoveryPairing("existing");
  const record = { id: "one", name: "Cloud run", deviceId: "", pairingKey: old.rendezvousId, createdAt: old.createdAt };
  try {
    await settings.saveMachine(record, old);
    let release!: () => void;
    settingsParts(settings).settingsStore.storedWriteQueue = new Promise<void>(resolve => { release = resolve; });
    const first = settings.restoreMachineEnrollment(record.id, old, installed);
    let duplicateFinished = false;
    const duplicate = settings.restoreMachineEnrollment(record.id, old, installed).then(() => { duplicateFinished = true; });
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(duplicateFinished, false, "a duplicate waits for the first durable commit");
    release(); await first; await duplicate;
    await settings.saveMachine(record, old);
    const before = await readFile(path.join(dir, "settings.json"), "utf8");
    const previousInstalled = await settings.getMachinePairing(installed.rendezvousId);
    settingsDependencies(settings).settingsPath = path.join(dir, "settings.json", "not-a-directory");
    await assert.rejects(settings.restoreMachineEnrollment(record.id, old, installed));
    assert.equal((await settings.listMachines())[0].pairingKey, old.rendezvousId);
    assert.deepEqual(await settings.getMachinePairing(installed.rendezvousId), previousInstalled);
    assert.equal(await readFile(path.join(dir, "settings.json"), "utf8"), before);
    settingsDependencies(settings).settingsPath = path.join(dir, "settings.json");
    await settings.restoreMachineEnrollment(record.id, old, installed);
    assert.equal((await settings.listMachines())[0].pairingKey, installed.rendezvousId);
    await settings.saveMachine({ ...record, id: "two" }, old);
    await assert.rejects(settings.restoreMachineEnrollment("two", old, installed), /already connected/);
    await settings.saveMachine({ ...record, lastHello: { deviceId: "machine-device", machineName: "m", appVersion: "1", platform: "linux", providers: [], activeRunIds: ["running"] } }, old);
    await assert.rejects(settings.restoreMachineEnrollment(record.id, old, installed), /pending actions/);
  } finally { setHostPlatform(undefined); await rm(dir, { recursive: true, force: true }); }
});

test("connection recovery rejects another key and non-machine capabilities", () => {
  const expected = recoveryPairing("new"), installed = recoveryPairing("old");
  assert.throws(() => assertRecoverableMachineEnrollment(expected, { ...installed, issuer: { ...installed.issuer, publicKeyDerBase64: "foreign-key" } }), /another environment/);
  assert.throws(() => assertRecoverableMachineEnrollment(expected, { ...installed, purpose: "phone-control" } as unknown as MobilePairingPackage), /purpose is invalid/);
});

test("a never-connected replacement restores the original immutable home id and install record atomically", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "accord-recovery-home-"));
  setHostPlatform(createHeadlessPlatform({ userDataDir: dir }));
  const settings = new SettingsService();
  settingsDependencies(settings).settingsPath = path.join(dir, "settings.json");
  const requested = recoveryPairing("new"), installed = recoveryPairing("original-room");
  const record = { id: "temporary", name: "Cloud run", deviceId: "", pairingKey: "new", createdAt: requested.createdAt };
  try {
    await settings.saveMachine(record, requested);
    await settings.saveMachineInstall({ machineId: record.id, target: { host: "example" }, installRoot: "/install", userDataDir: "/data", serviceName: "machine", serviceScope: "user" });
    settingsDependencies(settings).settingsPath = path.join(dir, "settings.json", "invalid");
    await assert.rejects(settings.restoreMachineEnrollment(record.id, requested, installed, "original-home"));
    assert.equal((await settings.listMachines())[0].id, record.id);
    assert.equal((await settings.listMachineInstalls())[0].machineId, record.id);
    settingsDependencies(settings).settingsPath = path.join(dir, "settings.json");
    const restored = await settings.restoreMachineEnrollment(record.id, requested, installed, "original-home");
    assert.equal(restored.id, "original-home");
    assert.deepEqual((await settings.listMachines()).map(m => m.id), ["original-home"]);
    assert.equal((await settings.listMachineInstalls())[0].machineId, "original-home");
    assert.equal((await settings.restoreMachineEnrollment(record.id, requested, installed, "original-home")).id, "original-home");
    await settings.saveMachine({ ...record, deviceId: "already-used" }, requested);
    await assert.rejects(settings.restoreMachineEnrollment(record.id, requested, installed, "different-home"), /identity cannot be replaced/);
    assert.equal((await settings.listMachines()).find(m => m.id === record.id)?.deviceId, "already-used");
  } finally { setHostPlatform(undefined); await rm(dir, { recursive: true, force: true }); }
});

test("an installation is recovered only on the server this desktop uses; one set up for the shared relay moves to it", () => {
  const requested = { ...recoveryPairing("recreated"), hubUrl: "https://hub.example" };
  const installed = recoveryPairing("installed");
  assert.doesNotThrow(() => assertRecoverableMachineEnrollment(requested, installed));
  // Set up on a server this desktop no longer uses, or by a desktop with none.
  assert.throws(() => assertRecoverableMachineEnrollment({ ...requested, hubUrl: "https://new-hub.example" }, installed), /another server/);
  const { hubUrl: _requestedHub, ...noServer } = requested;
  assert.throws(() => assertRecoverableMachineEnrollment(noServer, installed), /another server/);
  // One set up for the shared relay keeps its identity and moves to the
  // server this desktop uses; stored or connected as it is, it is refused.
  const { hubUrl: _hub, ...relayEra } = { ...installed, relayUrl: "wss://relay.example/v1/relay" } as typeof installed & { relayUrl: string };
  const moved = recoverableMachineEnrollment(requested, relayEra);
  assert.equal(moved.rendezvousId, "installed");
  assert.equal(moved.hubUrl, "https://hub.example");
  assert.equal("relayUrl" in moved, false);
  assert.throws(() => assertRecoverableMachineEnrollment(requested, relayEra), /shared relay/);
  assert.throws(() => recoverableMachineEnrollment(noServer, relayEra), /another server/);
});

test("two connects of one machine at once open one room client: a second would push the first out of its seat", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "accord-connect-once-"));
  setHostPlatform(createHeadlessPlatform({ userDataDir: dir }));
  const settings = new SettingsService();
  settingsDependencies(settings).settingsPath = path.join(dir, "settings.json");
  let clients = 0;
  const link = new MachineLinkService(settings, { write: async () => {} }, {
    appVersion: "test", desktopDeviceId: "desktop", deviceIdentity: {} as any,
    createClient: () => { clients += 1; return Object.assign(new EventEmitter(), { close: () => {}, connect: async () => {}, currentState: () => "connected" }) as any; }
  });
  try {
    const pairing = recoveryPairing("room-once");
    const record = { id: "machine", name: "Cloud run", deviceId: "", pairingKey: pairing.rendezvousId, createdAt: pairing.createdAt };
    await settings.saveMachine(record, pairing);
    await Promise.all([link.connectMachine(record), link.connectMachine({ ...record, name: "Cloud run (renamed)" })]);
    assert.equal(clients, 1);
    assert.equal(link.status()[0]?.name, "Cloud run (renamed)", "the later call's record is kept");
  } finally { link.close(); setHostPlatform(undefined); await rm(dir, { recursive: true, force: true }); }
});

test("a connect for another pairing, made while one for the old pairing was being set up, ends in the new pairing's room", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "accord-connect-other-"));
  setHostPlatform(createHeadlessPlatform({ userDataDir: dir }));
  const settings = new SettingsService();
  settingsDependencies(settings).settingsPath = path.join(dir, "settings.json");
  const rooms: string[] = [];
  const link = new MachineLinkService(settings, { write: async () => {} }, {
    appVersion: "test", desktopDeviceId: "desktop", deviceIdentity: {} as any,
    createClient: (pairing) => { rooms.push(pairing.rendezvousId); return Object.assign(new EventEmitter(), { close: () => {}, connect: async () => {}, currentState: () => "connected" }) as any; }
  });
  try {
    const old = recoveryPairing("room-old");
    const restored = recoveryPairing("room-restored");
    const record = { id: "machine", name: "Cloud run", deviceId: "", pairingKey: old.rendezvousId, createdAt: old.createdAt };
    await settings.saveMachine(record, old);
    await settings.saveMachine({ ...record, pairingKey: restored.rendezvousId }, restored);
    await Promise.all([link.connectMachine(record), link.connectMachine({ ...record, pairingKey: restored.rendezvousId })]);
    assert.deepEqual(rooms, [old.rendezvousId, restored.rendezvousId]);
    assert.equal(link.roomLinkDown("machine"), false);
    assert.equal(link.status().length, 1);
  } finally { link.close(); setHostPlatform(undefined); await rm(dir, { recursive: true, force: true }); }
});
