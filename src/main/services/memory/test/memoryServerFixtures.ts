import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, request as httpRequest, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import type test from "node:test";
import { defaultChatAgentPermissions, normalizeChatAgentPermissions } from "../../../../shared/agentPermissions";
import type { HubChatPage } from "../../../../shared/hubOps";
import type { MemoryNoteSummary, MemoryResult, MemorySearchValue } from "../../../../shared/memory";
import type { ChatParticipant, Conversation } from "../../../../shared/types";
import { HubMemory } from "../../../../hub/hubMemory";
import { HubOps } from "../../../../hub/hubOps";
import { HubServer } from "../../../../hub/hubServer";
import { APP_MEMORY_SEARCH_TOOL } from "../../appMcp";
import { ChatService } from "../../chat";
import { chatParts } from "../../chat/test/chatParts";
import { ChatSearchService } from "../../chatSearch";
import { DeviceIdentityService } from "../../deviceIdentity";
import { signHubRequest } from "../../hubAuth";
import { callMemoryTool } from "../../memoryTools";
import { ServerChatLink } from "../../serverChatLink";
import { StorageService } from "../../storage";

/**
 * What the tests of members' memory on the User's server share: a real
 * server, the computer and a cloud machine each with its own database and
 * its own link to the server. Members' tool calls go through the same
 * function the App MCP tools use.
 */

export const permissions = normalizeChatAgentPermissions(defaultChatAgentPermissions());
export const taylor: ChatParticipant = { id: "11111111-1111-4111-8111-111111111111", handle: "taylor", roleConfigId: "software-engineer", kind: "claude-code", permissions };
export const drew: ChatParticipant = { id: "22222222-2222-4222-8222-222222222222", handle: "drew", roleConfigId: "software-engineer", kind: "codex-cli", homeMachineId: "box", permissions };
export const sam: ChatParticipant = { id: "33333333-3333-4333-8333-333333333333", handle: "sam", roleConfigId: "reviewer", kind: "claude-code", permissions };

export const CHAT_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
export const CHAT_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
export const CHAT_C = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
export const CHAT_D = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";

export function trace(device: string, event: string, payload: Record<string, unknown>): void {
  if (process.env.ACCORD_TEST_TRACE) process.stderr.write(`${device} ${event} ${JSON.stringify(payload).slice(0, 300)}\n`);
}

export function chatService(storage: StorageService, device: string): ChatService {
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

export function chat(id: string, repoPath: string | undefined, participants: ChatParticipant[], title: string): Conversation {
  const at = "2026-11-04T08:00:00.000Z";
  return {
    id, title, kind: "chat", createdAt: at, updatedAt: at, findings: [], ...(repoPath ? { repoPath } : {}),
    messages: [{ id: `${id}-start`, role: "system", content: "Chat started.", createdAt: at, status: "done" }],
    metadata: { participants, participantSessions: [], running: false, warnings: [] }
  } as Conversation;
}

export const save = (service: ChatService, conversation: Conversation) => (chatParts(service).store as unknown as { saveConversation(c: Conversation): Promise<void> }).saveConversation(conversation);

export async function until<T>(read: () => Promise<T>, done: (value: T) => boolean, ms = 15_000): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await read();
    if (done(value)) return value;
    if (Date.now() > deadline) throw new Error(`Timed out; last: ${String(JSON.stringify(value)).slice(0, 3_000)}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

export function ok<T>(result: unknown): T {
  const answer = result as MemoryResult<T>;
  assert.ok(answer.ok, `expected success: ${JSON.stringify(answer)}`);
  return answer.value;
}

export function refused(result: unknown, code: string): { message: string; current?: MemoryNoteSummary } {
  const answer = result as MemoryResult<unknown>;
  assert.equal(answer.ok, false, `expected refusal ${code}: ${JSON.stringify(answer)}`);
  assert.equal((answer as { error: { code: string } }).error.code, code, JSON.stringify(answer));
  return (answer as { error: { message: string; current?: MemoryNoteSummary } }).error;
}

/**
 * Search by meaning as HubMemory uses it, with closeness set by hand for each
 * note title (a print stands for the text asked): what is ranked, not OpenAI.
 */
export class SemanticStub {
  readonly closeness = new Map<string, number>();
  private readonly titles = new Map<string, string>();
  setNoteSource(): void {}
  enabled(): boolean { return true; }
  ready(): boolean { return true; }
  async printQuery(): Promise<number[]> { return [1]; }
  async inEnglish(): Promise<undefined> { return undefined; }
  noteChanged(note: { id: string; title: string }): void { this.titles.set(note.id, note.title); }
  noteRemoved(id: string): void { this.titles.delete(id); }
  noteCloseness(_print: number[], ids: Iterable<string>): Map<string, { score: number; part: number }> {
    const scores = new Map<string, { score: number; part: number }>();
    for (const id of ids) {
      const score = this.closeness.get(this.titles.get(id) ?? "");
      if (score !== undefined) scores.set(id, { score, part: 0 });
    }
    return scores;
  }
}

/** Plays a server not updated yet while `old` is set: no memory route (404). */
export async function proxy(target: () => number) {
  const state = { old: true };
  const server = createServer((incoming: IncomingMessage, response: ServerResponse) => {
    const parts: Buffer[] = [];
    incoming.on("data", (part: Buffer) => parts.push(part));
    incoming.on("end", () => {
      const body = Buffer.concat(parts);
      const send = (status: number, text: string) => { response.writeHead(status, { "content-type": "application/json" }); response.end(text); };
      if (state.old && (incoming.url ?? "").split("?")[0] === "/v3/memory") return send(404, JSON.stringify({ ok: false, error: "Not found." }));
      const outgoing = httpRequest({ host: "127.0.0.1", port: target(), path: incoming.url, method: incoming.method,
        headers: { ...incoming.headers, "content-length": String(body.length) } }, (reply) => {
        const chunks: Buffer[] = [];
        reply.on("data", (part: Buffer) => chunks.push(part));
        reply.on("end", () => send(reply.statusCode ?? 502, Buffer.concat(chunks).toString("utf8")));
      });
      outgoing.on("error", () => send(502, JSON.stringify({ ok: false, error: "unreachable" })));
      outgoing.end(body);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  return { state, port: (server.address() as AddressInfo).port, close: () => new Promise<void>((resolve) => server.close(() => resolve())) };
}

export async function setup(t: test.TestContext, options: { oldServer?: boolean; semantic?: SemanticStub; extraChats?: Conversation[] } = {}) {
  const dir = await mkdtemp(path.join(tmpdir(), "accord-memory-"));
  const desktopStorage = new StorageService({ dbPath: path.join(dir, "desktop.sqlite3") });
  const desktopEvents = new DeviceIdentityService(desktopStorage);
  const desktopIdentity = await desktopEvents.getOrCreateDeviceIdentity();
  const machineStorage = new StorageService({ dbPath: path.join(dir, "machine.sqlite3") });
  const machineEvents = new DeviceIdentityService(machineStorage);
  const machineIdentity = await machineEvents.getOrCreateDeviceIdentity();
  const hubStorage = new StorageService({ dbPath: path.join(dir, "hub.sqlite3") });
  await hubStorage.init();
  await hubStorage.hub().setOwner({ deviceId: desktopIdentity.originId, publicKeyDerBase64: desktopIdentity.publicKeyDerBase64, name: "Desktop", addedAt: new Date().toISOString() });
  await hubStorage.hub().replaceRoster([{ deviceId: machineIdentity.originId, publicKeyDerBase64: machineIdentity.publicKeyDerBase64, role: "machine", name: "Box",
    machineId: "box", addedAt: "" }], new Date().toISOString());
  const clock = { now: new Date("2026-11-04T09:00:00.000Z") };
  const ops = new HubOps(hubStorage, (event, payload) => trace("hub", event, payload));
  const search = new ChatSearchService(hubStorage);
  const memory = new HubMemory(hubStorage, (event, payload) => trace("hub", event, payload), () => clock.now,
    { chatSearch: search, ...(options.semantic ? { semantic: options.semantic as never } : {}) });
  const server = new HubServer({ hubId: "hub-test", version: "test", storage: hubStorage, search, vapidPublicKey: "BPUB", ops, memory });
  const http = await server.listenHttp(0, "127.0.0.1");
  const hubPort = (http.address() as AddressInfo).port;
  const between = options.oldServer ? await proxy(() => hubPort) : undefined;
  const hubUrl = `http://127.0.0.1:${between ? between.port : hubPort}`;

  const desktopChat = chatService(desktopStorage, "desktop");
  const machineChat = chatService(machineStorage, "machine");
  machineChat.setHostMachineId("box");
  for (const conversation of [
    chat(CHAT_A, "/work/accord", [taylor, drew, sam], "Plans"),
    chat(CHAT_B, "/work/accord", [taylor], "Other chat, same project"),
    chat(CHAT_C, "/work/other", [taylor], "Another project"),
    chat(CHAT_D, undefined, [taylor], "No project"),
    ...(options.extraChats ?? [])
  ]) await save(desktopChat, conversation);

  const desktopLink = new ServerChatLink({
    storage: desktopStorage, chat: desktopChat, identity: () => desktopEvents.getOrCreateDeviceIdentity(),
    hubConfig: async () => ({ url: hubUrl }), machineNames: async () => [{ id: "box", name: "Box" }],
    movesChats: true, log: (event, payload) => trace("desktop", event, payload)
  });
  const machineLink = new ServerChatLink({
    storage: machineStorage, chat: machineChat, identity: () => machineEvents.getOrCreateDeviceIdentity(),
    hubConfig: async () => ({ url: hubUrl }), machineNames: async () => [],
    movesChats: false, log: (event, payload) => trace("machine", event, payload)
  });
  t.after(async () => {
    await machineLink.stop();
    await desktopLink.stop();
    await between?.close();
    await server.close();
    await Promise.all([desktopChat.settleChatSaves(), machineChat.settleChatSaves()]);
    await new Promise((resolve) => setTimeout(resolve, 200));
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  const page = async (conversationId: string): Promise<HubChatPage> => {
    const pathWithQuery = `/v3/chat?conversationId=${conversationId}`;
    const response = await fetch(`${hubUrl}${pathWithQuery}`, { headers: { authorization: signHubRequest(desktopIdentity, { method: "GET", pathWithQuery, body: "" }) } });
    return await response.json() as HubChatPage;
  };
  await desktopLink.start();
  for (const id of [CHAT_A, CHAT_B, CHAT_C, CHAT_D, ...(options.extraChats ?? []).map((extra) => extra.id)]) {
    await until(() => page(id), (current) => Boolean(current.messages?.length));
  }
  await machineLink.start();
  await until(async () => (await machineLink.status())?.ready, (ready) => ready === true);

  /** One member's tool call, from the device it runs on (or another, to test refusals). */
  const tool = (device: "desktop" | "machine", conversationId: string, member: ChatParticipant, name: string, args: Record<string, unknown> = {}) =>
    callMemoryTool(device === "desktop" ? desktopLink : machineLink, { conversationId, participantId: member.id }, name, args);
  const titles = async (device: "desktop" | "machine", conversationId: string, member: ChatParticipant, args: Record<string, unknown> = {}) =>
    ok<MemorySearchValue>(await tool(device, conversationId, member, APP_MEMORY_SEARCH_TOOL, args)).notes.map((note) => note.title).sort();
  return { clock, memory, desktopLink, machineLink, between, tool, titles };
}
