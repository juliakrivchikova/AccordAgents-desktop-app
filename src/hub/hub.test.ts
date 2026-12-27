import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { EventEmitter, once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { ChatSearchService } from "../main/services/chatSearch";
import { createDeviceIdentity } from "../main/services/deviceIdentity";
import { signHubRequest, type HubSigningIdentity } from "../main/services/hubAuth";
import { StorageService } from "../main/services/storage";
import { BLOB_FRAGMENT_MAX_BYTES } from "../shared/deviceEventBlobs";
import { planUsageUpload } from "../shared/hubProtocol";
import { planUsageKey, validPlanUsage } from "./hubServer/requestChecks";
import { HubClient } from "../main/services/hubClient";
import { PlanUsageLink } from "../main/services/planUsageLink";
import type { PlanUsageSnapshot } from "../shared/types";
import { HubOps } from "./hubOps";
import { HUB_RETENTION_DEFAULTS, hubRetentionConfig } from "./hubRetention";
import { HubServer, certStamp } from "./hubServer";

type Identity = ReturnType<typeof createDeviceIdentity>;

async function hub(t: test.TestContext) {
  const dir = await mkdtemp(path.join(tmpdir(), "accord-hub-"));
  const storage = new StorageService({ dbPath: path.join(dir, "hub.sqlite3"), sqliteExecutable: "sqlite3" });
  await storage.init();
  const owner = createDeviceIdentity(new Date().toISOString());
  await storage.hub().setOwner({ deviceId: owner.originId, publicKeyDerBase64: owner.publicKeyDerBase64, name: "Desktop", addedAt: new Date().toISOString() });
  const ops = new HubOps(storage);
  const server = new HubServer({ hubId: "hub-test", version: "test", storage, search: new ChatSearchService(storage), vapidPublicKey: "BPUB", ops });
  const http = await server.listenHttp(0, "127.0.0.1");
  const base = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;
  t.after(async () => {
    await server.close();
    await rm(dir, { recursive: true, force: true });
  });
  const call = async (identity: HubSigningIdentity, method: string, pathWithQuery: string, body?: unknown, header?: string) => {
    const text = body === undefined ? "" : JSON.stringify(body);
    const response = await fetch(`${base}${pathWithQuery}`, {
      method,
      headers: { authorization: header ?? signHubRequest(identity, { method, pathWithQuery, body: text }), ...(body === undefined ? {} : { "content-type": "application/json" }) },
      ...(body === undefined ? {} : { body: text })
    });
    return { status: response.status, body: await response.json() as Record<string, unknown> };
  };
  return { dir, storage, ops, server, base, owner, call };
}

const roster = (h: Awaited<ReturnType<typeof hub>>, devices: Array<{ identity: Identity; role: string; name: string; machineId?: string }>) =>
  h.call(h.owner, "PUT", "/v1/roster", { devices: devices.map(({ identity, ...rest }) => ({ deviceId: identity.originId, publicKeyDerBase64: identity.publicKeyDerBase64, ...rest })) });

test("Usage refresh waits for the reporting machine through the hub, including unchanged readings and failures", async (t) => {
  const h = await hub(t);
  const machine = createDeviceIdentity(new Date().toISOString());
  await roster(h, [{ identity: machine, role: "machine", name: "Box", machineId: "m-1" }]);
  const events = new EventEmitter();
  const allowSocket = once(events, "allow-desktop-socket");
  let opening = true;
  let dispatched = false;
  const desktop = new HubClient({ url: h.base, identity: async () => {
    if (opening) { opening = false; await allowSocket; }
    return h.owner;
  }, fetchImpl: (url, init) => {
    if (String(url).endsWith("/plan-usage/refresh")) dispatched = true;
    return fetch(url, init);
  } });
  let droppedReceipt = false;
  const remote = new HubClient({ url: h.base, identity: async () => machine, fetchImpl: async (url, init) => {
    if (!droppedReceipt && init?.method === "PUT" && JSON.parse(String(init.body)).receipt) {
      droppedReceipt = true;
      return new Response("Temporarily unavailable", { status: 503 });
    }
    return fetch(url, init);
  } });
  const observedAt = new Date().toISOString();
  let snapshot: PlanUsageSnapshot = { provider: "codex-cli", hasPlanLimits: true, windows: [], facts: [], observedAt };
  const runner = { planUsage: () => [snapshot], onPlanUsageChanged: () => () => {}, refreshPlanUsage: async () => {
    events.emit("started");
    await once(events, "finish");
    return [snapshot];
  } };
  const link = new PlanUsageLink({ client: () => desktop, runner: { ...runner, planUsage: () => [] }, readsMachines: true, log: () => {} });
  const worker = new PlanUsageLink({ client: () => remote, runner, readsMachines: false, log: () => {} });
  const online = once(events, "online");
  let legacy = false;
  const off = remote.live((connected) => { if (connected) events.emit("online"); }, (frame) => {
    if (legacy && frame.type === "plan-usage-refresh") {
      void h.call(machine, "PUT", "/v1/plan-usage", { snapshots: [snapshot] });
    } else worker.handleLiveFrame(frame);
  });
  link.start();
  try {
    await online;
    for (const failed of [undefined, undefined, "read-failed"] as const) {
      const started = once(events, "started");
      snapshot = { ...snapshot, failure: failed };
      const refreshed = link.refresh({ machineId: "m-1", provider: "codex-cli", force: true });
      if (!dispatched) {
        await new Promise((resolve) => setTimeout(resolve, 20));
        assert.equal(dispatched, false, "HTTP must wait until the desktop can receive the receipt");
        events.emit("allow-desktop-socket");
      }
      await started;
      let done = false;
      void refreshed.then(() => { done = true; });
      await new Promise((resolve) => setTimeout(resolve, 10));
      assert.equal(done, false);
      events.emit("finish");
      const result = await refreshed;
      assert.equal(result.failed, failed);
      assert.equal(result.view.machines["m-1"].snapshots[0].observedAt, observedAt);
    }
    assert.equal(droppedReceipt, true);
    legacy = true;
    snapshot = { ...snapshot, failure: undefined, observedAt: new Date().toISOString() };
    const reported = await link.refresh({ machineId: "m-1", provider: "codex-cli", force: true });
    assert.equal(reported.failed, "unconfirmed");
    assert.equal(reported.view.machines["m-1"].snapshots[0].observedAt, snapshot.observedAt);
  } finally { off(); link.stop(); worker.stop(); }
});

test("A late upload to the old server leaves the new server's first upload pending", async (t) => {
  const first = await hub(t);
  const next = await hub(t);
  const events = new EventEmitter();
  const started = once(events, "started");
  const release = once(events, "release");
  const written = once(events, "written");
  const oldClient = new HubClient({ url: first.base, identity: async () => first.owner, fetchImpl: async (url, init) => {
    events.emit("started");
    await release;
    return fetch(url, init);
  } });
  const newClient = new HubClient({ url: next.base, identity: async () => next.owner, fetchImpl: async (url, init) => {
    const response = await fetch(url, init);
    if (response.ok && init?.method === "PUT") events.emit("written");
    return response;
  } });
  let client = oldClient;
  const snapshot: PlanUsageSnapshot = { provider: "gemini-cli", windows: [], facts: [], hasPlanLimits: false, observedAt: new Date().toISOString() };
  const link = new PlanUsageLink({ client: () => client, readsMachines: false, log: () => {},
    runner: { planUsage: () => [snapshot], refreshPlanUsage: async () => [snapshot], onPlanUsageChanged: () => () => {} } });
  link.start();
  try {
    await started;
    client = newClient;
    link.serverChanged();
    events.emit("release");
    await written;
    assert.deepEqual((await newClient.planUsage()).devices[0].snapshots, [snapshot]);
  } finally { link.stop(); }
});

test("Usage snapshot limits apply after normalization and UTF-8 serialization", () => {
  const at = new Date().toISOString();
  const base = { provider: "codex-cli", windows: [], facts: [], hasPlanLimits: true, observedAt: at, checkedAt: at, attemptedAt: at };
  const window = { id: "p", label: "Weekly", tone: "normal" };
  assert.equal(validPlanUsage({ snapshots: [{ ...base, windows: Array(12).fill(window) }] })[0].windows.length, 12);
  assert.throws(() => validPlanUsage({ snapshots: [{ ...base, windows: Array(13).fill(window) }] }));
  const snapshot = { ...base, facts: Array.from({ length: 8 }, () => ({ label: "x", value: "я".repeat(95) })) };
  const fill = 2048 - Buffer.byteLength(JSON.stringify(snapshot));
  for (const fact of snapshot.facts) fact.label += "x".repeat(Math.floor(fill / 8));
  snapshot.facts[0].label += "x".repeat(fill % 8);
  assert.equal(Buffer.byteLength(JSON.stringify(validPlanUsage({ snapshots: [snapshot] })[0])), 2048);
  const withStatus = { ...validPlanUsage({ snapshots: [snapshot] })[0], changedAt: at, needsVerification: true };
  const upload = planUsageUpload([withStatus]);
  assert.ok(Buffer.byteLength(JSON.stringify(upload.snapshots[0])) <= 2048);
  assert.deepEqual(validPlanUsage(upload)[0], withStatus);
  snapshot.facts[0].label += "x";
  assert.throws(() => validPlanUsage({ snapshots: [snapshot] }));
  // A device newer than this server reads a CLI it does not know yet: that
  // snapshot is left out, the others are kept; a malformed one still fails.
  const newer = validPlanUsage({ snapshots: [{ ...base, provider: "future-cli" }, base] });
  assert.deepEqual(newer.map((item) => item.provider), ["codex-cli"]);
  assert.throws(() => validPlanUsage({ snapshots: [{ ...base, provider: { name: "codex-cli" } }, base] }));
  assert.equal(validPlanUsage({ snapshots: [{ ...base, provider: "grok-cli" }] })[0].provider, "grok-cli");
});

test("only signed requests from devices on the roster are answered; health is open", async (t) => {
  const h = await hub(t);
  const health = await fetch(`${h.base}/v1/health`).then((response) => response.json()) as Record<string, unknown>;
  assert.equal(health.ok, true);
  assert.equal(health.head, 0, "the feed's newest place");
  assert.equal((await fetch(`${h.base}/v3/chats`)).status, 401, "unsigned");
  const stranger = createDeviceIdentity(new Date().toISOString());
  assert.equal((await h.call(stranger, "GET", "/v3/chats")).status, 401, "not on the roster");
  assert.equal((await h.call(h.owner, "GET", "/v3/chats")).status, 200);
  // The same signed request cannot be played again.
  const header = signHubRequest(h.owner, { method: "GET", pathWithQuery: "/v3/chats" });
  assert.equal((await h.call(h.owner, "GET", "/v3/chats", undefined, header)).status, 200);
  assert.equal((await h.call(h.owner, "GET", "/v3/chats", undefined, header)).status, 401, "replayed");
  // A signature is for its own path: the same header on another path fails.
  assert.equal((await h.call(h.owner, "GET", "/v3/feed?after=0", undefined, signHubRequest(h.owner, { method: "GET", pathWithQuery: "/v3/chats" }))).status, 401);
});

test("the owner keeps the roster; a phone it adds can read, and a machine cannot search", async (t) => {
  const h = await hub(t);
  const phone = createDeviceIdentity(new Date().toISOString());
  const machine = createDeviceIdentity(new Date().toISOString());
  assert.equal((await h.call(phone, "GET", "/v3/chats")).status, 401);
  const listed = await h.call(h.owner, "PUT", "/v1/roster", { devices: [
    // The owner sends itself too (as the desktop it is); it stays the owner.
    { deviceId: h.owner.originId, publicKeyDerBase64: h.owner.publicKeyDerBase64, role: "desktop", name: "Mac" },
    { deviceId: phone.originId, publicKeyDerBase64: phone.publicKeyDerBase64, role: "phone", name: "iPhone" },
    { deviceId: machine.originId, publicKeyDerBase64: machine.publicKeyDerBase64, role: "machine", name: "Box", machineId: "machine-1" }
  ] });
  assert.equal(listed.status, 200);
  assert.equal((listed.body.devices as unknown[]).length, 3, "owner kept");
  assert.equal((listed.body.devices as Array<{ deviceId: string; role: string }>).find((device) => device.deviceId === h.owner.originId)?.role, "owner");
  assert.equal((await h.call(phone, "GET", "/v3/chats")).status, 200);
  assert.equal((await h.call(phone, "PUT", "/v1/roster", { devices: [] })).status, 403, "only the owner changes the roster");
  assert.equal((await h.call(machine, "GET", "/v1/search?q=x")).status, 403);
  // A roster entry whose id does not derive from its key is refused.
  assert.equal((await h.call(h.owner, "PUT", "/v1/roster", { devices: [{ deviceId: phone.originId, publicKeyDerBase64: machine.publicKeyDerBase64, role: "phone", name: "x" }] })).status, 400);
});

test("the owner reads when each device last read the server's feed; nobody else reads the roster", async (t) => {
  const h = await hub(t);
  const machine = createDeviceIdentity(new Date().toISOString());
  await roster(h, [{ identity: machine, role: "machine", name: "Box", machineId: "machine-1" }]);
  let read = await h.call(h.owner, "GET", "/v1/roster");
  assert.equal(read.status, 200);
  assert.deepEqual(read.body.feedReads, [], "nobody read yet");
  assert.equal((await h.call(machine, "GET", "/v3/feed?after=0")).status, 200);
  read = await h.call(h.owner, "GET", "/v1/roster");
  const reads = read.body.feedReads as Array<{ deviceId: string; readAt: string }>;
  assert.deepEqual(reads.map((item) => item.deviceId), [machine.originId]);
  assert.ok(Number.isFinite(Date.parse(reads[0].readAt)));
  assert.equal((await h.call(machine, "GET", "/v1/roster")).status, 403);
});

test("the old order's routes are gone", async (t) => {
  const h = await hub(t);
  const machine = createDeviceIdentity(new Date().toISOString());
  await roster(h, [{ identity: machine, role: "machine", name: "Box", machineId: "machine-1" }]);
  for (const route of ["/v1/events?after=0", "/v1/chain?origin=x&scope=y&from=1&to=2", "/v1/snapshot?copy=1", "/v1/readers", "/v1/devices/known?ids=x"]) {
    assert.equal((await h.call(h.owner, "GET", route)).status, 404, route);
    assert.equal((await h.call(machine, "GET", route)).status, 404, route);
  }
  assert.equal((await h.call(machine, "POST", "/v1/events", { events: [] })).status, 404);
});

test("a device sits in a room only as what it is, and leaves when taken off the roster", async (t) => {
  const h = await hub(t);
  const machine = createDeviceIdentity(new Date().toISOString());
  await roster(h, [{ identity: machine, role: "machine", name: "Box", machineId: "machine-1" }]);
  const open = (identity: HubSigningIdentity, role: string) => {
    const pathWithQuery = `/v1/room?rid=rv-roles&role=${role}`;
    const auth = signHubRequest(identity, { method: "GET", pathWithQuery });
    const socket = new WebSocket(`${h.base.replace("http", "ws")}${pathWithQuery}&auth=${encodeURIComponent(auth)}`);
    return new Promise<{ socket: WebSocket; outcome: string }>((resolve) => {
      socket.addEventListener("open", () => resolve({ socket, outcome: "open" }));
      socket.addEventListener("error", () => resolve({ socket, outcome: "refused" }));
    });
  };
  assert.equal((await open(machine, "desktop")).outcome, "refused", "a machine cannot pose as a desktop");
  const seated = await open(machine, "machine");
  assert.equal(seated.outcome, "open");
  const closed = new Promise<void>((resolve) => seated.socket.addEventListener("close", () => resolve()));
  await h.call(h.owner, "PUT", "/v1/roster", { devices: [] });
  await closed;
});

test("a small request with a large body is refused before it is read in full", async (t) => {
  const h = await hub(t);
  const body = JSON.stringify({ devices: [], padding: "x".repeat(300 * 1024) });
  const response = await fetch(`${h.base}/v1/roster`, { method: "PUT", body, headers: { "content-type": "application/json", authorization: signHubRequest(h.owner, { method: "PUT", pathWithQuery: "/v1/roster", body }) } }).catch(() => undefined);
  assert.ok(!response || response.status === 413, `refused (${response?.status})`);
  const stranger = createDeviceIdentity(new Date().toISOString());
  const unknown = await fetch(`${h.base}/v3/ops`, { method: "POST", body: "{}", headers: { authorization: signHubRequest(stranger, { method: "POST", pathWithQuery: "/v3/ops", body: "{}" }) } });
  assert.equal(unknown.status, 401);
});

test("the live socket says where the server's feed stands, at once and after every accepted operation", async (t) => {
  const h = await hub(t);
  const auth = signHubRequest(h.owner, { method: "GET", pathWithQuery: "/v1/live" });
  const socket = new WebSocket(`${h.base.replace("http", "ws")}/v1/live?auth=${encodeURIComponent(auth)}`);
  const frames: Array<{ type: string; head: number }> = [];
  await new Promise<void>((resolve, reject) => {
    socket.addEventListener("message", (event) => {
      frames.push(JSON.parse(String(event.data)) as { type: string; head: number });
      if (frames.length === 1) resolve();
    });
    socket.addEventListener("error", () => reject(new Error("socket failed")));
  });
  const opId = `op-${createHash("sha256").update(randomBytes(8)).digest("hex").slice(0, 16)}`;
  const written = await h.call(h.owner, "POST", "/v3/ops", { ops: [{ opId, kind: "conversation.create", conversationId: "chat-live",
    conversation: { title: "Live", kind: "chat", createdAt: new Date().toISOString(), metadata: { participants: [] } } }] });
  assert.equal(written.status, 200, JSON.stringify(written.body));
  assert.equal((written.body.results as Array<{ status: string }>)[0]?.status, "accepted", JSON.stringify(written.body));
  for (let i = 0; i < 50 && frames.length < 2; i += 1) await new Promise((resolve) => setTimeout(resolve, 20));
  socket.close();
  assert.deepEqual(frames.map((frame) => [frame.type, frame.head]), [["ops", 0], ["ops", 1]], "no word of any other order");
  const refused = new WebSocket(`${h.base.replace("http", "ws")}/v1/live?auth=${encodeURIComponent(auth)}`);
  const outcome = await new Promise<string>((resolve) => {
    refused.addEventListener("open", () => resolve("open"));
    refused.addEventListener("error", () => resolve("refused"));
  });
  assert.equal(outcome, "refused", "the same signature does not open a second socket");
});

test("a body (a picture, an avatar) goes up in fragments and is read back; a wrong fragment never spoils a whole one", async (t) => {
  const h = await hub(t);
  const bytes = randomBytes(BLOB_FRAGMENT_MAX_BYTES + 1_000);
  const reference = { blobHash: `sha256:${createHash("sha256").update(bytes).digest("hex")}`, byteLength: bytes.length, fragments: 2 };
  const blobPath = (index: number) => `/v1/blobs/${reference.blobHash}?bytes=${reference.byteLength}&fragments=${reference.fragments}&index=${index}`;
  const fragment = (index: number) => bytes.subarray(index * BLOB_FRAGMENT_MAX_BYTES, (index + 1) * BLOB_FRAGMENT_MAX_BYTES);
  const put = (index: number, body: Buffer) => fetch(`${h.base}${blobPath(index)}`, { method: "PUT", headers: { authorization: signHubRequest(h.owner, { method: "PUT", pathWithQuery: blobPath(index), body }) }, body });
  for (let index = 0; index < reference.fragments; index += 1) assert.equal((await put(index, fragment(index))).status, 200);
  await put(0, Buffer.alloc(fragment(0).length, 1));
  const back = await fetch(`${h.base}${blobPath(0)}`, { headers: { authorization: signHubRequest(h.owner, { method: "GET", pathWithQuery: blobPath(0) }) } });
  assert.deepEqual(Buffer.from(await back.arrayBuffer()), fragment(0), "the whole body stands");
  assert.equal(await h.storage.deviceEventBlobs().verify({ type: "device.event.blob", ...reference }), true);
});

test("rooms pass live messages between the User's devices and keep nothing", async (t) => {
  const h = await hub(t);
  const machine = createDeviceIdentity(new Date().toISOString());
  await roster(h, [{ identity: machine, role: "machine", name: "Box", machineId: "machine-1" }]);
  const { HubTunnelClient } = await import("../main/services/hubTunnelClient");
  const desktopTunnel = new HubTunnelClient({ hubUrl: h.base, rendezvousId: "rv-test", role: "desktop", identity: async () => h.owner, reconnectDelayMs: 50 });
  const machineTunnel = new HubTunnelClient({ hubUrl: h.base, rendezvousId: "rv-test", role: "machine", identity: async () => machine, reconnectDelayMs: 50 });
  t.after(() => { desktopTunnel.close(); machineTunnel.close(); });
  const desktopPeers: string[] = [];
  const machineReceived: string[] = [];
  desktopTunnel.on("peer", (event) => desktopPeers.push(event.type === "peer-connected" ? `+${event.peer.deviceId}` : event.type === "peer-disconnected" ? `-${event.peer.deviceId}` : event.type));
  machineTunnel.on("message", (message) => machineReceived.push(message.ciphertext));
  await desktopTunnel.connect();
  const wait = async (check: () => boolean) => { for (let i = 0; i < 100 && !check(); i += 1) await new Promise((resolve) => setTimeout(resolve, 20)); };
  await wait(() => desktopPeers.includes("ready"));
  await machineTunnel.connect();
  await wait(() => desktopPeers.includes(`+${machine.originId}`));
  assert.ok(desktopPeers.includes(`+${machine.originId}`), "the desktop sees the machine arrive");
  await desktopTunnel.sendCiphertext({ logicalMessageId: "m1", ciphertext: "sealed-hello", to: machine.originId });
  await wait(() => machineReceived.length === 1);
  assert.deepEqual(machineReceived, ["sealed-hello"]);
  machineTunnel.close();
  await wait(() => desktopPeers.includes(`-${machine.originId}`));
  assert.ok(desktopPeers.includes(`-${machine.originId}`), "and leave");
  // One closed while it still connects does not come after all.
  const late: InstanceType<typeof HubTunnelClient> = new HubTunnelClient({ hubUrl: h.base, rendezvousId: "rv-test", role: "machine", identity: async () => { late.close(); return machine; } });
  await late.connect();
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.equal(desktopPeers.filter((event) => event.startsWith("+")).length, 1);
  // Nothing was kept: the feed is still empty.
  assert.equal(await h.ops.head(), 0);
});

test("a device that takes its own seat again is announced to the room, so the others greet it again", async (t) => {
  const h = await hub(t);
  const machine = createDeviceIdentity(new Date().toISOString());
  await roster(h, [{ identity: machine, role: "machine", name: "Box", machineId: "machine-1" }]);
  const { HubTunnelClient } = await import("../main/services/hubTunnelClient");
  const desktopTunnel = new HubTunnelClient({ hubUrl: h.base, rendezvousId: "rv-seat", role: "desktop", identity: async () => h.owner, reconnectDelayMs: 50 });
  const first = new HubTunnelClient({ hubUrl: h.base, rendezvousId: "rv-seat", role: "machine", identity: async () => machine, reconnectDelayMs: 50 });
  // The machine's new process, while the server has not seen the old socket close.
  const second = new HubTunnelClient({ hubUrl: h.base, rendezvousId: "rv-seat", role: "machine", identity: async () => machine, reconnectDelayMs: 50 });
  t.after(() => { desktopTunnel.close(); first.close(); second.close(); });
  const desktopPeers: string[] = [];
  desktopTunnel.on("peer", (event) => desktopPeers.push(event.type === "peer-connected" ? `+${event.peer.deviceId}` : event.type === "peer-disconnected" ? `-${event.peer.deviceId}` : event.type));
  const wait = async (check: () => boolean) => { for (let i = 0; i < 100 && !check(); i += 1) await new Promise((resolve) => setTimeout(resolve, 20)); };
  await desktopTunnel.connect();
  await wait(() => desktopPeers.includes("ready"));
  await first.connect();
  await wait(() => desktopPeers.filter((item) => item === `+${machine.originId}`).length === 1);
  const firstStates: string[] = [];
  first.on("state", (state) => firstStates.push(state));
  await second.connect();
  await wait(() => desktopPeers.filter((item) => item === `+${machine.originId}`).length === 2);
  // The replaced connection is closed by the server; whatever its close
  // could cause has happened before the desktop's view is judged.
  await wait(() => firstStates.includes("closed"));
  assert.ok(firstStates.includes("closed"), "the older connection gives up its seat");
  await desktopTunnel.sendCiphertext({ logicalMessageId: "after", ciphertext: "ping", to: machine.originId }).catch(() => undefined);
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.deepEqual(desktopPeers.filter((item) => item.endsWith(machine.originId)), [`+${machine.originId}`, `+${machine.originId}`],
    "the new connection is announced, and the replaced one does not read as the machine leaving");
});

test("a desktop whose seat another copy of it took comes back once that copy is gone", async (t) => {
  const h = await hub(t);
  const machine = createDeviceIdentity(new Date().toISOString());
  await roster(h, [{ identity: machine, role: "machine", name: "Box", machineId: "machine-1" }]);
  const { HubTunnelClient } = await import("../main/services/hubTunnelClient");
  const machineTunnel = new HubTunnelClient({ hubUrl: h.base, rendezvousId: "rv-back", role: "machine", identity: async () => machine, reconnectDelayMs: 50 });
  const logged: string[] = [];
  const desktop = new HubTunnelClient({ hubUrl: h.base, rendezvousId: "rv-back", role: "desktop", identity: async () => h.owner, reconnectDelayMs: 50, replacedRetryMs: 150,
    log: (event) => { logged.push(event); } });
  desktop.on("error", () => undefined);
  // A second copy of the same desktop (a copy of its profile) that runs a while.
  const copy = new HubTunnelClient({ hubUrl: h.base, rendezvousId: "rv-back", role: "desktop", identity: async () => h.owner, reconnectDelayMs: 50, replacedRetryMs: 150 });
  const copyStates: string[] = [];
  copy.on("state", (state) => copyStates.push(state));
  t.after(() => { machineTunnel.close(); desktop.close(); copy.close(); });
  const seen: string[] = [];
  machineTunnel.on("peer", (event) => seen.push(event.type === "peer-connected" ? `+${event.peer.deviceId}` : event.type === "peer-disconnected" ? `-${event.peer.deviceId}` : event.type));
  const states: string[] = [];
  desktop.on("state", (state) => states.push(state));
  const wait = async (check: () => boolean) => { for (let i = 0; i < 150 && !check(); i += 1) await new Promise((resolve) => setTimeout(resolve, 20)); };
  const desktopEvents = () => seen.filter((item) => item.endsWith(h.owner.originId));
  await machineTunnel.connect();
  await wait(() => seen.includes("ready"));
  await desktop.connect();
  await wait(() => desktopEvents().length === 1);
  await copy.connect();
  await wait(() => states.includes("tunnel-reconnecting"));
  assert.ok(!states.includes("closed"), "pushed out, the desktop does not stop for good");
  // While the copy runs, the desktop asks only for a free seat: the two do
  // not push each other out in turn.
  await wait(() => logged.filter((event) => event === "hub-room.seat-taken").length >= 3);
  assert.ok(logged.filter((event) => event === "hub-room.seat-taken").length >= 3, "the desktop kept asking");
  assert.deepEqual(desktopEvents(), [`+${h.owner.originId}`, `+${h.owner.originId}`], "the copy keeps the seat while it is there");
  assert.equal(copy.currentState(), "connected");
  assert.ok(!copyStates.includes("tunnel-reconnecting"), "the copy is never pushed out");
  copy.close();
  await wait(() => desktopEvents().length === 4);
  assert.deepEqual(desktopEvents(), [`+${h.owner.originId}`, `+${h.owner.originId}`, `-${h.owner.originId}`, `+${h.owner.originId}`],
    "the copy takes the seat and leaves; the desktop comes back and the machine sees it again");
  assert.equal(desktop.currentState(), "connected");
});

test("a room link whose first join failed before it reached the server is tried again", async (t) => {
  const h = await hub(t);
  const { HubTunnelClient } = await import("../main/services/hubTunnelClient");
  let reads = 0;
  // Its identity could not be read the first time (a keychain hiccup, say).
  const client = new HubTunnelClient({ hubUrl: h.base, rendezvousId: "rv-retry", role: "desktop", reconnectDelayMs: 20,
    identity: async () => { reads += 1; if (reads === 1) throw new Error("identity unavailable"); return h.owner; } });
  t.after(() => client.close());
  await assert.rejects(client.connect(), /identity unavailable/);
  for (let i = 0; i < 100 && client.currentState() !== "connected"; i += 1) await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(client.currentState(), "connected");
});

test("a room join the server never answers is given up and tried again", async (t) => {
  const { createServer } = await import("node:net");
  // Takes the connection and says nothing: a connection the network dropped.
  const held: import("node:net").Socket[] = [];
  const silent = createServer((socket) => { held.push(socket); });
  await new Promise<void>((resolve) => silent.listen(0, "127.0.0.1", resolve));
  t.after(() => { for (const socket of held) socket.destroy(); silent.close(); });
  const { HubTunnelClient } = await import("../main/services/hubTunnelClient");
  const owner = createDeviceIdentity(new Date().toISOString());
  const client = new HubTunnelClient({ hubUrl: `http://127.0.0.1:${(silent.address() as AddressInfo).port}`, rendezvousId: "rv-silent", role: "desktop",
    identity: async () => owner, reconnectDelayMs: 20, handshakeTimeoutMs: 150 });
  t.after(() => client.close());
  const states: string[] = [];
  client.on("state", (state) => states.push(state));
  client.on("error", () => undefined);
  await client.connect();
  for (let i = 0; i < 100 && held.length < 2; i += 1) await new Promise((resolve) => setTimeout(resolve, 20));
  assert.ok(held.length >= 2, "a second join was tried after the first got no answer");
  assert.ok(states.includes("tunnel-reconnecting"));
});

test("a renewed certificate is noticed though its chain ends the same as before", async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "accord-hub-cert-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const files = { cert: path.join(dir, "fullchain.pem"), key: path.join(dir, "privkey.pem") };
  const intermediate = "-----BEGIN CERTIFICATE-----\nINTERMEDIATE\n-----END CERTIFICATE-----\n";
  await writeFile(files.cert, `-----BEGIN CERTIFICATE-----\nLEAF-ONE\n-----END CERTIFICATE-----\n${intermediate}`);
  await writeFile(files.key, "KEY-ONE");
  const before = certStamp(files);
  await writeFile(files.cert, `-----BEGIN CERTIFICATE-----\nLEAF-TWO\n-----END CERTIFICATE-----\n${intermediate}`);
  await writeFile(files.key, "KEY-TWO");
  assert.notEqual(certStamp(files), before);
});

test("a certificate left empty by a sudden stop keeps the hub running on plain HTTP", async (t) => {
  const h = await hub(t);
  const files = { cert: path.join(h.dir, "fullchain.pem"), key: path.join(h.dir, "privkey.pem") };
  await writeFile(files.cert, "");
  await writeFile(files.key, "");
  const https = await h.server.listenHttps(0, files, "127.0.0.1");
  assert.ok((https.address() as AddressInfo).port > 0);
  // The certificate check and the health check still answer.
  assert.equal((await fetch(`${h.base}/v1/health`)).status, 200);
});

test("closing the hub ends connections that are still open at once", async (t) => {
  const h = await hub(t);
  const net = await import("node:net");
  const port = Number(new URL(h.base).port);
  // A request whose body never finishes, as a stalled phone would leave one.
  const socket = net.connect(port, "127.0.0.1");
  await new Promise<void>((resolve) => socket.once("connect", () => resolve()));
  socket.write(`POST /v3/ops HTTP/1.1\r\nHost: x\r\nAuthorization: ${signHubRequest(h.owner, { method: "POST", pathWithQuery: "/v3/ops", body: "{}" })}\r\nContent-Length: 1000\r\n\r\n{`);
  await new Promise((resolve) => setTimeout(resolve, 100));
  const started = Date.now();
  await h.server.close();
  assert.ok(Date.now() - started < 2_000, `closed in ${Date.now() - started} ms`);
  socket.destroy();
});

test("retention thresholds come from the environment only as positive whole numbers", () => {
  const config = hubRetentionConfig({ ACCORDAGENTS_HUB_KEEP_FEED_MS: "60000", ACCORDAGENTS_HUB_RETENTION_BATCH: "-5", ACCORDAGENTS_HUB_RETENTION_MAX_BATCHES: "1.5" });
  assert.equal(config.feedMs, 60_000);
  assert.equal(config.batch, HUB_RETENTION_DEFAULTS.batch);
  assert.equal(config.maxBatches, HUB_RETENTION_DEFAULTS.maxBatches);
});

test("a machine's plan usage is kept for the computer, which asks that machine to read again through the server", async (t) => {
  const h = await hub(t);
  const machine = createDeviceIdentity(new Date().toISOString());
  const phone = createDeviceIdentity(new Date().toISOString());
  const readingPhone = createDeviceIdentity(new Date().toISOString());
  await h.call(h.owner, "PUT", "/v1/roster", { devices: [
    { deviceId: machine.originId, publicKeyDerBase64: machine.publicKeyDerBase64, role: "machine", name: "Box", machineId: "machine-1" },
    { deviceId: phone.originId, publicKeyDerBase64: phone.publicKeyDerBase64, role: "phone", name: "iPhone" },
    { deviceId: readingPhone.originId, publicKeyDerBase64: readingPhone.publicKeyDerBase64, role: "phone", name: "iPad", scope: { scope: "device" } }
  ] });
  const checkedAt = new Date().toISOString();
  const snapshot = { checkedAt, attemptedAt: checkedAt, changedAt: checkedAt, provider: "codex-cli", hasPlanLimits: true, windows: [{ id: "primary", label: "Weekly limit", usedPercent: 82, tone: "warning" }],
    facts: [], observedAt: new Date().toISOString() };
  assert.equal((await h.call(machine, "PUT", "/v1/plan-usage", { snapshots: [snapshot] })).status, 200);
  assert.equal((await h.call(phone, "PUT", "/v1/plan-usage", { snapshots: [snapshot] })).status, 403, "a phone runs no member");
  assert.equal((await h.call(machine, "PUT", "/v1/plan-usage", { snapshots: [{ ...snapshot, windows: [{ ...snapshot.windows[0], usedPercent: 140 }] }] })).status, 400);
  const read = await h.call(h.owner, "GET", "/v1/plan-usage");
  const devices = read.body.devices as Array<{ machineId?: string; snapshots: Array<{ windows: Array<{ usedPercent: number }> }> }>;
  assert.deepEqual(devices.map((device) => [device.machineId, device.snapshots[0]?.windows[0]?.usedPercent]), [["machine-1", 82]], "the refused put kept nothing");
  assert.deepEqual(devices[0].snapshots[0], snapshot);
  assert.equal((devices[0] as { receiptsSupported?: boolean }).receiptsSupported, false, "a machine that puts no receipts says so by omitting them");
  const old = { ...snapshot, changedAt: new Date(0).toISOString(), windows: [] };
  await h.call(machine, "PUT", "/v1/plan-usage", { snapshots: [old] });
  const afterOld = (await h.call(h.owner, "GET", "/v1/plan-usage")).body.devices as typeof devices;
  assert.deepEqual(afterOld[0].snapshots, devices[0].snapshots, "older uploads preserve newer readings");
  assert.equal((await h.call(machine, "GET", "/v1/plan-usage")).status, 403);
  // A phone without the scope to read every chat reads no usage and asks no machine.
  assert.equal((await h.call(phone, "GET", "/v1/plan-usage")).status, 403);
  assert.equal((await h.call(phone, "POST", "/v1/plan-usage/refresh", { machineId: "machine-1", provider: "codex-cli" })).status, 403);
  assert.equal((await h.call(readingPhone, "GET", "/v1/plan-usage")).status, 200);
  // A put after a restart that read only Claude keeps the Codex reading.
  assert.equal((await h.call(machine, "PUT", "/v1/plan-usage", { snapshots: [{ ...snapshot, provider: "claude-code" }] })).status, 200);
  const merged = (await h.call(h.owner, "GET", "/v1/plan-usage")).body.devices as Array<{ snapshots: Array<{ provider: string }> }>;
  assert.deepEqual(merged[0]?.snapshots.map((item) => item.provider).sort(), ["claude-code", "codex-cli"]);
  // Offline: nobody took the request.
  assert.equal((await h.call(h.owner, "POST", "/v1/plan-usage/refresh", { machineId: "machine-1", provider: "codex-cli" })).body.delivered, false);

  const auth = signHubRequest(machine, { method: "GET", pathWithQuery: "/v1/live" });
  const socket = new WebSocket(`${h.base.replace("http", "ws")}/v1/live?auth=${encodeURIComponent(auth)}`);
  const frames: Array<{ type: string; provider?: string }> = [];
  await new Promise<void>((resolve, reject) => {
    socket.addEventListener("message", (event) => {
      frames.push(JSON.parse(String(event.data)) as { type: string });
      resolve();
    });
    socket.addEventListener("error", () => reject(new Error("socket failed")));
  });
  assert.equal((await h.call(h.owner, "POST", "/v1/plan-usage/refresh", { machineId: "machine-1", provider: "codex-cli", force: true, requestId: "fda20641-872b-4dd7-9625-f712730e436a" })).body.delivered, true);
  // The User's Refresh reaches the machine as hers, so it reads during its pause after failures too.
  assert.equal((await h.call(h.owner, "POST", "/v1/plan-usage/refresh", { machineId: "machine-1", provider: "codex-cli", force: true, userRequested: true })).body.delivered, true);
  for (let i = 0; i < 50 && frames.filter((frame) => frame.type === "plan-usage-refresh").length < 2; i += 1) await new Promise((resolve) => setTimeout(resolve, 20));
  socket.close();
  assert.deepEqual(frames.filter((frame) => frame.type === "plan-usage-refresh"), [
    { type: "plan-usage-refresh", provider: "codex-cli", force: true, requestId: "fda20641-872b-4dd7-9625-f712730e436a" },
    { type: "plan-usage-refresh", provider: "codex-cli", force: true, userRequested: true }
  ]);
});

test("A machine's usage put before receipts existed is not taken for a machine without them", async (t) => {
  const h = await hub(t);
  const machine = createDeviceIdentity(new Date().toISOString());
  await roster(h, [{ identity: machine, role: "machine", name: "Box", machineId: "m-1" }]);
  const snapshot: PlanUsageSnapshot = { provider: "codex-cli", hasPlanLimits: true, windows: [], facts: [], observedAt: new Date().toISOString() };
  // What the server kept from a machine before this version: no receiptsSupported at all.
  await h.storage.hub().setDocument(planUsageKey(machine.originId), { snapshots: [snapshot], updatedAt: snapshot.observedAt }, snapshot.observedAt);
  const devices = (await h.call(h.owner, "GET", "/v1/plan-usage")).body.devices as Array<{ machineId?: string; receiptsSupported?: boolean }>;
  assert.deepEqual(devices.map((device) => [device.machineId, "receiptsSupported" in device]), [["m-1", false]]);
  // The computer asks that machine and waits for its receipt instead of answering "cannot confirm" at once.
  const asked: Array<Record<string, unknown>> = [];
  let read = 0;
  const client = {
    live: (status: (connected: boolean) => void) => { setImmediate(() => status(true)); return () => undefined; },
    planUsage: async () => { read++; return { devices: devices.map((device) => ({ ...device, snapshots: [snapshot], updatedAt: snapshot.observedAt })) }; },
    requestPlanUsageRefresh: async (request: Record<string, unknown>) => { asked.push(request); return { ok: true, delivered: true, receiptsSupported: true }; },
    putPlanUsage: async () => ({ ok: true })
  };
  const link = new PlanUsageLink({ client: () => client as unknown as HubClient, readsMachines: true, log: () => {},
    runner: { planUsage: () => [], refreshPlanUsage: async () => [], onPlanUsageChanged: () => () => {} } });
  link.start();
  try {
    for (let i = 0; i < 50 && !read; i += 1) await new Promise((resolve) => setTimeout(resolve, 5));
    await new Promise((resolve) => setTimeout(resolve, 5));
    const result = link.refresh({ machineId: "m-1", provider: "codex-cli", force: true, userRequested: true });
    for (let i = 0; i < 50 && !asked.length; i += 1) await new Promise((resolve) => setTimeout(resolve, 5));
    assert.deepEqual(asked.map(({ requestId: _id, ...rest }) => rest), [{ machineId: "m-1", provider: "codex-cli", force: true, userRequested: true }]);
    let settled = false;
    void result.then(() => { settled = true; });
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(settled, false, "the old document alone does not make it 'unconfirmed'");
    link.handleLiveFrame({ type: "plan-usage", deviceId: machine.originId, machineId: "m-1", receipt: { requestId: asked[0].requestId, provider: "codex-cli" } });
    assert.equal((await result).failed, undefined);
  } finally { link.stop(); }
});

test("A machine reads for the reason the computer asked: the User's Refresh, the ring's check, an event", async () => {
  const reasons: unknown[] = [];
  const link = new PlanUsageLink({ client: () => undefined, readsMachines: false, log: () => {},
    runner: { planUsage: () => [], refreshPlanUsage: async (_provider, reason) => { reasons.push(reason); return []; }, onPlanUsageChanged: () => () => {} } });
  link.handleLiveFrame({ type: "plan-usage-refresh", provider: "codex-cli", force: true, userRequested: true });
  link.handleLiveFrame({ type: "plan-usage-refresh", provider: "codex-cli", force: true });
  link.handleLiveFrame({ type: "plan-usage-refresh", provider: "codex-cli" });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(reasons, ["user", "check", "event"]);
});

test("A device's usage goes to the server at once when its figures change, its check times at most once a minute, and a Refresh's answer even while the server is away", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.parse("2026-12-03T12:00:00.000Z") });
  const flush = async () => { for (let i = 0; i < 5; i += 1) await new Promise((resolve) => process.nextTick(resolve)); };
  const puts: Array<{ usedPercent?: number; checkedAt?: string; receipt?: string }> = [];
  let online = true;
  const client = { putPlanUsage: async (snapshots: PlanUsageSnapshot[], receipt?: { requestId: string }) => {
    puts.push({ usedPercent: snapshots[0]?.windows[0]?.usedPercent, checkedAt: snapshots[0]?.checkedAt, receipt: receipt?.requestId });
    return { ok: true };
  } };
  let listener: (() => void) | undefined;
  const reading = (usedPercent: number): PlanUsageSnapshot => {
    const at = new Date().toISOString();
    return { provider: "codex-cli", hasPlanLimits: true, facts: [], observedAt: at, checkedAt: at, changedAt: at, attemptedAt: at,
      windows: [{ id: "primary", label: "Weekly limit", usedPercent, tone: "normal" }] };
  };
  let snapshot = reading(40);
  const link = new PlanUsageLink({ client: () => online ? client as unknown as HubClient : undefined, readsMachines: false, log: () => {},
    runner: { planUsage: () => [snapshot], refreshPlanUsage: async () => [snapshot], onPlanUsageChanged: (next) => { listener = () => next([snapshot]); return () => {}; } } });
  link.start();
  try {
    t.mock.timers.tick(0);
    await flush();
    assert.equal(puts.length, 1);
    // The ring's poll read the same figures again: only its time changed.
    t.mock.timers.tick(5_000);
    snapshot = reading(40);
    listener?.();
    t.mock.timers.tick(2_000);
    await flush();
    assert.equal(puts.length, 1, "a check that changed nothing does not wake every device");
    t.mock.timers.tick(53_000);
    await flush();
    assert.deepEqual(puts.map((put) => put.checkedAt), [puts[0].checkedAt, snapshot.checkedAt], "its time goes up a minute after the last put");
    // New figures go at once (after the burst delay).
    snapshot = reading(41);
    listener?.();
    t.mock.timers.tick(2_000);
    await flush();
    assert.equal(puts.at(-1)?.usedPercent, 41);
    // The server is away when the machine answers a Refresh: the answer still goes up once it is back.
    online = false;
    link.handleLiveFrame({ type: "plan-usage-refresh", provider: "codex-cli", force: true, userRequested: true, requestId: "0e7f2a52-9c1e-4d5b-8a63-0f1f4b8e9a10" });
    await flush();
    const count = puts.length;
    online = true;
    t.mock.timers.tick(3_000);
    await flush();
    assert.deepEqual(puts.slice(count).map((put) => put.receipt), ["0e7f2a52-9c1e-4d5b-8a63-0f1f4b8e9a10"]);
  } finally { link.stop(); }
});

test("A reading stamped by a device clock that ran fast does not freeze that device's usage on the server", async (t) => {
  const h = await hub(t);
  const machine = createDeviceIdentity(new Date().toISOString());
  await roster(h, [{ identity: machine, role: "machine", name: "Box", machineId: "m-1" }]);
  const reading = (changedAt: string, usedPercent: number) => ({ provider: "codex-cli", hasPlanLimits: true, facts: [], observedAt: changedAt, changedAt,
    windows: [{ id: "primary", label: "Weekly limit", usedPercent, tone: "normal" }] });
  const usedPercent = async () => ((await h.call(h.owner, "GET", "/v1/plan-usage")).body.devices as Array<{ snapshots: Array<{ windows: Array<{ usedPercent: number }> }> }>)[0].snapshots[0].windows[0].usedPercent;
  await h.call(machine, "PUT", "/v1/plan-usage", { snapshots: [reading(new Date(Date.now() + 3 * 3_600_000).toISOString(), 10)] });
  assert.equal(await usedPercent(), 10);
  // The clock was corrected: later readings carry earlier times.
  await h.call(machine, "PUT", "/v1/plan-usage", { snapshots: [reading(new Date().toISOString(), 11)] });
  assert.equal(await usedPercent(), 11);
  // An older reading than one stamped in the present is still held back.
  await h.call(machine, "PUT", "/v1/plan-usage", { snapshots: [reading(new Date(Date.now() - 60_000).toISOString(), 9)] });
  assert.equal(await usedPercent(), 11);
});
