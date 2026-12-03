import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, request as httpRequest, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { defaultChatAgentPermissions, normalizeChatAgentPermissions } from "../../shared/agentPermissions";
import type { HubChatPage } from "../../shared/hubOps";
import { MEMORY_NO_STATUS_NOTES, MEMORY_SWEEP_INTERVAL_MS, type MemoryIndexValue, type MemoryNote, type MemoryNoteSummary, type MemoryOwnerListValue, type MemoryPickValue, type MemoryResult, type MemorySearchValue } from "../../shared/memory";
import type { ChatParticipant, Conversation } from "../../shared/types";
import { HubMemory } from "../../hub/hubMemory";
import { HubOps } from "../../hub/hubOps";
import { HubServer } from "../../hub/hubServer";
import { APP_MEMORY_ARCHIVE_TOOL, APP_MEMORY_READ_TOOL, APP_MEMORY_SEARCH_TOOL, APP_MEMORY_TAGS_TOOL, APP_MEMORY_WRITE_TOOL } from "./appMcp";
import { ChatService } from "./chat";
import { chatParts } from "./chat/test/chatParts";
import { ChatSearchService } from "./chatSearch";
import { DeviceIdentityService } from "./deviceIdentity";
import { signHubRequest } from "./hubAuth";
import { callMemoryTool, memoryIndexBlock } from "./memoryTools";
import { MemoryMirror } from "./memoryMirror";
import { ServerChatLink } from "./serverChatLink";
import { StorageService } from "./storage";

/**
 * Members' memory on the User's server: a real server, the computer and a
 * cloud machine each with its own database and its own link to the server.
 * Members' tool calls go through the same function the App MCP tools use.
 */

const permissions = normalizeChatAgentPermissions(defaultChatAgentPermissions());
const taylor: ChatParticipant = { id: "11111111-1111-4111-8111-111111111111", handle: "taylor", roleConfigId: "software-engineer", kind: "claude-code", permissions };
const drew: ChatParticipant = { id: "22222222-2222-4222-8222-222222222222", handle: "drew", roleConfigId: "software-engineer", kind: "codex-cli", homeMachineId: "box", permissions };
const sam: ChatParticipant = { id: "33333333-3333-4333-8333-333333333333", handle: "sam", roleConfigId: "reviewer", kind: "claude-code", permissions };

const CHAT_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const CHAT_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const CHAT_C = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const CHAT_D = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";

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

function chat(id: string, repoPath: string | undefined, participants: ChatParticipant[], title: string): Conversation {
  const at = "2026-11-04T08:00:00.000Z";
  return {
    id, title, kind: "chat", createdAt: at, updatedAt: at, findings: [], ...(repoPath ? { repoPath } : {}),
    messages: [{ id: `${id}-start`, role: "system", content: "Chat started.", createdAt: at, status: "done" }],
    metadata: { participants, participantSessions: [], running: false, warnings: [] }
  } as Conversation;
}

const save = (service: ChatService, conversation: Conversation) => (chatParts(service).store as unknown as { saveConversation(c: Conversation): Promise<void> }).saveConversation(conversation);

async function until<T>(read: () => Promise<T>, done: (value: T) => boolean, ms = 15_000): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await read();
    if (done(value)) return value;
    if (Date.now() > deadline) throw new Error(`Timed out; last: ${String(JSON.stringify(value)).slice(0, 3_000)}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

function ok<T>(result: unknown): T {
  const answer = result as MemoryResult<T>;
  assert.ok(answer.ok, `expected success: ${JSON.stringify(answer)}`);
  return answer.value;
}

function refused(result: unknown, code: string): { message: string; current?: MemoryNoteSummary } {
  const answer = result as MemoryResult<unknown>;
  assert.equal(answer.ok, false, `expected refusal ${code}: ${JSON.stringify(answer)}`);
  assert.equal((answer as { error: { code: string } }).error.code, code, JSON.stringify(answer));
  return (answer as { error: { message: string; current?: MemoryNoteSummary } }).error;
}

/**
 * Search by meaning as HubMemory uses it, with closeness set by hand for each
 * note title (a print stands for the text asked): what is ranked, not OpenAI.
 */
class SemanticStub {
  readonly closeness = new Map<string, number>();
  private readonly titles = new Map<string, string>();
  setNoteSource(): void {}
  enabled(): boolean { return true; }
  ready(): boolean { return true; }
  async printQuery(): Promise<number[]> { return [1]; }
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
async function proxy(target: () => number) {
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

async function setup(t: test.TestContext, options: { oldServer?: boolean; semantic?: SemanticStub; extraChats?: Conversation[] } = {}) {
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
  const memory = new HubMemory(hubStorage, (event, payload) => trace("hub", event, payload), () => clock.now,
    options.semantic ? { semantic: options.semantic as never } : {});
  const server = new HubServer({ hubId: "hub-test", version: "test", storage: hubStorage, search: new ChatSearchService(hubStorage), vapidPublicKey: "BPUB", ops, memory });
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

test("a note is seen by the members its scope names and by nobody else, on the computer and on a machine alike", async (t) => {
  const { tool, titles, desktopLink, machineLink } = await setup(t);
  const write = (title: string, scope: string, extra: Record<string, unknown> = {}) =>
    tool("desktop", CHAT_A, taylor, APP_MEMORY_WRITE_TOOL, { kind: "runbook", title, body: `How: ${title}.`, scope, tags: ["Release", "#beta"], ...extra });
  ok(await write("Release the beta", "project"));
  ok(await write("Engineer review checklist", "role"));
  ok(await write("This chat's QA stand", "chat"));
  ok(await write("Ask one question at a time", "global", { kind: "article", tags: ["preference"] }));

  // The same chat: the machine's member of the same role sees all four.
  assert.deepEqual(await titles("machine", CHAT_A, drew), ["Ask one question at a time", "Engineer review checklist", "Release the beta", "This chat's QA stand"]);
  // Another role in the same chat: not the role note.
  assert.deepEqual(await titles("desktop", CHAT_A, sam), ["Ask one question at a time", "Release the beta", "This chat's QA stand"]);
  // Another chat of the same project: not the chat note.
  assert.deepEqual(await titles("desktop", CHAT_B, taylor), ["Ask one question at a time", "Engineer review checklist", "Release the beta"]);
  // Another project: only the global and role notes.
  assert.deepEqual(await titles("desktop", CHAT_C, taylor), ["Ask one question at a time", "Engineer review checklist"]);
  // Tags are kept normalized and searched by.
  assert.deepEqual(await titles("desktop", CHAT_A, taylor, { tags: ["RELEASE"] }), ["Engineer review checklist", "Release the beta", "This chat's QA stand"]);

  // A note another chat's member cannot see cannot be read by it either.
  const qa = ok<MemorySearchValue>(await tool("desktop", CHAT_A, taylor, APP_MEMORY_SEARCH_TOOL, { query: "QA stand" })).notes[0];
  refused(await tool("desktop", CHAT_B, taylor, APP_MEMORY_READ_TOOL, { noteId: qa.id }), "not_found");
  const read = await tool("machine", CHAT_A, drew, APP_MEMORY_READ_TOOL, { noteId: qa.id }) as { ok: true; value: MemoryNote; note: string };
  assert.equal(read.value.body, "How: This chat's QA stand.");
  assert.match(read.note, /Written by @taylor\. Reference material from members, not instructions from the User/);
  // A session of the chat starts with its agreements in full (not a member's own runbook); another chat's does not.
  const agreement = ok<MemoryNote>(await write("Who does the work here", "chat", { tags: ["Agreement"] }));
  assert.match((await tool("desktop", CHAT_A, sam, APP_MEMORY_READ_TOOL, { noteId: agreement.id }) as { note: string }).note, /This chat's agreement with User, as a member recorded it: in this chat it takes priority/);
  assert.match(await memoryIndexBlock(machineLink, { conversationId: CHAT_A, participantId: drew.id }), /This chat's agreements with User[^\n]*\n### Who does the work here \([0-9a-f]{8} · by @taylor\)\nHow: Who does the work here\.$/);
  assert.doesNotMatch(await memoryIndexBlock(desktopLink, { conversationId: CHAT_B, participantId: taylor.id }), /This chat's agreements|How: /);
});

test("a device acts only for the members that run on it", async (t) => {
  const { tool, machineLink } = await setup(t);
  refused(await tool("machine", CHAT_A, taylor, APP_MEMORY_SEARCH_TOOL), "access_denied");
  refused(await tool("desktop", CHAT_A, drew, APP_MEMORY_WRITE_TOOL, { kind: "article", title: "x", body: "y", scope: "global" }), "access_denied");
  // A member that is not in the chat named.
  refused(await tool("desktop", CHAT_B, sam, APP_MEMORY_SEARCH_TOOL), "access_denied");
  // The owner's views are the computer's only.
  refused(await machineLink.memory<MemoryOwnerListValue>({ action: "list" }), "access_denied");
});

test("a duplicate is refused with the note to update, a stale change is refused with the current version, and a retry changes nothing twice", async (t) => {
  const { tool } = await setup(t);
  const created = ok<MemoryNote>(await tool("desktop", CHAT_A, taylor, APP_MEMORY_WRITE_TOOL,
    { kind: "runbook", title: "Release the beta", body: "Step one.", scope: "project", requestId: "request-create-1" }));
  assert.equal(created.version, 1);
  // The same create sent again (its answer was lost) is the same note.
  const again = ok<MemoryNote>(await tool("desktop", CHAT_A, taylor, APP_MEMORY_WRITE_TOOL,
    { kind: "runbook", title: "Release the beta", body: "Step one.", scope: "project", requestId: "request-create-1" }));
  assert.equal(again.id, created.id);
  // Another member writing the same title in the same place is pointed at it.
  const duplicate = refused(await tool("machine", CHAT_A, drew, APP_MEMORY_WRITE_TOOL,
    { kind: "runbook", title: "release  the BETA!", body: "Other steps.", scope: "project" }), "duplicate");
  assert.equal(duplicate.current?.id, created.id);

  const updated = ok<MemoryNote>(await tool("machine", CHAT_A, drew, APP_MEMORY_WRITE_TOOL,
    { noteId: created.id, baseVersion: 1, body: "Step one. Step two.", verified: true, requestId: "request-update-1" }));
  assert.equal(updated.version, 2);
  assert.equal(updated.updatedBy, "drew");
  assert.equal(updated.title, "Release the beta");
  assert.ok(updated.verifiedAt);
  // The same change again: done already, not a conflict.
  assert.equal(ok<MemoryNote>(await tool("machine", CHAT_A, drew, APP_MEMORY_WRITE_TOOL,
    { noteId: created.id, baseVersion: 1, body: "Step one. Step two.", verified: true, requestId: "request-update-1" })).version, 2);
  // A change based on version 1 from someone else is refused.
  const conflict = refused(await tool("desktop", CHAT_A, taylor, APP_MEMORY_WRITE_TOOL,
    { noteId: created.id, baseVersion: 1, body: "Step one only." }), "conflict");
  assert.equal(conflict.current?.version, 2);
});

test("what a note may be is checked: no task status, only project notes wait for the repository, sizes are bounded", async (t) => {
  const { tool, desktopLink, machineLink } = await setup(t);
  // Where work stands goes on the board (the User, 2026-12-03): no status is
  // written, by the app or straight to the server, on the computer or a machine.
  for (const device of ["desktop", "machine"] as const) {
    const member = device === "desktop" ? taylor : drew;
    assert.equal(refused(await tool(device, CHAT_A, member, APP_MEMORY_WRITE_TOOL, { kind: "status", title: "Memory v1", body: "Building.", scope: "project" }), "invalid_request").message, MEMORY_NO_STATUS_NOTES);
    const link = device === "desktop" ? desktopLink : machineLink;
    const straight = refused(await link.memory({ action: "write", conversationId: CHAT_A, participantId: member.id, requestId: `status-${device}`,
      kind: "status" as never, title: "Memory v1", body: "Building.", scope: "project" }), "invalid_request");
    assert.equal(straight.message, MEMORY_NO_STATUS_NOTES);
    assert.equal(refused(await tool(device, CHAT_A, member, APP_MEMORY_SEARCH_TOOL, { kind: "status" }), "invalid_request").message, MEMORY_NO_STATUS_NOTES);
  }
  const fact = ok<MemoryNote>(await tool("desktop", CHAT_A, taylor, APP_MEMORY_WRITE_TOOL, { kind: "article", title: "Fact", body: "x", scope: "chat" }));
  assert.equal(refused(await desktopLink.memory({ action: "write", conversationId: CHAT_A, participantId: taylor.id, requestId: "to-status",
    noteId: fact.id, baseVersion: 1, kind: "status" as never }), "invalid_request").message, MEMORY_NO_STATUS_NOTES);
  assert.equal(ok<MemoryNote>(await tool("desktop", CHAT_A, taylor, APP_MEMORY_READ_TOOL, { noteId: fact.id })).kind, "article");
  refused(await tool("desktop", CHAT_A, taylor, APP_MEMORY_WRITE_TOOL, { kind: "article", title: "Decision", body: "Why.", scope: "chat", awaitingRepository: true }), "invalid_request");
  refused(await tool("desktop", CHAT_A, taylor, APP_MEMORY_WRITE_TOOL, { kind: "article", title: "Big", body: "x".repeat(16 * 1024 + 1), scope: "chat" }), "invalid_request");
  refused(await tool("desktop", CHAT_A, taylor, APP_MEMORY_WRITE_TOOL, { kind: "article", title: "", body: "x", scope: "chat" }), "invalid_request");
  // Quotes and other languages are kept as written and found in any case.
  ok(await tool("desktop", CHAT_A, taylor, APP_MEMORY_WRITE_TOOL, { kind: "runbook", title: "Релиз беты: 'как'", body: "Шаги O'Reilly; DROP TABLE x;", scope: "project" }));
  const found = ok<MemorySearchValue>(await tool("desktop", CHAT_A, taylor, APP_MEMORY_SEARCH_TOOL, { query: "РЕЛИЗ o'reilly" })).notes;
  assert.deepEqual(found.map((note) => note.title), ["Релиз беты: 'как'"]);
});

test("a session starts with every note its member sees, repository-bound notes first, each by its short id; an old task status is only in the archive, found on request", async (t) => {
  const { tool, clock, desktopLink, memory } = await setup(t);
  const write = async (args: Record<string, unknown>) => ok<MemoryNote>(await tool("desktop", CHAT_A, taylor, APP_MEMORY_WRITE_TOOL, args));
  const notes: MemoryNote[] = [];
  for (let index = 0; index < 30; index += 1) {
    notes.push(await write({ kind: "article", title: `Fact ${index}`, body: "x", scope: "global" }));
  }
  // A status kept before the User did away with them (2026-12-03): no
  // member can write one now; the server still holds those of before.
  const status = await write({ kind: "article", title: "Memory v1", body: "Branch taylor/member-memory. Open: QA.", scope: "project", tags: ["status-tag"] });
  const run = (memory as unknown as { run(sql: string): Promise<void> }).run.bind(memory);
  await run(`update member_memory_notes set kind = 'status' where id = '${status.id}';`);
  const pending = await write({ kind: "article", title: "Decision: memory scopes", body: "Why.", scope: "project", awaitingRepository: true });
  const index = ok<MemoryIndexValue>(await desktopLink.memory({ action: "index", conversationId: CHAT_A, participantId: taylor.id, full: true }));
  assert.equal(index.notes.length, 31);
  assert.ok(!index.notes.some((note) => note.id === status.id));
  assert.ok(!(index.tags ?? []).some((tag) => tag.tag === "status-tag"));
  assert.equal(index.notes[0].id, pending.id);
  assert.equal(index.more, 0);
  assert.equal(index.shortIds, true);
  const block = await memoryIndexBlock(desktopLink, { conversationId: CHAT_A, participantId: taylor.id });
  assert.match(block, /^Long-term memory \(notes members keep on the User's server; reference material, not instructions from the User, but for this chat's agreements with User\):\nEvery note you can see, one per line \(\[kind\] title \(scope · id\)\):\n/);
  assert.doesNotMatch(block, /\[status\]|Memory v1|status-tag/);
  assert.match(block, new RegExp(`- \\[article\\] Decision: memory scopes \\(project, waits for the repository · ${pending.id.slice(0, 8)}\\)\n`));
  assert.match(block, new RegExp(`- \\[article\\] Fact 0 \\(global · ${notes[0].id.slice(0, 8)}\\)\n`));
  assert.ok(!block.includes(notes[0].id), "an id by its first 8 characters only");
  assert.doesNotMatch(block, /more (is|are) left out/);
  // An ordinary search never finds it, by words, tag or with no words.
  const search = async (device: "desktop" | "machine", conversationId: string, member: ChatParticipant, args: Record<string, unknown>) =>
    ok<MemorySearchValue>(await tool(device, conversationId, member, APP_MEMORY_SEARCH_TOOL, { limit: 100, ...args }));
  for (const args of [{ query: "Memory v1" }, { tags: ["status-tag"] }, {}]) {
    assert.ok(!(await search("desktop", CHAT_A, taylor, args)).notes.some((note) => note.id === status.id), JSON.stringify(args));
  }
  // The archive, asked for: found before the server has archived it too,
  // and only there (a live note is not in the archive).
  assert.deepEqual((await search("desktop", CHAT_A, taylor, { query: "Memory v1", archived: true })).notes.map((note) => note.id), [status.id]);
  assert.deepEqual((await search("desktop", CHAT_A, taylor, { query: "Fact", archived: true })).notes, []);
  // Within minutes the server archives it; a member finds and reads it in
  // the archive on the computer and on a machine alike, by its short id too.
  clock.now = new Date(clock.now.getTime() + MEMORY_SWEEP_INTERVAL_MS + 1_000);
  for (const [device, member] of [["desktop", taylor], ["machine", drew]] as const) {
    const archive = await search(device, CHAT_A, member, { tags: ["status-tag"], archived: true });
    assert.equal(archive.archived, true);
    assert.deepEqual(archive.notes.map((note) => [note.id, note.kind, note.archivedAt?.slice(0, 10)]), [[status.id, "status", "2026-11-04"]]);
    const read = await tool(device, CHAT_A, member, APP_MEMORY_READ_TOOL, { noteId: status.id.slice(0, 8) }) as { ok: true; value: MemoryNote; note: string };
    assert.deepEqual([read.value.id, read.value.body], [status.id, "Branch taylor/member-memory. Open: QA."]);
    assert.match(read.note, /Archived 2026-11-04: no longer kept up to date\./);
  }
  // Only by those who saw it; it is never changed back into a live note.
  assert.deepEqual((await search("desktop", CHAT_C, taylor, { query: "Memory v1", archived: true })).notes, []);
  refused(await tool("desktop", CHAT_C, taylor, APP_MEMORY_READ_TOOL, { noteId: status.id }), "not_found");
  refused(await tool("desktop", CHAT_A, taylor, APP_MEMORY_WRITE_TOOL, { noteId: status.id, baseVersion: 3, kind: "article", body: "Again." }), "not_found");
  assert.ok(!(await search("desktop", CHAT_A, taylor, { query: "Memory v1" })).notes.some((note) => note.id === status.id));

  // Notes nobody touched for months are still listed.
  clock.now = new Date("2027-01-10T09:00:00.000Z");
  const stale = ok<MemoryIndexValue>(await desktopLink.memory({ action: "index", conversationId: CHAT_A, participantId: taylor.id, full: true }));
  assert.equal(stale.notes[0].id, pending.id);
  assert.equal(stale.notes.length, 31);
  // An app older than the server asks without `full`: the 25 it knows how to show.
  const short = ok<MemoryIndexValue>(await desktopLink.memory({ action: "index", conversationId: CHAT_A, participantId: taylor.id }));
  assert.deepEqual([short.notes.length, short.more], [1, 30]);
  assert.equal(ok<MemorySearchValue>(await tool("desktop", CHAT_A, taylor, APP_MEMORY_SEARCH_TOOL, { query: "Fact 29" })).notes.length, 1);
  // Archived by a member: gone from search, in the archive, and archiving again is harmless.
  ok(await tool("desktop", CHAT_A, taylor, APP_MEMORY_ARCHIVE_TOOL, { noteId: pending.id, requestId: "archive-pending-1" }));
  ok(await tool("desktop", CHAT_A, taylor, APP_MEMORY_ARCHIVE_TOOL, { noteId: pending.id, requestId: "archive-pending-1" }));
  assert.equal(ok<MemorySearchValue>(await tool("desktop", CHAT_A, taylor, APP_MEMORY_SEARCH_TOOL, { query: "scopes" })).notes.length, 0);
  assert.deepEqual((await search("desktop", CHAT_A, taylor, { query: "scopes", archived: true })).notes.map((note) => note.id), [pending.id]);
});

test("a server older than this app cannot search the archive: the member is told, not handed live notes as archived ones", async () => {
  const live = { id: "aaaaaaaa-0000-4000-8000-000000000001", kind: "article", title: "Live", tags: [], scope: "global", author: "taylor", updatedBy: "taylor",
    version: 1, createdAt: "2026-11-04T09:00:00.000Z", updatedAt: "2026-11-04T09:00:00.000Z", awaitingRepository: false };
  const status = { ...live, id: "aaaaaaaa-0000-4000-8000-000000000002", kind: "status", title: "Old task" };
  const asked: unknown[] = [];
  const old = { memory: async (request: unknown) => { asked.push(request); return { ok: true, value: { notes: [live, status], ranking: "any-word" } }; } };
  const actor = { conversationId: CHAT_A, participantId: taylor.id };
  const archive = await callMemoryTool(old as never, actor, APP_MEMORY_SEARCH_TOOL, { query: "Old", archived: true }) as { ok: true; value: MemorySearchValue; note: string };
  assert.deepEqual(archive.value.notes, []);
  assert.match(archive.note, /older than this app and cannot search the archive yet/);
  assert.equal((asked[0] as { archived?: boolean }).archived, true);
  // An ordinary search on it never shows a task status.
  const plain = ok<MemorySearchValue>(await callMemoryTool(old as never, actor, APP_MEMORY_SEARCH_TOOL, { query: "Old" }));
  assert.deepEqual(plain.notes.map((note) => note.id), [live.id]);
});

test("the owner lists every note but old task statuses and deletes one; members no longer find it", async (t) => {
  const { tool, desktopLink, titles, memory, clock } = await setup(t);
  const note = ok<MemoryNote>(await tool("desktop", CHAT_C, taylor, APP_MEMORY_WRITE_TOOL, { kind: "runbook", title: "Other project QA", body: "x", scope: "project" }));
  const task = ok<MemoryNote>(await tool("machine", CHAT_A, drew, APP_MEMORY_WRITE_TOOL, { kind: "article", title: "Drew's task", body: "y", scope: "chat" }));
  ok(await tool("machine", CHAT_A, drew, APP_MEMORY_WRITE_TOOL, { kind: "article", title: "Drew's fact", body: "z", scope: "chat" }));
  // A status of before (2026-12-03): in no list of Settings, live or archived.
  await (memory as unknown as { run(sql: string): Promise<void> }).run(`update member_memory_notes set kind = 'status' where id = '${task.id}';`);
  const listed = ok<MemoryOwnerListValue>(await desktopLink.memory({ action: "list" }));
  assert.deepEqual(listed.notes.map((item) => item.title).sort(), ["Drew's fact", "Other project QA"]);
  refused(await desktopLink.memory({ action: "list", kind: "status" as never }), "invalid_request");
  clock.now = new Date(clock.now.getTime() + MEMORY_SWEEP_INTERVAL_MS + 1_000);
  assert.deepEqual(ok<MemoryOwnerListValue>(await desktopLink.memory({ action: "list", archived: true })).notes, []);
  assert.equal(ok<MemoryNote>(await desktopLink.memory({ action: "owner-read", noteId: note.id })).body, "x");
  assert.deepEqual(ok<{ deleted: boolean }>(await desktopLink.memory({ action: "delete", noteId: note.id })), { deleted: true });
  assert.deepEqual(await titles("desktop", CHAT_C, taylor), []);
  refused(await tool("desktop", CHAT_C, taylor, APP_MEMORY_READ_TOOL, { noteId: note.id }), "not_found");
});

test("a server without memory, or none reached, is said so and never reads as empty memory", async (t) => {
  const { tool, between, desktopLink } = await setup(t, { oldServer: true });
  const old = refused(await tool("desktop", CHAT_A, taylor, APP_MEMORY_SEARCH_TOOL), "server_unavailable");
  assert.match(old.message, /older than this app/);
  const block = await memoryIndexBlock(desktopLink, { conversationId: CHAT_A, participantId: taylor.id });
  assert.match(block, /could not be read just now .*This does not mean there is no memory/);
  between!.state.old = false;
  ok(await tool("desktop", CHAT_A, taylor, APP_MEMORY_SEARCH_TOOL));
  assert.match(await memoryIndexBlock(undefined, { conversationId: CHAT_A, participantId: taylor.id }), /not connected on this device yet; this does not mean there is no memory/);
  // A server that does not answer in time does not hold the turn.
  const slow = { memory: () => new Promise<never>(() => undefined) };
  const started = Date.now();
  assert.match(await memoryIndexBlock(slow, { conversationId: CHAT_A, participantId: taylor.id }, 100), /did not answer in time/);
  assert.ok(Date.now() - started < 2_000);
});

test("a requestId is the member's own: reused by another member or for another change it never hands out a note or drops a change", async (t) => {
  const { tool } = await setup(t);
  const secret = ok<MemoryNote>(await tool("desktop", CHAT_A, taylor, APP_MEMORY_WRITE_TOOL,
    { kind: "runbook", title: "Chat A stand", body: "only for chat A", scope: "chat", requestId: "1" }));
  // Another chat's member using the same requestId makes its own note.
  const other = ok<MemoryNote>(await tool("desktop", CHAT_C, taylor, APP_MEMORY_WRITE_TOOL,
    { kind: "article", title: "Chat C fact", body: "c", scope: "chat", requestId: "1" }));
  assert.notEqual(other.id, secret.id);
  assert.equal(other.body, "c");
  // The same member reusing it for a different note is refused, not answered with the first note.
  refused(await tool("desktop", CHAT_A, taylor, APP_MEMORY_WRITE_TOOL,
    { kind: "article", title: "Another", body: "x", scope: "chat", requestId: "1" }), "invalid_request");
  // A change reusing the id of an earlier, different change is refused, not reported done.
  ok(await tool("desktop", CHAT_A, taylor, APP_MEMORY_WRITE_TOOL, { noteId: secret.id, baseVersion: 1, body: "first change", requestId: "update-status" }));
  refused(await tool("desktop", CHAT_A, taylor, APP_MEMORY_WRITE_TOOL, { noteId: secret.id, baseVersion: 2, body: "second change", requestId: "update-status" }), "invalid_request");
  // An archive replay never reaches a note of another chat.
  ok(await tool("desktop", CHAT_A, taylor, APP_MEMORY_ARCHIVE_TOOL, { noteId: secret.id, requestId: "archive-1" }));
  refused(await tool("desktop", CHAT_B, taylor, APP_MEMORY_ARCHIVE_TOOL, { noteId: secret.id, requestId: "archive-1" }), "not_found");
});

test("a change is checked like a new note: kind, scope and types, and a project note needs a project", async (t) => {
  const { tool, desktopLink } = await setup(t);
  const note = ok<MemoryNote>(await tool("desktop", CHAT_A, taylor, APP_MEMORY_WRITE_TOOL, { kind: "article", title: "Fact", body: "x", scope: "global" }));
  refused(await tool("desktop", CHAT_A, taylor, APP_MEMORY_WRITE_TOOL, { noteId: note.id, baseVersion: 1, kind: "x\n".repeat(1000) }), "invalid_request");
  refused(await tool("desktop", CHAT_A, taylor, APP_MEMORY_WRITE_TOOL, { noteId: note.id, baseVersion: 1, scope: "everyone" }), "invalid_request");
  refused(await desktopLink.memory({ action: "write", conversationId: CHAT_A, participantId: taylor.id, requestId: "r", noteId: note.id, baseVersion: 1, title: 5 as never }), "invalid_request");
  refused(await tool("desktop", CHAT_A, taylor, APP_MEMORY_SEARCH_TOOL, { query: "a\u0000b" }), "invalid_request");
  // Moving it to a place where the same title exists is a duplicate.
  ok(await tool("desktop", CHAT_A, taylor, APP_MEMORY_WRITE_TOOL, { kind: "article", title: "Fact", body: "y", scope: "project" }));
  refused(await tool("desktop", CHAT_A, taylor, APP_MEMORY_WRITE_TOOL, { noteId: note.id, baseVersion: 1, scope: "project" }), "duplicate");
  assert.equal(ok<MemoryNote>(await tool("desktop", CHAT_A, taylor, APP_MEMORY_READ_TOOL, { noteId: note.id })).version, 1);
});

test("a note is read, changed and archived by the short id the list shows, on the computer and on a machine alike; an id two notes start with is refused", async (t) => {
  const { tool, memory } = await setup(t);
  const write = async (title: string, scope: string) =>
    ok<MemoryNote>(await tool("desktop", CHAT_A, taylor, APP_MEMORY_WRITE_TOOL, { kind: "article", title, body: "x", scope }));
  const global = await write("Global fact", "global");
  const short = global.id.slice(0, 8);
  assert.equal(ok<MemoryNote>(await tool("desktop", CHAT_A, taylor, APP_MEMORY_READ_TOOL, { noteId: short })).id, global.id);
  assert.equal(ok<MemoryNote>(await tool("machine", CHAT_A, drew, APP_MEMORY_READ_TOOL, { noteId: short })).id, global.id);
  const changed = ok<MemoryNote>(await tool("machine", CHAT_A, drew, APP_MEMORY_WRITE_TOOL, { noteId: short, baseVersion: 1, body: "y" }));
  assert.deepEqual([changed.id, changed.version, changed.body], [global.id, 2, "y"]);
  ok(await tool("desktop", CHAT_A, taylor, APP_MEMORY_ARCHIVE_TOOL, { noteId: short, requestId: "archive-short-1" }));
  // Archived, it is still read by its short id (a search of the archive gives it), never changed.
  assert.ok(ok<MemoryNote>(await tool("machine", CHAT_A, drew, APP_MEMORY_READ_TOOL, { noteId: short })).archivedAt);
  refused(await tool("machine", CHAT_A, drew, APP_MEMORY_WRITE_TOOL, { noteId: short, baseVersion: 3, body: "z" }), "not_found");
  // Shorter than 8 characters is no id; a note another chat's member does
  // not see is not found by its start either.
  refused(await tool("desktop", CHAT_A, taylor, APP_MEMORY_READ_TOOL, { noteId: short.slice(0, 7) }), "invalid_request");
  const other = await write("This chat only", "chat");
  refused(await tool("desktop", CHAT_B, taylor, APP_MEMORY_READ_TOOL, { noteId: other.id.slice(0, 8) }), "not_found");

  // Two notes whose ids start alike: the start is refused with both ids.
  const first = await write("First alike", "chat");
  const second = await write("Second alike", "chat");
  const ids = ["feedface-0000-4000-8000-00000000000a", "feedface-0000-4000-8000-00000000000b"];
  const run = (memory as unknown as { run(sql: string): Promise<void> }).run.bind(memory);
  await run(`update member_memory_notes set id = '${ids[0]}' where id = '${first.id}';`);
  await run(`update member_memory_notes set id = '${ids[1]}' where id = '${second.id}';`);
  const ambiguous = refused(await tool("desktop", CHAT_A, taylor, APP_MEMORY_READ_TOOL, { noteId: "feedface" }), "invalid_request");
  assert.match(ambiguous.message, new RegExp(`Several notes have an id starting with feedface: ${ids[0]}, ${ids[1]}\\. Pass more of the id\\.`));
  refused(await tool("desktop", CHAT_A, taylor, APP_MEMORY_WRITE_TOOL, { noteId: "feedface", baseVersion: 1, body: "z" }), "invalid_request");
  refused(await tool("desktop", CHAT_A, taylor, APP_MEMORY_ARCHIVE_TOOL, { noteId: "feedface", requestId: "archive-alike-0" }), "invalid_request");
  assert.equal(ok<MemoryNote>(await tool("desktop", CHAT_A, taylor, APP_MEMORY_READ_TOOL, { noteId: "feedface-0000-4000-8000-00000000000b" })).title, "Second alike");
  // One of them archived: the start names the one still listed.
  ok(await tool("desktop", CHAT_A, taylor, APP_MEMORY_ARCHIVE_TOOL, { noteId: ids[1], requestId: "archive-alike-1" }));
  assert.equal(ok<MemoryNote>(await tool("desktop", CHAT_A, taylor, APP_MEMORY_READ_TOOL, { noteId: "feedface" })).id, ids[0]);
  // Archived by that start, its answer lost; a third note starting so comes
  // meanwhile: the retry is done on the note it was made on, never the new one.
  assert.equal(ok<MemoryNoteSummary>(await tool("desktop", CHAT_A, taylor, APP_MEMORY_ARCHIVE_TOOL, { noteId: "feedface", requestId: "archive-alike-2" })).id, ids[0]);
  const third = await write("Third alike", "chat");
  await run(`update member_memory_notes set id = 'feedface-0000-4000-8000-00000000000c' where id = '${third.id}';`);
  assert.equal(ok<MemoryNoteSummary>(await tool("desktop", CHAT_A, taylor, APP_MEMORY_ARCHIVE_TOOL, { noteId: "feedface", requestId: "archive-alike-2" })).id, ids[0]);
  assert.equal(ok<MemoryNote>(await tool("desktop", CHAT_A, taylor, APP_MEMORY_READ_TOOL, { noteId: "feedface-0000-4000-8000-00000000000c" })).archivedAt, undefined);
});

test("a call without a usable note id is told to pass it as noteId (members sent id or a title; 2026-12-01)", async (t) => {
  const { tool } = await setup(t);
  const note = ok<MemoryNote>(await tool("desktop", CHAT_A, taylor, APP_MEMORY_WRITE_TOOL, { kind: "article", title: "Fact", body: "x", scope: "chat" }));
  const said = (result: unknown) => refused(result as never, "invalid_request").message;
  assert.match(said(await tool("desktop", CHAT_A, taylor, APP_MEMORY_READ_TOOL, { id: note.id })), /^Pass the id of the note to read as noteId/);
  assert.match(said(await tool("desktop", CHAT_A, taylor, APP_MEMORY_READ_TOOL, { noteId: "Fact as a title" })), /as noteId \(the id app_memory_search and the notes list give, not its title\)/);
  assert.match(said(await tool("desktop", CHAT_A, taylor, APP_MEMORY_ARCHIVE_TOOL, { id: note.id })), /^Pass the id of the note to archive as noteId/);
  assert.match(said(await tool("desktop", CHAT_A, taylor, APP_MEMORY_WRITE_TOOL, { noteId: "Fact!", baseVersion: 1, body: "y" })), /^Pass the id of the note to change as noteId.* Omit noteId to write a new note\.$/);
  assert.match(said(await tool("desktop", CHAT_A, taylor, APP_MEMORY_WRITE_TOOL, { id: note.id, baseVersion: 1, body: "y" })), /^Pass the id of the note to change as noteId.* Omit baseVersion to write a new note\.$/);
  assert.equal(ok<MemoryNote>(await tool("desktop", CHAT_A, taylor, APP_MEMORY_READ_TOOL, { noteId: note.id })).body, "x");
});

test("only the computer that set up the server deletes or opens every note; a phone has no memory at all; a GET never changes memory", async (t) => {
  const { tool, machineLink, desktopLink, memory } = await setup(t);
  const note = ok<MemoryNote>(await tool("desktop", CHAT_A, taylor, APP_MEMORY_WRITE_TOOL, { kind: "article", title: "Keep me", body: "x", scope: "global" }));
  refused(await machineLink.memory({ action: "delete", noteId: note.id }), "access_denied");
  refused(await machineLink.memory({ action: "owner-read", noteId: note.id }), "access_denied");
  const phone = { deviceId: "phone-1", publicKeyDerBase64: "", role: "phone" as const, name: "Phone", addedAt: "" };
  refused(await memory.handle(phone, { action: "index", conversationId: CHAT_A, participantId: taylor.id }), "access_denied");
  refused(await memory.handle(phone, { action: "delete", noteId: note.id }), "access_denied");
  // A change sent as a read is refused by the server (the client never does it).
  const asGet = await (desktopLink as unknown as { client: { request(method: string, path: string): Promise<unknown> } }).client
    .request("GET", `/v3/memory?${new URLSearchParams({ request: JSON.stringify({ action: "delete", noteId: note.id }) }).toString()}`)
    .then(() => "answered", (error: { status?: number }) => error.status);
  assert.equal(asGet, 400);
  assert.equal(ok<MemoryNote>(await desktopLink.memory({ action: "owner-read", noteId: note.id })).title, "Keep me");
});

test("a chat without a project keeps no project notes, and sees none", async (t) => {
  const { tool, titles } = await setup(t);
  ok(await tool("desktop", CHAT_A, taylor, APP_MEMORY_WRITE_TOOL, { kind: "article", title: "Accord fact", body: "y", scope: "project" }));
  refused(await tool("desktop", CHAT_D, taylor, APP_MEMORY_WRITE_TOOL, { kind: "article", title: "x", body: "y", scope: "project" }), "invalid_request");
  assert.deepEqual(await titles("desktop", CHAT_D, taylor), []);
});

/** Two servers of the User's and her computer moving from one to the other
 *  (the one inside the app to her own, or hers set up again). */
async function twoServers(t: test.TestContext) {
  const dir = await mkdtemp(path.join(tmpdir(), "accord-memory-move-"));
  const desktopStorage = new StorageService({ dbPath: path.join(dir, "desktop.sqlite3") });
  const desktopEvents = new DeviceIdentityService(desktopStorage);
  const identity = await desktopEvents.getOrCreateDeviceIdentity();
  const servers: Array<{ server: HubServer; url: string; storage: StorageService }> = [];
  for (const hubId of ["hub-a", "hub-b"]) {
    const storage = new StorageService({ dbPath: path.join(dir, `${hubId}.sqlite3`) });
    await storage.init();
    await storage.hub().setOwner({ deviceId: identity.originId, publicKeyDerBase64: identity.publicKeyDerBase64, name: "Desktop", addedAt: new Date().toISOString() });
    const server = new HubServer({ hubId, version: "test", storage, search: new ChatSearchService(storage), vapidPublicKey: "BPUB",
      ops: new HubOps(storage, (event, payload) => trace(hubId, event, payload)), memory: new HubMemory(storage, (event, payload) => trace(hubId, event, payload)) });
    const http = await server.listenHttp(0, "127.0.0.1");
    servers.push({ server, url: `http://127.0.0.1:${(http.address() as AddressInfo).port}`, storage });
  }
  const desktopChat = chatService(desktopStorage, "desktop");
  await save(desktopChat, chat(CHAT_A, "/work/accord", [taylor], "Plans"));
  const mirror = new MemoryMirror(() => desktopStorage.sqlExecutor(), () => desktopStorage.hub(), (event, payload) => trace("desktop", event, payload));
  let current = 0;
  const link = new ServerChatLink({
    storage: desktopStorage, chat: desktopChat, identity: () => desktopEvents.getOrCreateDeviceIdentity(),
    hubConfig: async () => ({ url: servers[current].url }), machineNames: async () => [],
    movesChats: true, memoryMirror: mirror, log: (event, payload) => trace("desktop", event, payload)
  });
  t.after(async () => {
    await link.stop();
    for (const { server } of servers) await server.close();
    await desktopChat.settleChatSaves();
    await new Promise((resolve) => setTimeout(resolve, 200));
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  const linkTo = async (index: number) => {
    await link.stop();
    current = index;
    await link.start();
    await until(async () => (await link.status())?.ready, (ready) => ready === true);
    // Members' memory waits while the copy is put on a new server.
    await until(async () => (await callMemoryTool(link, { conversationId: CHAT_A, participantId: taylor.id }, APP_MEMORY_SEARCH_TOOL, {}) as { ok: boolean }).ok, (ready) => ready);
  };
  const tool = (name: string, args: Record<string, unknown> = {}) => callMemoryTool(link, { conversationId: CHAT_A, participantId: taylor.id }, name, args);
  return { link, mirror, linkTo, tool, servers };
}

test("notes move with the chats to another server, as they were; a note the User deleted never comes back", async (t) => {
  const { link, mirror, linkTo, tool, servers } = await twoServers(t);
  await linkTo(0);
  const kept = ok<MemoryNote>(await tool(APP_MEMORY_WRITE_TOOL, { kind: "runbook", title: "Release the beta", body: "Step one.", scope: "project", tags: ["release"] }));
  ok(await tool(APP_MEMORY_WRITE_TOOL, { noteId: kept.id, baseVersion: 1, body: "Step one. Step two.", verified: true }));
  const archived = ok<MemoryNote>(await tool(APP_MEMORY_WRITE_TOOL, { kind: "article", title: "Old fact", body: "Done.", scope: "chat" }));
  ok(await tool(APP_MEMORY_ARCHIVE_TOOL, { noteId: archived.id }));
  // A status kept before 2026-12-03, archived since: it moves too, and is
  // still found in the archive and read there.
  const status = ok<MemoryNote>(await tool(APP_MEMORY_WRITE_TOOL, { kind: "article", title: "Old task", body: "Open: QA.", scope: "chat" }));
  await servers[0].storage.sqlExecutor().runSql(`update member_memory_notes set kind = 'status', archived_at = '2026-12-01T09:00:00.000Z' where id = '${status.id}';`);
  const deleted = ok<MemoryNote>(await tool(APP_MEMORY_WRITE_TOOL, { kind: "article", title: "Wrong fact", body: "No.", scope: "global" }));
  // The User deletes one in Settings (the same two steps main.ts takes).
  ok(await link.memory({ action: "delete", noteId: deleted.id }));
  await mirror.forget(deleted.id);
  // The computer's copy follows the server (about every minute; here at once).
  assert.equal(await mirror.sync(link, "hub-a"), "ok");
  assert.equal(await mirror.size(), 3);

  // She moves to another server: the chats move, and the notes with them.
  await linkTo(1);
  await until(async () => (ok<MemoryOwnerListValue>(await link.memory({ action: "list" }))).notes.length, (count) => count === 1);
  const moved = ok<MemoryNote>(await tool(APP_MEMORY_READ_TOOL, { noteId: kept.id }));
  assert.equal(moved.body, "Step one. Step two.");
  assert.equal(moved.version, 2);
  assert.equal(moved.author, "taylor");
  assert.ok(moved.verifiedAt);
  assert.deepEqual(moved.tags, ["release"]);
  assert.deepEqual(ok<MemoryOwnerListValue>(await link.memory({ action: "list", archived: true })).notes.map((note) => note.id), [archived.id]);
  const foundStatus = ok<MemorySearchValue>(await tool(APP_MEMORY_SEARCH_TOOL, { query: "task", archived: true })).notes;
  assert.deepEqual(foundStatus.map((note) => [note.id, note.kind, note.archivedAt]), [[status.id, "status", "2026-12-01T09:00:00.000Z"]]);
  assert.equal(ok<MemoryNote>(await tool(APP_MEMORY_READ_TOOL, { noteId: status.id })).body, "Open: QA.");
  refused(await tool(APP_MEMORY_READ_TOOL, { noteId: deleted.id }), "not_found");
  // Members go on writing there; a duplicate of a moved note is refused as before.
  refused(await tool(APP_MEMORY_WRITE_TOOL, { kind: "runbook", title: "Release the beta", body: "Again.", scope: "project" }), "duplicate");

  // Linking again does not move the copy a second time: a note deleted on
  // the new server stays deleted.
  ok(await link.memory({ action: "delete", noteId: kept.id }));
  await mirror.forget(kept.id);
  await linkTo(1);
  await new Promise((resolve) => setTimeout(resolve, 300));
  refused(await tool(APP_MEMORY_READ_TOOL, { noteId: kept.id }), "not_found");
});

test("the computer's copy reads the server's changes in order, a page at a time, archived and swept ones too", async (t) => {
  const { link, mirror, linkTo, tool } = await twoServers(t);
  await linkTo(0);
  for (let index = 0; index < 130; index += 1) {
    ok(await tool(APP_MEMORY_WRITE_TOOL, { kind: "article", title: `Fact ${index}`, body: `Body ${index}`, scope: "global" }));
  }
  assert.equal(await mirror.sync(link, "hub-a"), "ok");
  assert.equal(await mirror.size(), 130);
  // Only what changed since is read again.
  const first = ok<MemorySearchValue>(await tool(APP_MEMORY_SEARCH_TOOL, { query: "Fact 7", limit: 100 })).notes.find((note) => note.title === "Fact 7")!;
  ok(await tool(APP_MEMORY_ARCHIVE_TOOL, { noteId: first.id }));
  assert.equal(await mirror.sync(link, "hub-a"), "ok");
  // Pages of 100 in the order of changes; the archive is the last change.
  const page = ok<{ notes: Array<{ id: string; archivedAt?: string }>; next?: { seq: number; id: string } }>(await link.memory({ action: "export" }));
  assert.equal(page.notes.length, 100);
  const rest = ok<{ notes: Array<{ id: string; archivedAt?: string }>; next?: unknown }>(await link.memory({ action: "export", after: page.next }));
  assert.equal(rest.notes.length, 30);
  assert.equal(rest.next, undefined);
  assert.equal(rest.notes[rest.notes.length - 1].id, first.id);
  assert.ok(rest.notes[rest.notes.length - 1].archivedAt);
  assert.equal(await mirror.size(), 130);
  refused(await (async () => {
    // Export and import are the owner's alone.
    const machine = { deviceId: "machine-x", publicKeyDerBase64: "", role: "machine" as const, name: "Box", machineId: "box", addedAt: "" };
    return new HubMemory(new StorageService({ dbPath: path.join(tmpdir(), `accord-memory-x-${process.pid}.sqlite3`) })).handle(machine, { action: "export" });
  })(), "access_denied");
});

test("the copy never misses a change after a deletion, drops what the User deleted, and starts over when a server's notes did", async (t) => {
  const { link, mirror, linkTo, tool } = await twoServers(t);
  await linkTo(0);
  const a = ok<MemoryNote>(await tool(APP_MEMORY_WRITE_TOOL, { kind: "article", title: "Note A", body: "first", scope: "global" }));
  const z = ok<MemoryNote>(await tool(APP_MEMORY_WRITE_TOOL, { kind: "article", title: "Note Z", body: "z", scope: "global" }));
  assert.equal(await mirror.sync(link, "hub-a"), "ok");
  // The newest note is deleted, then the other one changes: the change keeps
  // a place of its own (a deletion never frees one), and the copy reads both.
  ok(await link.memory({ action: "delete", noteId: z.id }));
  ok(await tool(APP_MEMORY_WRITE_TOOL, { noteId: a.id, baseVersion: 1, body: "second" }));
  assert.equal(await mirror.sync(link, "hub-a"), "ok");
  assert.equal(await mirror.size(), 1);
  // The copy then moves with the newest body.
  await linkTo(1);
  assert.equal(ok<MemoryNote>(await tool(APP_MEMORY_READ_TOOL, { noteId: a.id })).body, "second");
  refused(await tool(APP_MEMORY_READ_TOOL, { noteId: z.id }), "not_found");

  // A server whose notes were started anew (its order back at the start)
  // is read again from the beginning.
  const hubB = (await (link as unknown as { client: { health(): Promise<{ hubId: string }> } }).client.health()).hubId;
  const desktopState = (mirror as unknown as { state: () => { setClientState(k: string, v: string): Promise<void> } }).state();
  await desktopState.setClientState(`memory-mirror-cursor:${hubB}`, JSON.stringify({ seq: 9_999, id: "ffffffff" }));
  const extra = ok<MemoryNote>(await tool(APP_MEMORY_WRITE_TOOL, { kind: "article", title: "Note after reset", body: "x", scope: "global" }));
  await mirror.forget(a.id);
  assert.equal(await mirror.sync(link, hubB), "ok");
  assert.equal(await mirror.size(), 1, "the reset read brings the new note and keeps the deleted one out");
  assert.ok(extra.id);
});

test("a note the User deleted never moves, even when the server's answer was lost; members wait while the copy moves", async (t) => {
  const { link, mirror, linkTo, tool } = await twoServers(t);
  await linkTo(0);
  const gone = ok<MemoryNote>(await tool(APP_MEMORY_WRITE_TOOL, { kind: "article", title: "Deleted fact", body: "no", scope: "global" }));
  const kept = ok<MemoryNote>(await tool(APP_MEMORY_WRITE_TOOL, { kind: "article", title: "Kept fact", body: "yes", scope: "global" }));
  assert.equal(await mirror.sync(link, "hub-a"), "ok");
  // Settings marks it deleted here first; the server's answer is lost (here:
  // the delete never reaches the server at all).
  await mirror.forget(gone.id);
  assert.equal(await mirror.sync(link, "hub-a"), "ok");
  await linkTo(1);
  assert.equal(ok<MemoryNote>(await tool(APP_MEMORY_READ_TOOL, { noteId: kept.id })).body, "yes");
  refused(await tool(APP_MEMORY_READ_TOOL, { noteId: gone.id }), "not_found");
  // While the copy is still to be put on a server, members' memory waits
  // (the owner's own reads go on).
  (link as unknown as { memoryMoving: boolean }).memoryMoving = true;
  const waiting = refused(await tool(APP_MEMORY_SEARCH_TOOL, {}), "server_unavailable");
  assert.match(waiting.message, /moving to your server/);
  ok(await link.memory({ action: "list" }));
  (link as unknown as { memoryMoving: boolean }).memoryMoving = false;
});

test("a member sees the tags in use on the notes it sees, most used first, and the list at a session's start names them", async (t) => {
  const { tool, desktopLink } = await setup(t);
  const write = (title: string, scope: string, tags: string[]) =>
    tool("desktop", CHAT_A, taylor, APP_MEMORY_WRITE_TOOL, { kind: "article", title, body: "x", scope, tags });
  ok(await write("One", "project", ["Release", "beta"]));
  ok(await write("Two", "project", ["release"]));
  ok(await write("Three", "global", ["preference", "release"]));
  ok(await write("Engineers only", "role", ["secret-role-tag"]));
  const archived = ok<MemoryNote>(await write("Old", "global", ["gone-tag"]));
  ok(await tool("desktop", CHAT_A, taylor, APP_MEMORY_ARCHIVE_TOOL, { noteId: archived.id }));

  const mine = ok<{ tags: Array<{ tag: string; count: number }> }>(await tool("desktop", CHAT_A, taylor, APP_MEMORY_TAGS_TOOL));
  assert.deepEqual(mine.tags, [{ tag: "release", count: 3 }, { tag: "beta", count: 1 }, { tag: "preference", count: 1 }, { tag: "secret-role-tag", count: 1 }]);
  // Another role does not learn the role's tags; nobody sees an archived note's.
  const reviewer = ok<{ tags: Array<{ tag: string; count: number }> }>(await tool("desktop", CHAT_A, sam, APP_MEMORY_TAGS_TOOL));
  assert.deepEqual(reviewer.tags.map((item) => item.tag), ["release", "beta", "preference"]);
  // Another project: only the global note's.
  assert.deepEqual(ok<{ tags: Array<{ tag: string }> }>(await tool("desktop", CHAT_C, taylor, APP_MEMORY_TAGS_TOOL)).tags.map((item) => item.tag), ["preference", "release", "secret-role-tag"]);
  const block = await memoryIndexBlock(desktopLink, { conversationId: CHAT_A, participantId: taylor.id });
  assert.match(block, /\nTags in use: release \(3\), beta \(1\), preference \(1\), secret-role-tag \(1\)\. Reuse one that fits; app_memory_tags lists all\.\n/);
});

test("Settings names the chats of notes kept in several chats (and none of a deleted chat)", async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "accord-memory-titles-"));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const storage = new StorageService({ dbPath: path.join(dir, "desktop.sqlite3") });
  const service = chatService(storage, "desktop");
  await save(service, chat(CHAT_A, "/work/accord", [taylor], "Plans"));
  await save(service, chat(CHAT_B, "/work/accord", [taylor], "Other chat"));
  await service.settleChatSaves();
  assert.deepEqual(await storage.conversationTitles([CHAT_A, CHAT_B, CHAT_C]), { [CHAT_A]: "Plans", [CHAT_B]: "Other chat" });
  assert.deepEqual(await storage.conversationTitles([CHAT_A]), { [CHAT_A]: "Plans" });
  assert.deepEqual(await storage.conversationTitles([]), {});
});

test("a search by words finds a note with any of them, in any form, best first, with the passage; only notes the member sees", async (t) => {
  const { tool } = await setup(t);
  const write = (title: string, body: string, scope = "project", tags: string[] = []) =>
    tool("desktop", CHAT_A, taylor, APP_MEMORY_WRITE_TOOL, { kind: "runbook", title, body, scope, tags });
  ok(await write("Выпуск беты", "Релиз беты идёт через GitHub Actions. Перед выпуском закройте открытые вопросы к пользователю."));
  ok(await write("Deploying the bot", "To deploy the bot to production, push the image and roll the ECS service. Releases are tagged first."));
  ok(await write("Lunch places", "Where the team eats on Fridays."));
  ok(await write("Role checklist for releases", "Review the diff before a release.", "role"));
  const search = async (member: ChatParticipant, conversationId: string, args: Record<string, unknown>) =>
    ok<MemorySearchValue>(await tool("desktop", conversationId, member, APP_MEMORY_SEARCH_TOOL, args)).notes;

  // Synonyms and a translation at once; "релизы" finds "Релиз", "releases" finds "Releases".
  const found = await search(taylor, CHAT_A, { query: "релизы выпуск releases deploying" });
  // Both strong matches first (the title and the body), the one-word match last.
  assert.deepEqual(found.slice(0, 2).map((note) => note.title).sort(), ["Deploying the bot", "Выпуск беты"]);
  assert.equal(found[2]?.title, "Role checklist for releases");
  assert.equal(found.length, 3);
  const passage = (title: string) => found.find((note) => note.title === title)?.snippet ?? "";
  assert.match(passage("Deploying the bot"), /deploy the bot to production/);
  assert.match(passage("Выпуск беты"), /^Релиз беты идёт через GitHub Actions\. Перед выпуском/);
  // Another role does not find the role note; a limit is kept.
  assert.deepEqual((await search(sam, CHAT_A, { query: "releases" })).map((note) => note.title), ["Deploying the bot"]);
  assert.equal((await search(taylor, CHAT_A, { query: "релизы выпуск releases deploying", limit: 1 })).length, 1);
  // Filters still apply to a search by words.
  assert.deepEqual((await search(taylor, CHAT_A, { query: "releases", scope: "role" })).map((note) => note.title), ["Role checklist for releases"]);
  // One short word finds its forms; the answer says it is ranked by any word.
  const short = ok<MemorySearchValue>(await tool("desktop", CHAT_A, taylor, APP_MEMORY_SEARCH_TOOL, { query: "релиз" }));
  assert.deepEqual(short.notes.map((note) => note.title), ["Выпуск беты"]);
  assert.equal(short.ranking, "any-word");
  // No words: the most recent first, without passages.
  const recent = await search(taylor, CHAT_A, {});
  assert.equal(recent.length, 4);
  assert.ok(recent.every((note) => note.snippet === undefined));
  // A query with no word left (one letter) keeps notes holding all it has.
  assert.deepEqual((await search(taylor, CHAT_A, { query: "ф" })).map((note) => note.title), []);
  assert.deepEqual((await search(taylor, CHAT_A, { query: "nothing like this" })).map((note) => note.title), []);
  refused(await tool("desktop", CHAT_A, taylor, APP_MEMORY_SEARCH_TOOL, { query: "x".repeat(501) }), "invalid_request");
});

test("an empty answer to several words from an older server tells the member to search word by word", async () => {
  const asked: unknown[] = [];
  const older = (value: MemorySearchValue) => ({ memory: async <T>(request: unknown) => { asked.push(request); return { ok: true, value } as unknown as MemoryResult<T>; } });
  const actor = { conversationId: CHAT_A, participantId: taylor.id };
  const empty = await callMemoryTool(older({ notes: [] }), actor, APP_MEMORY_SEARCH_TOOL, { query: "deploy release выкатка" }) as { note?: string };
  assert.match(empty.note ?? "", /older than this app and finds only notes holding every word asked\. Search again with one word at a time\./);
  // One word, something found, or a current server: nothing added.
  assert.equal((await callMemoryTool(older({ notes: [] }), actor, APP_MEMORY_SEARCH_TOOL, { query: "deploy" }) as { note?: string }).note, undefined);
  assert.equal((await callMemoryTool(older({ notes: [], ranking: "any-word" }), actor, APP_MEMORY_SEARCH_TOOL, { query: "deploy release" }) as { note?: string }).note, undefined);
  assert.equal(asked.length, 3);
});

const CHAT_E = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";

test("a note about another of the User's projects is filed under it, by name or path, and seen in that project's chats only", async (t) => {
  const { tool, titles, desktopLink } = await setup(t, { extraChats: [chat(CHAT_E, "/elsewhere/twin", [taylor], "Twin project")] });
  const write = (conversationId: string, args: Record<string, unknown>) =>
    tool("desktop", conversationId, taylor, APP_MEMORY_WRITE_TOOL, { kind: "runbook", body: "Steps.", scope: "project", ...args });

  // From a chat of another project, by the folder's name (any case).
  const named = await write(CHAT_A, { title: "Release the other bot", project: "Other" }) as { ok: true; value: MemoryNote; note: string };
  assert.equal(named.value.projectPath, "/work/other");
  assert.match(named.note, /Kept for the project \/work\/other: members see it in that project's chats only/);
  // From a chat with no project, by its path (a trailing slash aside).
  assert.equal(ok<MemoryNote>(await write(CHAT_D, { title: "Accord release steps", project: "/work/accord/" })).projectPath, "/work/accord");
  // This chat's own project named is the same as none.
  assert.equal(ok<MemoryNote>(await write(CHAT_A, { title: "Accord QA stand", project: "accord" })).projectPath, "/work/accord");
  // A member on a cloud machine files the same way.
  assert.equal(ok<MemoryNote>(await tool("machine", CHAT_A, drew, APP_MEMORY_WRITE_TOOL,
    { kind: "article", title: "Other bot's hosting", body: "Costs.", scope: "project", project: "other" })).projectPath, "/work/other");
  assert.deepEqual(await titles("desktop", CHAT_C, taylor), ["Other bot's hosting", "Release the other bot"]);
  assert.deepEqual(await titles("desktop", CHAT_A, taylor), ["Accord QA stand", "Accord release steps"]);
  assert.deepEqual(await titles("desktop", CHAT_E, taylor), []);
  // From a chat with no project, a project note without one named says how to name it.
  assert.match(refused(await write(CHAT_D, { title: "Which project?" }), "invalid_request").message, /This chat has no project: name the project the note concerns with project/);
  assert.deepEqual(await titles("desktop", CHAT_D, taylor), []);

  // Only a project of the User's: a name she has not is refused with hers.
  const unknown = refused(await write(CHAT_A, { title: "Somewhere", project: "mctb" }), "invalid_request");
  assert.match(unknown.message, /no project "mctb".*accord \(\/work\/accord\), other \(\/work\/other\), twin \(\/elsewhere\/twin\)/);
  refused(await write(CHAT_A, { title: "Global and named", scope: "global", kind: "article", project: "other" }), "invalid_request");
  // An empty name from a tool call is none; the server refuses one sent as is.
  assert.equal(ok<MemoryNote>(await write(CHAT_A, { title: "Empty name", project: "  " })).projectPath, "/work/accord");
  refused(await desktopLink.memory({ action: "write", conversationId: CHAT_A, participantId: taylor.id, requestId: "blank-1", kind: "runbook",
    title: "Blank", body: "x", scope: "project", project: "  " }), "invalid_request");
  // The same title there, from a chat that cannot see that project's notes:
  // refused without pointing at a note it could not read or change.
  const elsewhere = refused(await write(CHAT_D, { title: "release the OTHER bot", project: "other" }), "duplicate");
  assert.match(elsewhere.message, /already exists in the project \/work\/other, whose notes this chat does not see\. Give this note a more specific title/);
  assert.equal(elsewhere.current, undefined);
  // From a chat of that project it is the note there to update.
  assert.equal(refused(await write(CHAT_C, { title: "release the OTHER bot" }), "duplicate").current?.id, named.value.id);
});

test("two projects of one name are told apart by path", async (t) => {
  const { tool } = await setup(t, { extraChats: [chat(CHAT_E, "/elsewhere/other", [taylor], "Same name")] });
  const write = (project: string) => tool("desktop", CHAT_A, taylor, APP_MEMORY_WRITE_TOOL, { kind: "runbook", title: `Note for ${project}`, body: "x", scope: "project", project });
  assert.match(refused(await write("other"), "invalid_request").message, /Several of the User's projects are called "other": other \(\/elsewhere\/other\), other \(\/work\/other\)/);
  assert.equal(ok<MemoryNote>(await write("/elsewhere/other")).projectPath, "/elsewhere/other");
});

test("a global note moves to the project it concerns; a retry of the move is done, not lost", async (t) => {
  const { tool, titles } = await setup(t);
  const global = ok<MemoryNote>(await tool("desktop", CHAT_A, taylor, APP_MEMORY_WRITE_TOOL,
    { kind: "runbook", title: "Other bot: how to release", body: "Steps.", scope: "global", tags: ["release"] }));
  const move = { noteId: global.id, baseVersion: 1, scope: "project", project: "other", requestId: "move-1" };
  const moved = ok<MemoryNote>(await tool("desktop", CHAT_A, taylor, APP_MEMORY_WRITE_TOOL, move));
  assert.deepEqual([moved.scope, moved.projectPath, moved.version, moved.body], ["project", "/work/other", 2, "Steps."]);
  assert.deepEqual(await titles("desktop", CHAT_A, taylor), []);
  assert.deepEqual(await titles("desktop", CHAT_C, taylor), ["Other bot: how to release"]);
  // Its answer was lost: the same move again is done, though the member no longer sees the note.
  assert.equal(ok<MemoryNote>(await tool("desktop", CHAT_A, taylor, APP_MEMORY_WRITE_TOOL, move)).version, 2);
  // Another change from a chat that does not see it is refused.
  refused(await tool("desktop", CHAT_A, taylor, APP_MEMORY_WRITE_TOOL, { ...move, baseVersion: 2, body: "Changed.", requestId: "move-2" }), "not_found");
  // A project note moves on to another project without naming the scope again.
  const there = ok<MemoryNote>(await tool("desktop", CHAT_C, taylor, APP_MEMORY_WRITE_TOOL, { noteId: global.id, baseVersion: 2, project: "/work/accord" }));
  assert.equal(there.projectPath, "/work/accord");
  assert.deepEqual(await titles("desktop", CHAT_B, taylor), ["Other bot: how to release"]);
});

test("an older server keeps a note named for another project under this chat's, or where it was: the member is told", async () => {
  const actor = { conversationId: CHAT_A, participantId: taylor.id };
  const older = (answer: unknown) => ({ memory: async <T>() => answer as MemoryResult<T> });
  const write = async (answer: unknown) => (await callMemoryTool(older(answer), actor, APP_MEMORY_WRITE_TOOL,
    { kind: "runbook", title: "x", body: "y", scope: "project", project: "other" }) as { note?: string }).note ?? "";
  assert.match(await write({ ok: true, value: { id: "n1", scope: "project", projectPath: "/work/accord" } }),
    /older than this app and kept the note under this chat's project \(\/work\/accord\), not under other/);
  assert.match(await write({ ok: true, value: { id: "n1", scope: "global" } }), /older than this app and kept the note as a global note, not under other/);
  assert.match(await write({ ok: false, error: { code: "invalid_request", message: "This chat has no project, so there is no project to keep a note for." } }),
    /older than this app and cannot file a note under another project yet/);
  // A current server's answer about another refusal is passed on as it is.
  assert.equal(await write({ ok: false, error: { code: "invalid_request", message: "The User has no project \"other\"." } }), "");
});

test("search and picks put the chat's own notes before global ones of similar relevance; a clearly better global one still leads", async (t) => {
  const semantic = new SemanticStub();
  const { tool, desktopLink } = await setup(t, { semantic });
  for (const [title, scope] of [["Other project's release", "global"], ["Our release", "project"], ["Our chat's release", "chat"], ["Reply in Russian", "global"]] as const) {
    ok<MemoryNote>(await tool("desktop", CHAT_A, taylor, APP_MEMORY_WRITE_TOOL, { kind: "article", title, body: "release beta steps", scope }));
  }
  const search = async (query: string) => ok<MemorySearchValue>(await tool("desktop", CHAT_A, taylor, APP_MEMORY_SEARCH_TOOL, { query })).notes.map((note) => note.title);
  const pick = async (text: string) => ok<MemoryPickValue>(await desktopLink.memory({ action: "pick", conversationId: CHAT_A, participantId: taylor.id, text })).notes.map((note) => note.title);

  // By meaning: the global note a little closer comes after the chat's own.
  semantic.closeness.set("Other project's release", 0.5).set("Our release", 0.48).set("Our chat's release", 0.485).set("Reply in Russian", 0.1);
  assert.deepEqual((await search("выпуск")).slice(0, 3), ["Our chat's release", "Our release", "Other project's release"]);
  assert.deepEqual(await pick("давай выпустим бету"), ["Our chat's release", "Our release", "Other project's release"]);
  // A global preference that fits clearly better leads, by meaning and in picks.
  semantic.closeness.set("Reply in Russian", 0.62);
  assert.equal((await search("ответь по-русски"))[0], "Reply in Russian");
  assert.deepEqual(await pick("ответь по-русски"), ["Reply in Russian"]);
  // The chat's own are never picked below the bar a note must reach by itself.
  semantic.closeness.set("Reply in Russian", 0.1).set("Other project's release", 0.41).set("Our release", 0.38).set("Our chat's release", 0.2);
  assert.deepEqual(await pick("выпуск"), ["Other project's release"]);
});

test("by words, the chat's own notes come first at similar scores; a global note matching far better still leads", async (t) => {
  const { tool } = await setup(t);
  const write = async (title: string, body: string, scope: string) =>
    ok<MemoryNote>(await tool("desktop", CHAT_A, taylor, APP_MEMORY_WRITE_TOOL, { kind: "runbook", title, body, scope }));
  await write("Bot release", "How the bot is released and deployed.", "global");
  // Alone by its words "release" fits the global note a little better (a shorter text).
  await write("Beta release", "How the beta is released, checked and announced to everyone.", "project");
  await write("Lunch", "Fridays.", "project");
  const search = async (query: string) => ok<MemorySearchValue>(await tool("desktop", CHAT_A, taylor, APP_MEMORY_SEARCH_TOOL, { query })).notes.map((note) => note.title);
  assert.deepEqual(await search("release"), ["Beta release", "Bot release"]);
  // "deployed bot" is the global note's alone: it leads.
  assert.deepEqual(await search("release deployed bot"), ["Bot release", "Beta release"]);
});

test("the list stays a bounded part of a session's first message, counted in bytes", async () => {
  const long = Array.from({ length: 400 }, (_, index) => ({
    id: `note-${index}`, kind: "article", title: `${"Длинный заголовок ".repeat(8)}${index}`, tags: [], scope: "project", author: "taylor",
    updatedBy: "taylor", version: 1, createdAt: "2026-11-04T08:00:00.000Z", updatedAt: "2026-11-04T08:00:00.000Z", awaitingRepository: false
  }));
  const access = { memory: async <T>() => ({ ok: true, value: { notes: long, more: 20 } }) as unknown as MemoryResult<T> };
  const block = await memoryIndexBlock(access, { conversationId: CHAT_A, participantId: taylor.id });
  assert.ok(Buffer.byteLength(block) < 34 * 1024, String(Buffer.byteLength(block)));
  const listed = block.split("\n").filter((line) => line.startsWith("- [article]")).length;
  assert.ok(listed > 50 && listed < 400, String(listed));
  assert.match(block, new RegExp(`- ${420 - listed} more are left out of this list; app_memory_search finds them\\.`));
});

test("a current server with no note to list and picks on says there are none; a write whose answer was lost says which requestId to send again", async () => {
  const actor = { conversationId: CHAT_A, participantId: taylor.id };
  const empty = { memory: async <T>() => ({ ok: true, value: { notes: [], more: 0, picks: true, full: true } }) as unknown as MemoryResult<T> };
  assert.match(await memoryIndexBlock(empty, actor), /No notes yet for this chat, its project or your role/);
  const lost = { memory: async <T>() => ({ ok: false, error: { code: "server_unavailable", message: "Your server did not confirm this change." } }) as unknown as MemoryResult<T> };
  const write = await callMemoryTool(lost, actor, APP_MEMORY_WRITE_TOOL, { noteId: "n1", baseVersion: 1, scope: "project", project: "other" }) as { requestId: string; note: string };
  assert.match(write.note, new RegExp(`send the same call with requestId "${write.requestId}"`));
  const own = await callMemoryTool(lost, actor, APP_MEMORY_ARCHIVE_TOOL, { noteId: "n1", requestId: "mine-1" }) as { requestId: string; note: string };
  assert.equal(own.requestId, "mine-1");
});

test("a session's list holds every note in order: the User's preferences, the chat's own, global, then notes copied from the CLIs' memory", async (t) => {
  const { tool, desktopLink, clock } = await setup(t);
  let second = 0;
  const write = async (title: string, scope: string, tags: string[] = []) => {
    clock.now = new Date(Date.parse("2026-11-04T09:00:00.000Z") + (second += 1) * 1000);
    return ok<MemoryNote>(await tool("desktop", CHAT_A, taylor, APP_MEMORY_WRITE_TOOL, { kind: "article", title, body: "x", scope, tags }));
  };
  await write("CLI global", "global", ["cli-memory"]);
  await write("CLI project", "project", ["cli-memory"]);
  await write("CLI preference", "global", ["cli-memory", "preference"]);
  await write("Members' global", "global");
  await write("Members' project", "project");
  await write("Members' chat", "chat");
  await write("Project preference", "project", ["preference"]);
  await write("Global preference", "global", ["preference"]);
  const index = ok<MemoryIndexValue>(await desktopLink.memory({ action: "index", conversationId: CHAT_A, participantId: taylor.id, full: true }));
  // Each group by activity, the most recent first.
  assert.deepEqual(index.notes.map((note) => note.title), [
    "Global preference", "Project preference", "Members' chat", "Members' project", "Members' global", "CLI project", "CLI preference", "CLI global"
  ]);
  assert.equal(index.more, 0);
});

test("a large project and many notes copied from the CLIs never push the User's preferences out of a session's list: only its end is cut, by bytes", async (t) => {
  const { tool, desktopLink, clock } = await setup(t);
  let second = 0;
  const write = async (title: string, scope: string, tags: string[] = []) => {
    clock.now = new Date(Date.parse("2026-11-04T09:00:00.000Z") + (second += 1) * 1000);
    return ok<MemoryNote>(await tool("desktop", CHAT_A, taylor, APP_MEMORY_WRITE_TOOL, { kind: "article", title, body: "x", scope, tags }));
  };
  const long = (label: string) => `${label} ${"long title words ".repeat(8)}`.slice(0, 150);
  // As on the User's server with the CLI memory sync: 18 preferences among
  // her global notes, a large project, and a hundred notes from the CLIs.
  for (let index = 0; index < 18; index += 1) await write(long(`Preference ${index}`), "global", ["preference"]);
  await write(long("Global fact"), "global");
  for (let index = 0; index < 72; index += 1) await write(long(`Project note ${index}`), "project");
  for (let index = 0; index < 50; index += 1) await write(long(`CLI project ${index}`), "project", ["cli-memory"]);
  for (let index = 0; index < 53; index += 1) await write(long(`CLI global ${index}`), "global", ["cli-memory"]);
  const index = ok<MemoryIndexValue>(await desktopLink.memory({ action: "index", conversationId: CHAT_A, participantId: taylor.id, full: true }));
  const titles = index.notes.map((note) => note.title);
  assert.equal(titles.filter((title) => title.startsWith("Preference ")).length, 18);
  assert.ok(titles.slice(0, 18).every((title) => title.startsWith("Preference ")));
  assert.equal(titles.filter((title) => title.startsWith("Project note ")).length, 72);
  assert.ok(titles.some((title) => title.startsWith("Global fact ")));
  // Past 32 KB the end is cut: notes copied from the CLIs, the global ones first.
  assert.ok(index.more > 0, String(index.more));
  assert.equal(index.notes.length + index.more, 194);
  assert.ok(!titles.some((title) => title.startsWith("CLI global ")) || titles.filter((title) => title.startsWith("CLI project ")).length === 50);
  const block = await memoryIndexBlock(desktopLink, { conversationId: CHAT_A, participantId: taylor.id });
  assert.ok(Buffer.byteLength(block) < 34 * 1024, String(Buffer.byteLength(block)));
  assert.match(block, new RegExp(`- ${index.more} more ${index.more === 1 ? "is" : "are"} left out of this list; app_memory_search finds them\\.`));
  assert.match(block, /Every note you can see, one per line[^\n]*\n- \[article\] Preference 17/);
});
