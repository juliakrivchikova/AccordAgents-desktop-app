// What the tests of documents on the server set up.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, request as httpRequest, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { artifactMembersForConversation } from "../../../../shared/artifacts";
import { defaultChatAgentPermissions, normalizeChatAgentPermissions } from "../../../../shared/agentPermissions";
import type { HubChatPage } from "../../../../shared/hubOps";
import type { ArtifactReadResult, ArtifactResult, ChatParticipant, Conversation, PublishedArtifactReadResult } from "../../../../shared/types";
import { HubOps } from "../../../../hub/hubOps";
import { HubServer } from "../../../../hub/hubServer";
import { createArtifactToolDispatcher } from "../../../appToolWiring";
import { ArtifactClient } from "../../artifactClient";
import { ArtifactService } from "../../artifacts";
import { ArtifactStore } from "../../artifactStore";
import type { AgreedTextFile } from "../../lockedTextGuard";
import { ChatService } from "../../chat";
import { chatParts } from "./chatParts";
import { DeviceIdentityService } from "../../deviceIdentity";
import { ChatSearchService } from "../../chatSearch";
import { type HubSigningIdentity, signHubRequest } from "../../hubAuth";
import { ServerChatLink } from "../../serverChatLink";
import { StorageService } from "../../storage";

/**
 * Documents on the User's server (agreement Д9): a real server, the computer
 * and a cloud machine each with its own database, its own copy of the
 * documents and its own link to the server, and no other way between them.
 * Members' tool calls go through the same dispatcher the App MCP tools use.
 */

export const desk: ChatParticipant = {
  id: "11111111-1111-4111-8111-111111111111", handle: "taylor", roleConfigId: "software-engineer", kind: "claude-code",
  permissions: normalizeChatAgentPermissions(defaultChatAgentPermissions())
};
export const remote: ChatParticipant = {
  id: "22222222-2222-4222-8222-222222222222", handle: "drew", roleConfigId: "software-engineer", kind: "codex-cli", homeMachineId: "box",
  permissions: normalizeChatAgentPermissions(defaultChatAgentPermissions())
};

function trace(device: string, event: string, payload: Record<string, unknown>): void {
  if (process.env.ACCORD_TEST_TRACE) process.stderr.write(`${device} ${event} ${JSON.stringify(payload).slice(0, 300)}\n`);
}

function chatService(storage: StorageService, device: string): ChatService {
  const settings = {
    async getPublicSettings() {
      return { chatRoleConfigs: [], chatParticipantConfigs: [], providers: [{ kind: "claude-code", enabled: true }, { kind: "codex-cli", enabled: true }] };
    }
  };
  const cliRunner = { async detectAgents() { return []; }, async contextUsageForSession() { return undefined; }, async closeConversationSessions() { return undefined; } };
  const chat = new ChatService(storage as never, settings as never, cliRunner as never, { async write(event: string, payload: Record<string, unknown>) { trace(device, event, payload); } } as never);
  (chatParts(chat).chatHistory as unknown as { ensureHistoryFiles: () => Promise<string> }).ensureHistoryFiles = async () => tmpdir();
  return chat;
}

export function documents(storage: StorageService, dbPath: string, chat: ChatService, device: string, serverWaitMs?: number, agreedText?: AgreedTextFile, phone?: HubSigningIdentity): ArtifactClient {
  return new ArtifactClient({
    store: new ArtifactStore(dbPath),
    getMembers: async (conversationId) => {
      const opened = await storage.openConversation(conversationId, 1);
      return opened?.conversation.kind === "chat" ? artifactMembersForConversation(opened.conversation) : undefined;
    },
    postNote: (conversationId, eventId, content, links) => chat.postArtifactChatNote(conversationId, eventId, content, links),
    hasChat: async (conversationId) => (await storage.openConversation(conversationId, 1))?.conversation.kind === "chat",
    logger: (event, payload) => trace(device, event, payload),
    ...(serverWaitMs !== undefined ? { serverWaitMs } : {}),
    ...(agreedText ? { agreedText } : {}),
    phoneKey: async (deviceId) => (deviceId === phone?.originId ? phone.publicKeyDerBase64 : undefined)
  });
}

export function localChat(id: string): Conversation {
  const at = "2026-10-28T08:00:00.000Z";
  return {
    id, title: "Plans", kind: "chat", createdAt: at, updatedAt: at, findings: [],
    messages: [{ id: `${id}-start`, role: "system", content: "Chat started.", createdAt: at, status: "done" }],
    metadata: { participants: [desk, remote], participantSessions: [], running: false, warnings: [] }
  } as Conversation;
}

export const save = (chat: ChatService, conversation: Conversation) => (chatParts(chat).store as unknown as { saveConversation(c: Conversation): Promise<void> }).saveConversation(conversation);

export async function until<T>(read: () => Promise<T>, done: (value: T) => boolean, ms = 15_000): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await read();
    if (done(value)) return value;
    if (Date.now() > deadline) throw new Error(`Timed out; last: ${String(JSON.stringify(value)).slice(0, 3_000)}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

export function value<T>(result: unknown): T {
  const answer = result as ArtifactResult<T>;
  assert.ok(answer.ok, `expected success: ${JSON.stringify(answer)}`);
  return answer.value;
}

export function published(result: unknown): PublishedArtifactReadResult {
  const read = value<ArtifactReadResult>(result);
  assert.equal(read.lifecycle, "published");
  return read as PublishedArtifactReadResult;
}

/** What happens to the computer's documents before it first links (the
 *  documents it held before the server owned them). */
type BeforeLink = (service: ArtifactService, desktopDb: string) => Promise<void>;

/**
 * Stands between the devices and the server. While `old` is set it plays a
 * server not updated yet: no document routes (404) and document operations
 * refused as unknown; everything else passes through unchanged.
 */
async function proxy(target: () => number) {
  const state = { old: true };
  const forward = (incoming: IncomingMessage, body: Buffer, answer: (status: number, text: string) => void) => {
    const outgoing = httpRequest({ host: "127.0.0.1", port: target(), path: incoming.url, method: incoming.method,
      headers: { ...incoming.headers, "content-length": String(body.length) } }, (reply) => {
      const parts: Buffer[] = [];
      reply.on("data", (part: Buffer) => parts.push(part));
      reply.on("end", () => answer(reply.statusCode ?? 502, Buffer.concat(parts).toString("utf8")));
    });
    outgoing.on("error", () => answer(502, JSON.stringify({ ok: false, error: "unreachable" })));
    outgoing.end(body);
  };
  const server = createServer((incoming: IncomingMessage, response: ServerResponse) => {
    const parts: Buffer[] = [];
    incoming.on("data", (part: Buffer) => parts.push(part));
    incoming.on("end", () => {
      const body = Buffer.concat(parts);
      const send = (status: number, text: string) => { response.writeHead(status, { "content-type": "application/json" }); response.end(text); };
      const pathname = (incoming.url ?? "").split("?")[0];
      if (state.old && (pathname === "/v3/artifacts" || pathname === "/v3/artifact")) return send(404, JSON.stringify({ ok: false, error: "Not found." }));
      if (state.old && pathname === "/v3/ops" && body.includes('"kind":"artifact.')) {
        const ops = (JSON.parse(body.toString("utf8")) as { ops: Array<{ opId: string; kind: string }> }).ops;
        if (ops.every((op) => op.kind.startsWith("artifact."))) {
          return send(200, JSON.stringify({ results: ops.map((op) => ({ opId: op.opId, status: "rejected", reason: "Unknown operation kind." })), head: 0 }));
        }
      }
      forward(incoming, body, send);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  return { state, port: (server.address() as AddressInfo).port, close: () => new Promise<void>((resolve) => server.close(() => resolve())) };
}

export async function setup(t: test.TestContext, conversation: Conversation, options: { beforeLink?: BeforeLink; desktopWaitMs?: number; oldServer?: boolean; agreedText?: AgreedTextFile; phone?: HubSigningIdentity } = {}) {
  const dir = await mkdtemp(path.join(tmpdir(), "accord-server-artifacts-"));
  const desktopDb = path.join(dir, "desktop.sqlite3");
  const machineDb = path.join(dir, "machine.sqlite3");
  const desktopStorage = new StorageService({ dbPath: desktopDb });
  const desktopEvents = new DeviceIdentityService(desktopStorage);
  const desktopIdentity = await desktopEvents.getOrCreateDeviceIdentity();
  const machineStorage = new StorageService({ dbPath: machineDb });
  const machineEvents = new DeviceIdentityService(machineStorage);
  const machineIdentity = await machineEvents.getOrCreateDeviceIdentity();
  const hubStorage = new StorageService({ dbPath: path.join(dir, "hub.sqlite3") });
  await hubStorage.init();
  await hubStorage.hub().setOwner({ deviceId: desktopIdentity.originId, publicKeyDerBase64: desktopIdentity.publicKeyDerBase64, name: "Desktop", addedAt: new Date().toISOString() });
  const { phone } = options;
  await hubStorage.hub().replaceRoster([
    { deviceId: machineIdentity.originId, publicKeyDerBase64: machineIdentity.publicKeyDerBase64, role: "machine", name: "Box", machineId: "box", addedAt: "" },
    ...(phone ? [{ deviceId: phone.originId, publicKeyDerBase64: phone.publicKeyDerBase64, role: "phone" as const, name: "Phone", scope: { scope: "device" as const }, addedAt: "" }] : [])
  ], new Date().toISOString());
  const ops = new HubOps(hubStorage, (event, payload) => trace("hub", event, payload));
  const serve = async (port = 0) => {
    const server = new HubServer({ hubId: "hub-test", version: "test", storage: hubStorage, search: new ChatSearchService(hubStorage), vapidPublicKey: "BPUB", ops });
    const http = await server.listenHttp(port, "127.0.0.1");
    return { server, port: (http.address() as AddressInfo).port };
  };
  let hub = await serve();
  const between = options.oldServer ? await proxy(() => hub.port) : undefined;
  const hubUrl = `http://127.0.0.1:${between ? between.port : hub.port}`;

  const desktopChat = chatService(desktopStorage, "desktop");
  const machineChat = chatService(machineStorage, "machine");
  machineChat.setHostMachineId("box");
  await save(desktopChat, conversation);
  if (options.beforeLink) {
    await options.beforeLink(new ArtifactService({
      store: new ArtifactStore(desktopDb),
      getMembers: async () => artifactMembersForConversation(conversation)
    }), desktopDb);
  }
  const desktopArtifacts = documents(desktopStorage, desktopDb, desktopChat, "desktop", options.desktopWaitMs, options.agreedText, phone);
  const machineArtifacts = documents(machineStorage, machineDb, machineChat, "machine");
  desktopChat.setArtifactCleanup((conversationId) => desktopArtifacts.deleteConversationArtifacts(conversationId));
  machineChat.setArtifactCleanup((conversationId) => machineArtifacts.deleteConversationArtifacts(conversationId));

  const desktopLink = new ServerChatLink({
    storage: desktopStorage, chat: desktopChat, identity: () => desktopEvents.getOrCreateDeviceIdentity(),
    hubConfig: async () => ({ url: hubUrl }), machineNames: async () => [{ id: "box", name: "Box" }],
    movesChats: true, artifacts: desktopArtifacts, log: (event, payload) => trace("desktop", event, payload)
  });
  const machineLink = new ServerChatLink({
    storage: machineStorage, chat: machineChat, identity: () => machineEvents.getOrCreateDeviceIdentity(),
    hubConfig: async () => ({ url: hubUrl }), machineNames: async () => [],
    movesChats: false, artifacts: machineArtifacts, log: (event, payload) => trace("machine", event, payload)
  });

  t.after(async () => {
    await machineLink.stop();
    await desktopLink.stop();
    await between?.close();
    await hub.server.close();
    await Promise.all([desktopChat.settleChatSaves(), machineChat.settleChatSaves()]);
    await new Promise((resolve) => setTimeout(resolve, 200));
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  const page = async (conversationId: string): Promise<HubChatPage> => {
    const pathWithQuery = `/v3/chat?conversationId=${conversationId}`;
    const response = await fetch(`${hubUrl}${pathWithQuery}`, { headers: { authorization: signHubRequest(desktopIdentity, { method: "GET", pathWithQuery, body: "" }) } });
    return await response.json() as HubChatPage;
  };
  const desktopTool = createArtifactToolDispatcher(desktopArtifacts);
  const machineTool = createArtifactToolDispatcher(machineArtifacts);

  await desktopLink.start();
  // Linked once the chat (and its documents) are on the server.
  await until(() => page(conversation.id), (current) => Boolean(current.messages?.length));
  await until(async () => (await desktopLink.status())?.ready, (ready) => ready === true);
  await machineLink.start();
  await until(() => machineStorage.getConversation(conversation.id), (chat) => Boolean(chat));
  await until(async () => (await machineLink.status())?.ready, (ready) => ready === true);

  return {
    dir, hubUrl, desktopDb, hubDb: path.join(dir, "hub.sqlite3"), hubStorage, ops, desktopStorage, machineStorage, desktopChat, machineChat, desktopArtifacts, machineArtifacts,
    desktopLink, machineLink, desktopIdentity, machineIdentity, page, desktopTool, machineTool, between,
    stopHub: async () => { await hub.server.close(); },
    startHub: async () => { hub = await serve(hub.port); }
  };
}
