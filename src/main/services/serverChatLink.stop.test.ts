import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { ChatService } from "./chat";
import { DeviceIdentityService } from "./deviceIdentity";
import { ServerChatLink } from "./serverChatLink";
import { StorageService } from "./storage";

/** A port nobody answers on: the server cannot be reached. */
async function deadPort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

test("a stopped link tries no more to move the chats to the server it left, and keeps nothing running", async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "accord-link-stop-"));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const storage = new StorageService({ dbPath: path.join(dir, "desktop.sqlite3") });
  const identities = new DeviceIdentityService(storage);
  const settings = { async getPublicSettings() { return { chatRoleConfigs: [], chatParticipantConfigs: [], providers: [] }; }, async listMachines() { return []; } };
  const cliRunner = { async detectAgents() { return []; }, async contextUsageForSession() { return undefined; }, async closeConversationSessions() { return undefined; } };
  const chat = new ChatService(storage as never, settings as never, cliRunner as never, { async write() { return undefined; } } as never);
  const failures: number[] = [];
  const port = await deadPort();
  const link = new ServerChatLink({
    storage, chat,
    identity: () => identities.getOrCreateDeviceIdentity(),
    hubConfig: async () => ({ url: `http://127.0.0.1:${port}` }),
    machineNames: async () => [],
    movesChats: true,
    log: (event, payload) => { if (event === "chat.server.move-failed") failures.push(Number(payload.attempt)); }
  });
  await link.start();
  const deadline = Date.now() + 10_000;
  while (!failures.length && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 50));
  assert.deepEqual(failures, [1], "the first move failed: the server cannot be reached");

  await link.stop();
  // The next try would come 4 s after the first (2 s doubling).
  await new Promise((resolve) => setTimeout(resolve, 4_500));
  assert.deepEqual(failures, [1], "stopped: no second try");
  // Nothing of the link keeps the process alive (the test ends by itself:
  // a retry left waiting kept test:native-execution from ever finishing).
  const timers = process.getActiveResourcesInfo().filter((kind) => kind === "Timeout");
  assert.ok(timers.length <= 1, `timers left: ${timers.length}`);
});
