import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import type { SemanticSettingsView } from "../../shared/memory";
import type { TaskBoard, TaskListValue, TaskRecord } from "../../shared/tasks";
import type { UrgentAlertSettingsView } from "../../shared/urgentAlerts";
import { composeHub } from "../../hub/main";
import { DeviceIdentityService } from "./deviceIdentity";
import { MemoryMirror } from "./memoryMirror";
import type { CopyLink } from "./serverCopies/serverCopies";
import { SettingsCopy, type Sealer } from "./serverCopies/settingsCopy";
import { TaskCopy } from "./serverCopies/taskCopy";
import { ServerChatLink } from "./serverChatLink";
import { StorageService } from "./storage";
import { CHAT_A, PROJECT, chat, chatService, main, ok, save, taylor, trace, until } from "./test/tasksServer";

/**
 * The User moves to another server of hers: the board, the alert settings
 * and the OpenAI key go with the chats (the User, 2026-12-22: they stayed on
 * the server she left, and an urgent alert went nowhere). Two real servers,
 * her computer linking to one and then the other, as a new setup does.
 */

const TELEGRAM = "https://telegram.test";
const BOT = "123456:ABCDEFGHIJKLMNOPQRSTUVWXYZ012345";
const SID = `AC${"1".repeat(32)}`;
const TOKEN = "a".repeat(32);
const OPENAI_KEY = `sk-${"k".repeat(40)}`;
const HER_CHAT = 4242;

/** One Telegram bot both servers may read, and OpenAI. */
function outside() {
  const polls: Record<string, number[]> = {};
  const fetchFor = (hub: string) => (async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    const body = typeof init?.body === "string" ? JSON.parse(init.body) as Record<string, unknown> : {};
    const ok = (result: unknown) => Response.json({ ok: true, result });
    if (url.startsWith(TELEGRAM)) {
      const method = url.split("/").pop();
      if (!url.includes(`/bot${BOT}/`)) return Response.json({ ok: false, error_code: 401, description: "Unauthorized" }, { status: 401 });
      if (method === "getUpdates") {
        (polls[hub] ??= []).push(Number(body.offset ?? 0));
        await new Promise((resolve) => setTimeout(resolve, 30));
        return ok([]);
      }
      if (method === "getMe") return ok({ id: 1, is_bot: true, username: "accord_bot", first_name: "Accord" });
      return ok(true);
    }
    if (url === "https://api.openai.com/v1/embeddings") {
      return Response.json({ data: (body.input as string[]).map((_, index) => ({ index, embedding: new Array(1536).fill(0.01) })) });
    }
    return new Response("", { status: 201 });
  }) as typeof fetch;
  return { polls, fetchFor };
}

function vapid() {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const jwk = publicKey.export({ format: "jwk" });
  const point = Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x!, "base64url"), Buffer.from(jwk.y!, "base64url")]);
  return { publicKey: point.toString("base64url"), privateJwk: privateKey.export({ format: "jwk" }) };
}

async function twoServers(t: test.TestContext) {
  const dir = await mkdtemp(path.join(tmpdir(), "accord-server-move-"));
  const desktopStorage = new StorageService({ dbPath: path.join(dir, "desktop.sqlite3") });
  const desktopEvents = new DeviceIdentityService(desktopStorage);
  const identity = await desktopEvents.getOrCreateDeviceIdentity();
  const world = outside();
  const servers: Array<{ url: string; storage: StorageService; close(): Promise<void>; down(): void; up(): Promise<unknown> }> = [];
  for (const hubId of ["hub-a", "hub-b"]) {
    const storage = new StorageService({ dbPath: path.join(dir, `${hubId}.sqlite3`), sqliteExecutable: "sqlite3" });
    await storage.init();
    await storage.hub().setOwner({ deviceId: identity.originId, publicKeyDerBase64: identity.publicKeyDerBase64, name: "Desktop", addedAt: new Date().toISOString() });
    // Hers as she set them up on the first; the second has a wait of its own.
    await storage.hub().setDocument("urgent-alerts", hubId === "hub-a" ? {
      version: 1, waitMinutes: 7,
      telegram: { token: BOT, botUsername: "accord_bot", chatId: HER_CHAT, chatName: "Svetlana", connected: true, offset: 31 },
      phone: { accountSid: SID, authToken: TOKEN, from: "+14155550134", to: "+35799000222", trial: true, accountName: "My first account" }
    } : { version: 1, waitMinutes: 3 }, new Date().toISOString());
    const composed = composeHub({
      storage, hubId, version: "test", keys: vapid(), log: (event, payload) => trace(hubId, event, payload), fetchImpl: world.fetchFor(hubId),
      alerts: { telegramBaseUrl: TELEGRAM, telegramWaitSeconds: 1, telegramRetryMs: 20, publicUrlOverride: "" }
    });
    let http = await composed.server.listenHttp(0, "127.0.0.1");
    const port = (http.address() as AddressInfo).port;
    servers.push({
      url: `http://127.0.0.1:${port}`, storage, close: composed.close,
      // The server stops answering for a while (its machine is off), then answers again.
      down: () => { http.close(); http.closeAllConnections(); },
      up: async () => { http = await composed.server.listenHttp(port, "127.0.0.1"); }
    });
  }
  const desktopChat = chatService(desktopStorage, "desktop");
  await save(desktopChat, chat(CHAT_A, PROJECT, [main, taylor], "Board"));
  const log = (event: string, payload: Record<string, unknown>) => trace("desktop", event, payload);
  const tasks = new TaskCopy(() => desktopStorage.sqlExecutor(), () => desktopStorage.hub(), log);
  const settings = new SettingsCopy(() => desktopStorage.hub(), sealer, log);
  let current = 0;
  const link = new ServerChatLink({
    storage: desktopStorage, chat: desktopChat, identity: () => desktopEvents.getOrCreateDeviceIdentity(),
    hubConfig: async () => ({ url: servers[current].url, hubId: ["hub-a", "hub-b"][current] }), machineNames: async () => [],
    movesChats: true, memoryMirror: new MemoryMirror(() => desktopStorage.sqlExecutor(), () => desktopStorage.hub(), log),
    copies: [tasks, settings], log
  });
  t.after(async () => {
    await link.stop();
    for (const server of servers) await server.close();
    await desktopChat.settleChatSaves();
    await new Promise((resolve) => setTimeout(resolve, 200));
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  /** As a new setup does: her settings name the server, then the link starts again. */
  const linkTo = async (index: number) => {
    current = index;
    await link.stop();
    await link.start();
    await until(async () => (await link.status())?.ready, (ready) => ready === true);
    const hubId = ["hub-a", "hub-b"][index];
    await until(async () => !await tasks.needsMove(hubId) && !await settings.needsMove(hubId), (moved) => moved);
  };
  const alertSettings = async () => ok<UrgentAlertSettingsView>(await link.alerts({ action: "settings" }));
  const listed = async () => ok<TaskListValue>(await link.tasks({ action: "list", project: PROJECT })).tasks.map((task) => task.title).sort();
  return { link, linkTo, servers, world, tasks, settings, desktopStorage, alertSettings, listed };
}

/** Stands in for the system's secret store: nothing readable is kept. */
const sealer: Sealer = {
  available: () => true,
  seal: (text) => `sealed:${Buffer.from(text).toString("base64").split("").reverse().join("")}`,
  open: (sealed) => Buffer.from(sealed.slice("sealed:".length).split("").reverse().join(""), "base64").toString()
};

test("the board, the alert settings and the search key move with the chats to another server, and only what it lacks", async (t) => {
  const { link, linkTo, servers, world, tasks, desktopStorage, alertSettings, listed } = await twoServers(t);
  await linkTo(0);
  ok(await link.memory({ action: "semantic-key", key: OPENAI_KEY }));
  const create = async (title: string) => ok<TaskRecord>(await link.tasks({ action: "create", requestId: title.replace(/[^A-Za-z0-9]/g, "-"), project: PROJECT, chat: CHAT_A, title, type: "feature" }));
  const kept = await create("Twilio reaches the server");
  await create("Heap from the server's memory");
  const deleted = await create("A task she deleted");
  ok(await link.tasks({ action: "delete", taskId: deleted.id }));
  ok(await link.tasks({ action: "comment", taskId: kept.id, body: "Checked on real AWS.", requestId: "comment-1" }));
  ok(await link.tasks({ action: "subscribe", taskId: kept.id, on: true, member: { conversationId: CHAT_A, participantId: taylor.id } }));
  const board = ok<TaskBoard>(await link.tasks({ action: "board", project: PROJECT }));
  ok(await link.tasks({ action: "board-update", requestId: "types", project: PROJECT, baseVersion: board.version, types: [...board.types, { name: "Promotion" }] }));
  // The first server reads her bot.
  await until(async () => world.polls["hub-a"]?.length ?? 0, (count) => count > 0);

  // She sets up another server: the link's last read takes what changed.
  await linkTo(1);
  assert.deepEqual(await listed(), ["Heap from the server's memory", "Twilio reaches the server"]);
  const moved = ok<TaskRecord>(await link.tasks({ action: "read", taskId: kept.id }));
  assert.equal(moved.title, kept.title);
  assert.equal(moved.createdAt, kept.createdAt);
  assert.deepEqual(moved.comments?.map((comment) => comment.body), ["Checked on real AWS."]);
  assert.deepEqual(moved.subscribers?.map((subscriber) => subscriber.participantId), [taylor.id]);
  assert.ok(ok<TaskBoard>(await link.tasks({ action: "board", project: PROJECT })).types.some((type) => type.name === "Promotion"));
  // Moved tasks wake nobody there (no column change to tell of).
  const seqs = await servers[1].storage.sqlExecutor().queryJson<{ seq: number }>("select column_seq as seq from hub_tasks;");
  assert.deepEqual(seqs.map((row) => row.seq), [0, 0]);
  // The bot comes connected to her chat, the phone too; the wait chosen there stays.
  const there = await alertSettings();
  assert.equal(there.telegram?.connected, true);
  assert.equal(there.telegram?.chatName, "Svetlana");
  assert.deepEqual(there.phone && { from: there.phone.from, to: there.phone.to }, { from: "+14155550134", to: "+35799000222" });
  assert.equal(there.waitMinutes, 3);
  assert.equal(ok<SemanticSettingsView>(await link.memory({ action: "semantic-settings" })).keySet, true);
  // The new server reads her bot from where the old one stopped; the old one
  // no longer does (two servers would take turns at her updates).
  await until(async () => world.polls["hub-b"] ?? [], (offsets) => offsets.length > 0 && offsets[0] === 31);
  const oldAlerts = (await servers[0].storage.hub().document("urgent-alerts"))?.value as { telegram?: unknown; phone?: unknown };
  assert.equal(oldAlerts.telegram, undefined);
  assert.ok(oldAlerts.phone, "only the bot stops there");
  const oldPolls = world.polls["hub-a"].length;
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.ok(world.polls["hub-a"].length <= oldPolls + 1);
  // The computer's copy holds no key in plain.
  const state = JSON.stringify(await desktopStorage.sqlExecutor().queryJson("select * from hub_client_state;"));
  for (const secret of [BOT, TOKEN, OPENAI_KEY]) assert.ok(!state.includes(secret));
  assert.equal(await tasks.size(), 2);

  // Linking to it again moves nothing a second time: a task deleted there stays deleted.
  ok(await link.tasks({ action: "delete", taskId: kept.id }));
  await linkTo(1);
  assert.deepEqual(await listed(), ["Heap from the server's memory"]);

  // Back to the first: the board as she left it on the second (made, changed
  // and deleted there), and the bot comes back.
  await create("Made on the second");
  const heap = ok<TaskListValue>(await link.tasks({ action: "list", project: PROJECT })).tasks.find((task) => task.title.startsWith("Heap"))!;
  ok(await link.tasks({ action: "update", requestId: "rename", taskId: heap.id, baseVersion: heap.version, title: "Heap sized from memory" }));
  await linkTo(0);
  assert.deepEqual(await listed(), ["Heap sized from memory", "Made on the second"]);
  assert.equal((await alertSettings()).telegram?.connected, true);
  await until(async () => world.polls["hub-a"].length, (count) => count > oldPolls + 1);
});

test("a server that does not answer when the computer leaves it stops reading her bot once it answers again", async (t) => {
  const { link, linkTo, servers, settings } = await twoServers(t);
  await linkTo(0);
  servers[0].down();
  await linkTo(1);
  assert.ok(((await servers[0].storage.hub().document("urgent-alerts"))?.value as { telegram?: unknown }).telegram, "it could not be told yet");
  await servers[0].up();
  // The next read of the new server (about every minute) tries again.
  const private_ = link as unknown as { client: unknown; copyLink(client: unknown): CopyLink };
  assert.equal(await settings.sync(private_.copyLink(private_.client), "hub-b"), "ok");
  await until(async () => ((await servers[0].storage.hub().document("urgent-alerts"))?.value as { telegram?: unknown }).telegram, (telegram) => telegram === undefined);
  assert.equal(((await link.alerts({ action: "settings" })) as { value?: UrgentAlertSettingsView }).value?.telegram?.connected, true);
});
