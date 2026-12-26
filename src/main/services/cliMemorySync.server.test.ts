import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { lstat, mkdir, mkdtemp, readdir, readFile, readlink, rm, symlink, unlink, writeFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { defaultChatAgentPermissions, normalizeChatAgentPermissions } from "../../shared/agentPermissions";
import type { CliMemorySyncValue } from "../../shared/cliMemory";
import type { HubChatPage } from "../../shared/hubOps";
import type { HubDevice } from "../../shared/hubProtocol";
import type { HubMemoryRequest, MemoryNote, MemoryOwnerListValue, MemoryResult, MemorySearchValue } from "../../shared/memory";
import type { ChatParticipant, Conversation } from "../../shared/types";
import { HubMemory } from "../../hub/hubMemory";
import { HubOps } from "../../hub/hubOps";
import { HubServer } from "../../hub/hubServer";
import { APP_MEMORY_ARCHIVE_TOOL, APP_MEMORY_READ_TOOL, APP_MEMORY_SEARCH_TOOL, APP_MEMORY_WRITE_TOOL } from "./appMcp";
import { ChatService } from "./chat";
import { chatParts } from "./chat/test/chatParts";
import { ChatSearchService } from "./chatSearch";
import { CliMemorySync } from "./cliMemorySync";
import { ProjectFolders, projectsOfChats, projectsOfMachine } from "./cliMemorySync/projects";
import { DeviceIdentityService } from "./deviceIdentity";
import { signHubRequest } from "./hubAuth";
import { callMemoryTool, memoryIndex } from "./memoryTools";
import type { MemoryServerAccess } from "./memoryTools";
import { MemoryMirror } from "./memoryMirror";
import { ServerChatLink } from "./serverChatLink";
import { StorageService } from "./storage";

/**
 * What members' CLIs remember on their own, kept in members' memory: a real
 * server, the computer and a cloud machine each with its own database, its
 * own link and its own CLI stores on disk (shared/cliMemory.ts).
 */

const permissions = normalizeChatAgentPermissions(defaultChatAgentPermissions());
const taylor: ChatParticipant = { id: "11111111-1111-4111-8111-111111111111", handle: "taylor", roleConfigId: "software-engineer", kind: "claude-code", permissions };
const drew: ChatParticipant = { id: "22222222-2222-4222-8222-222222222222", handle: "drew", roleConfigId: "software-engineer", kind: "codex-cli", homeMachineId: "box", permissions };
const CHAT_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const CHAT_C = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

function trace(device: string, event: string, payload: Record<string, unknown>): void {
  if (process.env.ACCORD_TEST_TRACE) process.stderr.write(`${device} ${event} ${JSON.stringify(payload).slice(0, 300)}\n`);
}

function chatService(storage: StorageService, device: string): ChatService {
  const settings = { async getPublicSettings() { return { chatRoleConfigs: [], chatParticipantConfigs: [], providers: [] }; } };
  const cliRunner = { async detectAgents() { return []; }, async contextUsageForSession() { return undefined; }, async closeConversationSessions() { return undefined; } };
  const chat = new ChatService(storage as never, settings as never, cliRunner as never, { async write(event: string, payload: Record<string, unknown>) { trace(device, event, payload); } } as never);
  (chatParts(chat).chatHistory as unknown as { ensureHistoryFiles: () => Promise<string> }).ensureHistoryFiles = async () => tmpdir();
  return chat;
}

function chat(id: string, repoPath: string, participants: ChatParticipant[]): Conversation {
  const at = "2026-11-27T08:00:00.000Z";
  return {
    id, title: id.slice(0, 4), kind: "chat", createdAt: at, updatedAt: at, findings: [], repoPath,
    messages: [{ id: `${id}-start`, role: "system", content: "Chat started.", createdAt: at, status: "done" }],
    metadata: { participants, participantSessions: [], running: false, warnings: [] }
  } as Conversation;
}

async function until<T>(read: () => Promise<T>, done: (value: T) => boolean, ms = 15_000): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await read();
    if (done(value)) return value;
    if (Date.now() > deadline) throw new Error(`Timed out; last: ${String(JSON.stringify(value)).slice(0, 2_000)}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

function ok<T>(result: unknown): T {
  const answer = result as MemoryResult<T>;
  assert.ok(answer.ok, `expected success: ${JSON.stringify(answer)}`);
  return answer.value;
}

async function put(file: string, text: string): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, text);
  // A later write in the same millisecond still reads as a change.
  await new Promise((resolve) => setTimeout(resolve, 15));
}

async function setup(t: test.TestContext) {
  const dir = await mkdtemp(path.join(tmpdir(), "accord-cli-memory-"));
  const desktopStorage = new StorageService({ dbPath: path.join(dir, "desktop.sqlite3") });
  const desktopIds = new DeviceIdentityService(desktopStorage);
  const desktopIdentity = await desktopIds.getOrCreateDeviceIdentity();
  const machineStorage = new StorageService({ dbPath: path.join(dir, "machine.sqlite3") });
  const machineIds = new DeviceIdentityService(machineStorage);
  const machineIdentity = await machineIds.getOrCreateDeviceIdentity();
  const hubStorage = new StorageService({ dbPath: path.join(dir, "hub.sqlite3") });
  await hubStorage.init();
  await hubStorage.hub().setOwner({ deviceId: desktopIdentity.originId, publicKeyDerBase64: desktopIdentity.publicKeyDerBase64, name: "Desktop", addedAt: new Date().toISOString() });
  await hubStorage.hub().replaceRoster([{ deviceId: machineIdentity.originId, publicKeyDerBase64: machineIdentity.publicKeyDerBase64, role: "machine", name: "Box",
    machineId: "box", addedAt: "" }], new Date().toISOString());
  const hubLog: Array<{ event: string; payload: Record<string, unknown> }> = [];
  const clock = { now: new Date("2026-11-27T09:00:00.000Z") };
  const memory = new HubMemory(hubStorage, (event, payload) => { hubLog.push({ event, payload }); trace("hub", event, payload); }, () => clock.now);
  const server = new HubServer({ hubId: "hub-test", version: "test", storage: hubStorage, search: new ChatSearchService(hubStorage), vapidPublicKey: "BPUB",
    ops: new HubOps(hubStorage, (event, payload) => trace("hub", event, payload)), memory });
  const http = await server.listenHttp(0, "127.0.0.1");
  const hubUrl = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;

  const desktopChat = chatService(desktopStorage, "desktop");
  const machineChat = chatService(machineStorage, "machine");
  machineChat.setHostMachineId("box");
  for (const conversation of [chat(CHAT_A, "/work/accord", [taylor, drew]), chat(CHAT_C, "/work/other", [taylor])]) {
    await (chatParts(desktopChat).store as unknown as { saveConversation(c: Conversation): Promise<void> }).saveConversation(conversation);
  }
  const desktopLink = new ServerChatLink({
    storage: desktopStorage, chat: desktopChat, identity: () => desktopIds.getOrCreateDeviceIdentity(),
    hubConfig: async () => ({ url: hubUrl }), machineNames: async () => [{ id: "box", name: "Box" }], movesChats: true, log: (event, payload) => trace("desktop", event, payload)
  });
  const machineLink = new ServerChatLink({
    storage: machineStorage, chat: machineChat, identity: () => machineIds.getOrCreateDeviceIdentity(),
    hubConfig: async () => ({ url: hubUrl }), machineNames: async () => [], movesChats: false, log: (event, payload) => trace("machine", event, payload)
  });
  const syncs: CliMemorySync[] = [];
  t.after(async () => {
    for (const sync of syncs) await sync.stop();
    await machineLink.stop();
    await desktopLink.stop();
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
  for (const id of [CHAT_A, CHAT_C]) await until(() => page(id), (current) => Boolean(current.messages?.length));
  await machineLink.start();
  await until(async () => (await machineLink.status())?.ready, (ready) => ready === true);
  // A pass looks only once both links name their server.
  for (const link of [desktopLink, machineLink]) await until(() => link.serverId().catch(() => undefined), (id) => Boolean(id));

  const desktopHome = path.join(dir, "desktop-home");
  const machineHome = path.join(dir, "machine-home");
  const requests = { desktop: 0, machine: 0 };
  const counted = (link: ServerChatLink, device: "desktop" | "machine"): MemoryServerAccess => ({
    memory: (request: HubMemoryRequest, cancel?: AbortSignal) => {
      if (request.action === "cli-sync" || request.action === "cli-sync-unmatched") requests[device] += 1;
      return link.memory(request, cancel);
    }
  });
  /** The sync as the app builds it (a new one plays a restart of the app). */
  const desktopSync = (options: Partial<ConstructorParameters<typeof CliMemorySync>[0]> = {}) => {
    const sync = new CliMemorySync({
      access: () => counted(desktopLink, "desktop"), serverId: () => desktopLink.serverId(), database: () => desktopStorage.sqlExecutor(),
      env: async () => ({}), projects: async () => projectsOfChats(await desktopStorage.chatProjectPaths()), homeOverride: desktopHome,
      folders: new ProjectFolders(async () => undefined), log: (event, payload) => trace("desktop", event, payload), ...options
    });
    syncs.push(sync);
    return sync;
  };
  const machineSync = (options: Partial<ConstructorParameters<typeof CliMemorySync>[0]> = {}) => {
    const sync = new CliMemorySync({
      access: () => counted(machineLink, "machine"), serverId: () => machineLink.serverId(), database: () => machineStorage.sqlExecutor(),
      env: async () => ({}), projects: async () => projectsOfMachine({ "/work/accord": "/srv/copies/accord", "/work/other": "/srv/copies/other" }, []),
      homeOverride: machineHome, folders: new ProjectFolders(async () => undefined), log: (event, payload) => trace("machine", event, payload), ...options
    });
    syncs.push(sync);
    return sync;
  };
  const tool = (device: "desktop" | "machine", conversationId: string, member: ChatParticipant, name: string, args: Record<string, unknown> = {}) =>
    callMemoryTool(device === "desktop" ? desktopLink : machineLink, { conversationId, participantId: member.id }, name, args);
  const notes = async () => ok<MemoryOwnerListValue>(await desktopLink.memory({ action: "list" })).notes;
  const note = async (title: string) => {
    const found = (await notes()).find((item) => item.title === title);
    assert.ok(found, `no note titled ${title}: ${(await notes()).map((item) => item.title).join(" | ")}`);
    return ok<MemoryNote>(await desktopLink.memory({ action: "owner-read", noteId: found.id }));
  };
  return { desktopHome, machineHome, desktopSync, machineSync, requests, tool, notes, note, desktopLink, machineLink, hubLog, memory, clock, counted, hubStorage, desktopStorage };
}

const accordFolder = (home: string, folder = "-work-accord") => path.join(home, ".claude", "projects", folder, "memory");

test("the CLIs' memories become notes once, in the right place, and only changes are sent again", async (t) => {
  const { desktopHome, desktopSync, requests, tool, notes, note } = await setup(t);
  const memory = accordFolder(desktopHome);
  await put(path.join(memory, "MEMORY.md"), "- [Reply in Russian](reply.md) — short\n- [Cloud runs status](cloud.md) — branch\n");
  await put(path.join(memory, "reply.md"), "---\nname: reply\ndescription: The User writes Russian.\nmetadata:\n  type: feedback\n---\nShort replies.\nOPENAI_API_KEY=sk-proj-abcdefghijklmnop1234\n");
  await put(path.join(memory, "cloud.md"), "---\nname: cloud\ndescription: branch feature/cloud-runs, merged\ntype: project\n---\nOpen: review.\n");
  // A folder of no project the app knows: isolated as unmatched (hidden from members).
  await put(path.join(accordFolder(desktopHome, "-Users-x-mctb"), "laptop.md"), "---\nname: Private laptop\ntype: user\n---\nThis Mac is private.\n");
  await put(path.join(desktopHome, ".codex", "memories", "MEMORY.md"),
    "# Task Group: Accord phone QA\nscope: phone\napplies_to: cwd=/work/accord/.worktrees/phone; reuse_rule=x\n## Task 1: t\n\n# Task Group: Russian one-word answers\nscope: chat\napplies_to: cwd=/tmp/chat\n");
  await put(path.join(desktopHome, ".codex", "memories", "memory_summary.md"), "v1\n\n## User Profile\n\nExact.\n\n## What's in Memory\n\n- index\n");

  const sync = desktopSync();
  const first = await sync.syncNow();
  assert.deepEqual(first.outcomes, { created: 6 }, JSON.stringify(first));
  assert.equal(requests.desktop, 2, "matched/global first to confirm unmatchedSupported, then unmatched");

  const reply = await note("Reply in Russian");
  assert.equal(reply.kind, "article");
  assert.equal(reply.scope, "project");
  assert.equal(reply.projectPath, "/work/accord");
  assert.deepEqual(reply.tags, ["cli-memory", "claude-code", "preference"]);
  assert.equal(reply.author, "claude-code-memory");
  assert.equal(reply.body, "The User writes Russian.\n\nShort replies.", "the secret line is left out");
  assert.equal(reply.source, "Claude Code memory: ~/.claude/projects/-work-accord/memory/reply.md on Desktop");
  // No task status is kept (the User, 2026-12-03): a project's state is an article.
  assert.equal((await note("Cloud runs status")).kind, "article");
  const laptop = await note("Private laptop");
  assert.deepEqual([laptop.scope, laptop.unmatchedFolder], ["unmatched", "-Users-x-mctb"]);
  const phone = await note("Accord phone QA");
  assert.deepEqual([phone.kind, phone.scope, phone.projectPath, phone.author], ["runbook", "project", "/work/accord", "codex-memory"]);
  const russian = await note("Russian one-word answers");
  assert.deepEqual([russian.scope, russian.unmatchedFolder], ["unmatched", "/tmp/chat"]);
  const summary = await note("Codex memory summary: the User's profile, preferences and tips");
  assert.equal(summary.scope, "global");
  assert.doesNotMatch(summary.body, /What's in Memory/);

  // Members see only matched project and genuinely global notes; unmatched folders are hidden from search, index, and read by ID.
  const titles = async (conversationId: string) => ok<MemorySearchValue>(await tool("desktop", conversationId, taylor, APP_MEMORY_SEARCH_TOOL, { tags: ["cli-memory"] }))
    .notes.map((item) => item.title).sort();
  assert.deepEqual(await titles(CHAT_A), ["Accord phone QA", "Cloud runs status", "Codex memory summary: the User's profile, preferences and tips", "Reply in Russian"]);
  assert.deepEqual(await titles(CHAT_C), ["Codex memory summary: the User's profile, preferences and tips"]);
  const deniedRead = await tool("desktop", CHAT_A, taylor, APP_MEMORY_READ_TOOL, { noteId: laptop.id }) as MemoryResult<MemoryNote>;
  assert.equal(deniedRead.ok, false);
  assert.equal(!deniedRead.ok && deniedRead.error.code, "not_found");
  // A member's own note under the title of a Claude Code copy, which is only read, is not sent to change it.
  const sameTitle = await tool("desktop", CHAT_A, taylor, APP_MEMORY_WRITE_TOOL, { kind: "article", scope: "project", title: "Reply in Russian", body: "Mine." }) as MemoryResult<MemoryNote>;
  assert.match(sameTitle.ok ? "" : sameTitle.error.message, /a copy of Claude Code's memory, which is only read/);

  // Nothing changed: no request, and none after a restart of the app either.
  assert.equal((await sync.syncNow()).sent, 0);
  await sync.stop();
  const restarted = desktopSync();
  assert.equal((await restarted.syncNow()).sent, 0);
  assert.equal(requests.desktop, 2);

  // A changed entry changes its note; a removed file changes nothing.
  await put(path.join(memory, "reply.md"), "---\nname: reply\ndescription: The User writes Russian.\ntype: feedback\n---\nVery short replies.\n");
  await unlink(path.join(memory, "cloud.md"));
  const changed = await restarted.syncNow();
  assert.deepEqual([changed.sent, changed.outcomes], [1, { updated: 1 }]);
  const updated = await note("Reply in Russian");
  assert.deepEqual([updated.version, updated.body, updated.id], [2, "The User writes Russian.\n\nVery short replies.", reply.id]);
  assert.equal((await notes()).length, 6, "the note of the removed file stays");
});

test("a note a member changed, wrote first, or the User deleted is never overwritten or made again", async (t) => {
  const { desktopHome, desktopSync, tool, note, desktopLink, hubLog } = await setup(t);
  const memory = accordFolder(desktopHome);
  // A member kept this already, before the sync ran (the main session moved her preferences).
  ok(await tool("desktop", CHAT_A, taylor, APP_MEMORY_WRITE_TOOL, { kind: "article", scope: "project", title: "Ask one question at a time", body: "Mine.", tags: ["preference"] }));
  await put(path.join(memory, "one.md"), "---\nname: Ask one question at a time\ntype: feedback\n---\nThe CLI's.\n");
  await put(path.join(memory, "edit.md"), "---\nname: Edited by a member\ntype: reference\n---\nv1\n");
  await put(path.join(memory, "gone.md"), "---\nname: Deleted by the User\ntype: reference\n---\nv1\n");
  const sync = desktopSync();
  assert.deepEqual((await sync.syncNow()).outcomes, { kept: 1, created: 2 });
  assert.equal((await note("Ask one question at a time")).body, "Mine.");

  const edited = await note("Edited by a member");
  ok(await tool("desktop", CHAT_A, taylor, APP_MEMORY_WRITE_TOOL, { noteId: edited.id, baseVersion: edited.version, body: "Corrected by taylor." }));
  const gone = await note("Deleted by the User");
  ok(await desktopLink.memory({ action: "delete", noteId: gone.id }));

  await put(path.join(memory, "one.md"), "---\nname: Ask one question at a time\ntype: feedback\n---\nThe CLI's, changed.\n");
  await put(path.join(memory, "edit.md"), "---\nname: Edited by a member\ntype: reference\n---\nv2, changed\n");
  await put(path.join(memory, "gone.md"), "---\nname: Deleted by the User\ntype: reference\n---\nv2, changed\n");
  assert.deepEqual((await sync.syncNow()).outcomes, { kept: 2, deleted: 1 });
  assert.equal((await note("Ask one question at a time")).body, "Mine.");
  const after = await note("Edited by a member");
  assert.deepEqual([after.body, after.updatedBy], ["Corrected by taylor.", "taylor"]);
  // Theirs now, so a second note under its title is sent to change it, as with any member's note.
  const again = await tool("desktop", CHAT_A, taylor, APP_MEMORY_WRITE_TOOL, { kind: "article", scope: "project", title: "Edited by a member", body: "Again." }) as MemoryResult<MemoryNote>;
  assert.equal(!again.ok && again.error.code, "duplicate");
  assert.match(again.ok ? "" : again.error.message, new RegExp(`id ${after.id}, version ${after.version}\\)\\. Update that note`));
  const all = ok<MemoryOwnerListValue>(await desktopLink.memory({ action: "list" })).notes;
  assert.ok(!all.some((item) => item.title === "Deleted by the User"), "a note the User deleted is not made again");
  assert.ok(hubLog.some((entry) => entry.event === "hub.memory.cli-entry-not-applied" && entry.payload.outcome === "kept"), "what was kept is logged");
});

test("the same entry on the computer and a cloud machine is one note; a machine fills only projects it hosts", async (t) => {
  const { desktopHome, machineHome, desktopSync, machineSync, notes, note, tool } = await setup(t);
  const entry = "---\nname: Release checklist\ntype: reference\n---\nSteps.\n";
  await put(path.join(accordFolder(desktopHome), "release.md"), entry);
  // The machine's copy of the same project, and a project none of its members is in.
  await put(path.join(accordFolder(machineHome, "-srv-copies-accord"), "release.md"), entry);
  await put(path.join(accordFolder(machineHome, "-srv-copies-other"), "other.md"), "---\nname: Not hosted here\ntype: reference\n---\nx\n");
  assert.deepEqual((await desktopSync().syncNow()).outcomes, { created: 1 });
  const machine = machineSync();
  assert.deepEqual((await machine.syncNow()).outcomes, { unchanged: 1, refused: 1 });
  assert.equal((await notes()).length, 1);

  // The machine's version of it changes the one note (no one else changed it).
  await put(path.join(accordFolder(machineHome, "-srv-copies-accord"), "release.md"), "---\nname: Release checklist\ntype: reference\n---\nSteps, then tag.\n");
  assert.deepEqual((await machine.syncNow()).outcomes, { updated: 1 });
  const release = await note("Release checklist");
  assert.equal(release.body, "Steps, then tag.");
  assert.match(release.source ?? "", / on Box$/);
  // The machine's member reads it like any project note.
  const read = ok<MemoryNote>(await tool("machine", CHAT_A, drew, APP_MEMORY_READ_TOOL, { noteId: release.id }));
  assert.equal(read.body, "Steps, then tag.");
  // A refused entry is not sent again until it changes (or the app restarts)...
  assert.equal((await machine.syncNow()).sent, 0);
  // ...or its wait is over: a server older than the app may have updated since.
  const later = machineSync({ refusedRetryMs: 0 });
  assert.deepEqual((await later.syncNow()).outcomes, { refused: 1 });
  assert.deepEqual((await later.syncNow()).outcomes, { refused: 1 });
});

test("the server refuses bad entries and too many at once, and keeps a status from a device not updated yet as an article", async (t) => {
  const { desktopLink } = await setup(t);
  const send = (entries: unknown[]) => desktopLink.memory<CliMemorySyncValue>({ action: "cli-sync", entries: entries as never });
  const base = { provider: "claude-code", file: "~/.claude/projects/x/memory/a.md", name: "x/a.md", kind: "status", title: "A status", body: "b", tags: [] };
  const value = ok<CliMemorySyncValue>(await send([base, { ...base, file: "f2", name: "n2", provider: "gemini" }, { ...base, file: "f3", name: "n3", body: " " },
    { ...base, file: "f4", name: "n4", title: "A project's status", projectPath: "/work/accord" }]));
  assert.deepEqual(value.results.map((result) => result.outcome), ["created", "refused", "refused", "created"]);
  const created = ok<MemoryNote>(await desktopLink.memory({ action: "owner-read", noteId: value.results[0].noteId! }));
  assert.deepEqual([created.kind, created.scope, created.unmatchedFolder], ["article", "unmatched", "x"]);
  const project = ok<MemoryNote>(await desktopLink.memory({ action: "owner-read", noteId: value.results[3].noteId! }));
  assert.deepEqual([project.kind, project.scope], ["article", "project"]);
  const tooMany = await send(Array.from({ length: 101 }, () => base));
  assert.equal(tooMany.ok, false);
});

test("a note the User deleted is not made again by another device, nor when the notes move to another server", async (t) => {
  const { desktopHome, machineHome, desktopSync, machineSync, notes, note, desktopLink, hubStorage } = await setup(t);
  const entry = "---\nname: Deploy steps\ntype: reference\n---\nStep one.\n";
  await put(path.join(accordFolder(desktopHome), "deploy.md"), entry);
  await put(path.join(accordFolder(desktopHome), "keep.md"), "---\nname: Kept note\ntype: reference\n---\nStays.\n");
  // The sync names its server: "A", then "B" plays a new server the notes moved to.
  const server = { id: "A" };
  const first = desktopSync({ serverId: async () => server.id });
  assert.deepEqual((await first.syncNow()).outcomes, { created: 2 });
  const deploy = await note("Deploy steps");
  ok(await desktopLink.memory({ action: "delete", noteId: deploy.id }));
  // A machine with the same entry: the deleted note is not made again.
  await put(path.join(accordFolder(machineHome, "-srv-copies-accord"), "deploy.md"), entry);
  assert.deepEqual((await machineSync().syncNow()).outcomes, { deleted: 1 });
  // On "B" this device has sent nothing yet: every entry goes with the note it
  // filled before. A new server holds the moved notes and nothing else: no
  // record of what filled them, and no mark of the note deleted before.
  server.id = "B";
  await hubStorage.sqlExecutor().runSql("delete from member_memory_cli_sources; delete from member_memory_cli_notes; delete from member_memory_deleted;");
  const kept = await note("Kept note");
  assert.deepEqual((await desktopSync({ serverId: async () => server.id }).syncNow()).outcomes, { unchanged: 1, deleted: 1 });
  assert.deepEqual((await notes()).map((item) => item.id), [kept.id]);
  // The computer naming a note this server never had (deleted before the move): not made again.
  const moved = ok<CliMemorySyncValue>(await desktopLink.memory({ action: "cli-sync", entries: [{ provider: "claude-code", file: "~/x/memory/old.md", name: "old.md",
    kind: "article", title: "Deleted before the move", body: "b", tags: [], projectPath: "/work/accord", knownNoteId: "0d0d0d0d-0000-4000-8000-000000000000" }] }));
  assert.equal(moved.results[0].outcome, "deleted");
  assert.equal((await notes()).length, 1);
});

test("a pass sends in pages under the server's limit, stops between pages, and runs once at a time", async (t) => {
  const { desktopHome, desktopSync, desktopLink, notes, counted } = await setup(t);
  const memory = accordFolder(desktopHome);
  // 13 entries of about 15 KB: two requests under 180 KB each.
  for (let index = 0; index < 13; index += 1) {
    await writeFile(path.join(await ensure(memory), `big-${String(index).padStart(2, "0")}.md`), `---\nname: Big ${index}\ntype: reference\n---\n${"line of memory text\n".repeat(790)}`);
  }
  let calls = 0;
  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const access: MemoryServerAccess = { memory: async (request: HubMemoryRequest, cancel?: AbortSignal) => {
    calls += 1;
    if (calls === 1) await gate;
    return counted(desktopLink, "desktop").memory(request, cancel);
  } };
  const sync = desktopSync({ access: () => access, firstLookMs: 3_600_000, intervalMs: 3_600_000 });
  sync.start();
  const pass = sync.syncNow();
  assert.equal(sync.syncNow(), pass, "a second look joins the one under way");
  await until(async () => calls, (value) => value === 1);
  await sync.stop();
  release();
  const stopped = await pass;
  assert.deepEqual([calls, stopped.sent], [1, 0], "nothing more is sent or recorded after the stop");
  // After a restart: everything, in two requests; the page the server took before is not made twice.
  calls = 2;
  const again = await desktopSync({ access: () => access }).syncNow();
  assert.equal(again.sent, 13);
  assert.equal(calls, 4);
  assert.equal((await notes()).length, 13);
});

test("two entries with one title are two notes; an entry filed under a project stays there", async (t) => {
  const { desktopHome, desktopSync, notes, note, desktopLink } = await setup(t);
  const memory = accordFolder(desktopHome);
  await put(path.join(memory, "a.md"), "---\nname: Project status\ntype: reference\n---\nA says this.\n");
  await put(path.join(memory, "b.md"), "---\nname: Project status\ntype: reference\n---\nB says that.\n");
  const sync = desktopSync();
  assert.deepEqual((await sync.syncNow()).outcomes, { created: 2 });
  assert.deepEqual((await notes()).map((item) => item.title).sort(), ["Project status", "Project status (Desktop)"]);
  await put(path.join(memory, "a.md"), "---\nname: Project status\ntype: reference\n---\nA says this, changed.\n");
  assert.deepEqual((await sync.syncNow()).outcomes, { updated: 1 });
  assert.equal((await note("Project status")).body, "A says this, changed.");
  assert.equal((await note("Project status (Desktop)")).body, "B says that.");

  // The project's chats gone, the same entry comes without a project: its note keeps the project.
  const send = (projectPath?: string) => desktopLink.memory<CliMemorySyncValue>({ action: "cli-sync", entries: [{ provider: "codex", file: "~/.codex/memories/MEMORY.md#Group",
    name: "MEMORY.md#Group", kind: "runbook", title: "Group", body: "How.", tags: [], ...(projectPath ? { projectPath } : {}) }] });
  assert.equal(ok<CliMemorySyncValue>(await send("/work/accord")).results[0].outcome, "created");
  assert.equal(ok<CliMemorySyncValue>(await send()).results[0].outcome, "unchanged");
  assert.deepEqual([(await note("Group")).scope, (await note("Group")).projectPath], ["project", "/work/accord"]);
});

test("the server: no phone, no machine without members, and an old status it archived is neither doubled nor brought back until its entry changes", async (t) => {
  const { desktopHome, machineHome, desktopSync, machineSync, memory, clock, tool, notes, note, hubStorage, desktopStorage } = await setup(t);
  const device = (role: HubDevice["role"], machineId?: string): HubDevice => ({ deviceId: `device-${role}-${machineId ?? ""}`, publicKeyDerBase64: "", role, name: "X", addedAt: "", ...(machineId ? { machineId } : {}) });
  const entry = { provider: "claude-code", file: "f.md", name: "f.md", kind: "article", title: "From nowhere", body: "b", tags: [] };
  const phone = await memory.handle(device("phone"), { action: "cli-sync", entries: [entry] });
  assert.equal(!phone.ok && phone.error.code, "access_denied");
  const idle = ok<CliMemorySyncValue>(await memory.handle(device("machine", "idle"), { action: "cli-sync", entries: [entry] }));
  assert.deepEqual([idle.results[0].outcome, idle.results[0].reason], ["refused", "This machine hosts no member in any chat."]);
  const box = ok<CliMemorySyncValue>(await memory.handle(device("machine", "box"), { action: "cli-sync", entries: [entry, { ...entry, file: "g.md", name: "g.md", projectPath: "/work/other" }] }));
  assert.deepEqual(box.results.map((result) => result.outcome), ["created", "refused"], "a global note while it hosts a member; not a project it hosts none of");

  const status = "---\nname: Release status\ndescription: branch x, merged\ntype: project\n---\nOpen: QA.\n";
  await put(path.join(accordFolder(desktopHome), "release.md"), status);
  const desktop = desktopSync();
  assert.deepEqual((await desktop.syncNow()).outcomes, { created: 1 });
  // Made a status before 2026-12-03, as the app did then (its record of what
  // it sent says so too); the server archives every one.
  const old = await note("Release status");
  await hubStorage.sqlExecutor().runSql(`update member_memory_notes set kind = 'status' where id = '${old.id}'; update member_memory_cli_sources set content_hash = 'sent-as-status';`);
  clock.now = new Date(clock.now.getTime() + 11 * 60_000);
  ok(await tool("desktop", CHAT_A, taylor, APP_MEMORY_SEARCH_TOOL, { query: "release" }));
  assert.ok((await notes()).every((item) => item.title !== "Release status"), "archived");
  // The updated app sends it again as an article, saying the same: it stays an archived status.
  await desktop.stop();
  await desktopStorage.sqlExecutor().runSql("update cli_memory_sync_state set entry_hash = 'sent-as-status';");
  assert.deepEqual((await desktopSync().syncNow()).outcomes, { unchanged: 1 });
  // The machine's first send of the same entry: one note, still archived.
  await put(path.join(accordFolder(machineHome, "-srv-copies-accord"), "release.md"), status);
  const machine = machineSync();
  assert.deepEqual((await machine.syncNow()).outcomes, { unchanged: 1 });
  const kept = ok<MemoryNote>(await tool("desktop", CHAT_A, taylor, APP_MEMORY_READ_TOOL, { noteId: old.id }));
  assert.deepEqual([kept.kind, Boolean(kept.archivedAt)], ["status", true]);
  // A later change of the entry brings it back, as an article.
  await put(path.join(accordFolder(machineHome, "-srv-copies-accord"), "release.md"), status.replace("Open: QA.", "Open: QA and release."));
  assert.deepEqual((await machine.syncNow()).outcomes, { updated: 1 });
  const back = await note("Release status");
  assert.deepEqual([back.id, back.kind, back.archivedAt], [old.id, "article", undefined]);
});

test("a note a member archived is not made again when another device sends its entry", async (t) => {
  const { desktopHome, machineHome, desktopSync, machineSync, notes, note, tool } = await setup(t);
  const entry = "---\nname: Old workaround\ntype: reference\n---\nNo longer needed.\n";
  await put(path.join(accordFolder(desktopHome), "old.md"), entry);
  assert.deepEqual((await desktopSync().syncNow()).outcomes, { created: 1 });
  ok(await tool("desktop", CHAT_A, taylor, APP_MEMORY_ARCHIVE_TOOL, { noteId: (await note("Old workaround")).id }));
  await put(path.join(accordFolder(machineHome, "-srv-copies-accord"), "old.md"), entry);
  assert.deepEqual((await machineSync().syncNow()).outcomes, { kept: 1 });
  assert.equal((await notes()).length, 0);
});

test("a copy a member archived stays archived when its own device sends its entry again, unchanged, changed, or after a restart", async (t) => {
  const { desktopHome, desktopSync, notes, note, tool, desktopLink } = await setup(t);
  // As @statuses archived the copies of Claude Code's memory on the User's
  // server (2026-12-03): the next passes must not undo that.
  const file = path.join(accordFolder(desktopHome), "preview.md");
  const entry = "---\nname: File preview panel\ntype: project\n---\nOn origin/beta, not released.\n";
  await put(file, entry);
  const sync = desktopSync();
  assert.deepEqual((await sync.syncNow()).outcomes, { created: 1 });
  const copy = await note("File preview panel");
  ok(await tool("desktop", CHAT_A, taylor, APP_MEMORY_ARCHIVE_TOOL, { noteId: copy.id }));
  const archived = async () => {
    assert.equal((await notes()).length, 0, "no new copy beside it");
    const now = ok<MemoryNote>(await desktopLink.memory({ action: "owner-read", noteId: copy.id }));
    assert.ok(now.archivedAt, JSON.stringify(now));
    assert.equal(now.body, "On origin/beta, not released.", "as it was archived");
  };
  assert.equal((await sync.syncNow()).sent, 0, "unchanged: not even sent");
  await archived();
  await put(file, entry.replace("not released.", "released in 1.11.4-beta.2."));
  assert.deepEqual((await sync.syncNow()).outcomes, { kept: 1 });
  await archived();
  await sync.stop();
  await put(file, entry.replace("not released.", "released in 1.11.5."));
  assert.deepEqual((await desktopSync().syncNow()).outcomes, { kept: 1 });
  await archived();
});

test("a member's list and picks leave out the copies of its own CLI's memory on its device, and only those", async (t) => {
  const { desktopHome, machineHome, desktopSync, machineSync, desktopLink, machineLink, tool } = await setup(t);
  // Claude Code loads its index by itself; a topic file only when it looks.
  await put(path.join(accordFolder(desktopHome), "MEMORY.md"),
    "- [Reply in Russian](reply.md) — short\n- [Deploy steps](deploy.md) — how\n- [Gone](gone.md) — deleted since\n");
  await put(path.join(accordFolder(desktopHome), "reply.md"), "---\nname: Reply in Russian\ntype: feedback\n---\nShort.\n");
  // A file the index does not link, and one deleted after it was copied: not what Claude Code has.
  await put(path.join(accordFolder(desktopHome), "loose.md"), "---\nname: Loose decision\ntype: project\n---\nNot in the index.\n");
  await put(path.join(accordFolder(desktopHome), "gone.md"), "---\nname: Gone decision\ntype: project\n---\nDeleted since.\n");
  // A member's note of the title one of its files has: the entry follows it, and it stays the member's.
  ok(await tool("desktop", CHAT_A, taylor, APP_MEMORY_WRITE_TOOL, { kind: "article", title: "Deploy steps", body: "The member's steps.", scope: "project" }));
  await put(path.join(accordFolder(desktopHome), "deploy.md"), "---\nname: Deploy steps\ntype: reference\n---\nClaude's steps.\n");
  await put(path.join(accordFolder(desktopHome, "-Users-x-mctb"), "laptop.md"), "---\nname: Private laptop\ntype: user\n---\nPrivate.\n");
  await put(path.join(desktopHome, ".codex", "memories", "memory_summary.md"), "v1\n\n## User Profile\n\nExact.\n");
  await put(path.join(accordFolder(machineHome, "-srv-copies-accord"), "box.md"), "---\nname: Box recipe\ntype: reference\n---\nOn the box.\n");
  await put(path.join(accordFolder(machineHome, "-srv-copies-accord"), "MEMORY.md"), "- [Box recipe](box.md) — on the box\n");
  const desktop = desktopSync();
  const machine = machineSync();
  await desktop.syncNow();
  await machine.syncNow();
  await rm(path.join(accordFolder(desktopHome), "gone.md"));
  // Named as the copies name their files: the files the index links in
  // Claude Code's folder of the working folder's repository, Codex's summary.
  const claudePlaces = await desktop.ownMemoryPlaces("claude-code", "/work/accord");
  assert.deepEqual(claudePlaces, ["~/.claude/projects/-work-accord/memory/reply.md", "~/.claude/projects/-work-accord/memory/deploy.md"]);
  assert.deepEqual(await desktop.ownMemoryPlaces("codex", "/work/accord"), ["~/.codex/memories/memory_summary.md"]);
  const listed = async (link: ServerChatLink, member: ChatParticipant, places: string[]) =>
    (await memoryIndex(link, { conversationId: CHAT_A, participantId: member.id }, undefined, false, places)).text;
  const all = await listed(desktopLink, taylor, []);
  for (const title of ["Reply in Russian", "Codex memory summary", "Box recipe"]) assert.match(all, new RegExp(title));
  assert.doesNotMatch(all, /Private laptop/, "unmatched folder imports are hidden from members");
  // The list says it leaves them out only when it does.
  assert.match(all, /^Every note you can see, one per line \(\[kind\] title \(scope · id\)\):$/m);
  const claude = await listed(desktopLink, taylor, claudePlaces);
  assert.doesNotMatch(claude, /Reply in Russian/);
  assert.doesNotMatch(claude, /Private laptop/);
  for (const title of ["Loose decision", "Gone", "Deploy steps"]) assert.match(claude, new RegExp(`\\] ${title} \\(`));
  assert.match(claude, /^Every note you can see, one per line \(\[kind\] title \(scope · id\)\); the copies of your CLI's own memory, which it has already, are left out:$/m);
  for (const title of ["Codex memory summary", "Box recipe"]) assert.match(claude, new RegExp(title));
  const codex = await listed(desktopLink, taylor, await desktop.ownMemoryPlaces("codex", "/work/accord"));
  assert.doesNotMatch(codex, /Codex memory summary/);
  assert.match(codex, /Reply in Russian/);
  // The same place named from another device is that device's own memory:
  // the machine's member keeps the computer's copies, and leaves out its own.
  const onMachine = await listed(machineLink, drew, await machine.ownMemoryPlaces("claude-code", "/srv/copies/accord"));
  assert.match(onMachine, /Reply in Russian/);
  assert.doesNotMatch(onMachine, /Box recipe/);
});

test("an unmatched note moved into a project (by owner or after promotion by a member) stays there and is never moved back, copied, or overwritten", async (t) => {
  const { desktopHome, machineHome, desktopSync, machineSync, desktopLink, notes, note, hubStorage } = await setup(t);
  // A folder of no project the app knows: isolated as unmatched.
  const entry = "---\nname: Playground deploy recipe\ntype: reference\n---\nBuild, then deploy.\n";
  const playground = (home: string) => path.join(home, ".claude", "projects", "-Users-x-mctb-all-apps-playground", "memory", "recipe.md");
  await put(playground(desktopHome), entry);
  const server = { id: "A" };
  assert.deepEqual((await desktopSync({ serverId: async () => server.id }).syncNow()).outcomes, { created: 1 });
  const recipe = await note("Playground deploy recipe");
  assert.equal(recipe.scope, "unmatched");
  // The owner assigns it to the project in Settings → Memory.
  const moved = ok<MemoryNote>(await desktopLink.memory({ action: "owner-set-scope", noteId: recipe.id, scope: "project", projectPath: "/work/accord" }));
  assert.deepEqual([moved.scope, moved.projectPath, moved.updatedBy], ["project", "/work/accord", "owner"]);
  const only = async () => {
    const all = (await notes()).filter((item) => item.title.startsWith("Playground deploy recipe"));
    assert.deepEqual(all.map((item) => [item.id, item.scope, item.projectPath, item.version]), [[recipe.id, "project", "/work/accord", moved.version]], "one note, where the owner put it");
    assert.equal((await note("Playground deploy recipe")).body, "Build, then deploy.");
  };
  // The CLI's file changes: the note stays as the owner left it.
  await put(playground(desktopHome), entry.replace("Build, then deploy.", "Build, test, then deploy."));
  assert.deepEqual((await desktopSync({ serverId: async () => server.id }).syncNow()).outcomes, { kept: 1 });
  await only();
  // Another device with the same entry (as it was first): no unmatched copy.
  await put(playground(machineHome), entry);
  assert.deepEqual((await machineSync().syncNow()).outcomes, { kept: 1 });
  await only();
  // A new server the notes moved to (no record of what filled them): the
  // computer names the note it filled before; still no copy.
  server.id = "B";
  await hubStorage.sqlExecutor().runSql("delete from member_memory_cli_sources; delete from member_memory_cli_notes;");
  assert.deepEqual((await desktopSync({ serverId: async () => server.id }).syncNow()).outcomes, { kept: 1 });
  await only();
  // A restart: nothing to send.
  assert.equal((await desktopSync({ serverId: async () => server.id }).syncNow()).sent, 0);
});

for (const serverMove of [false, true]) test(`a Claude folder inside a project files under it: notes synced as unmatched move there and take their new title, unless a member or owner changed them${serverMove ? " (after the notes moved to another server)" : ""}`, async (t) => {
  const { desktopHome, machineHome, desktopSync, machineSync, desktopLink, tool, notes, note, hubStorage, hubLog } = await setup(t);
  const server = { id: "A" };
  // The User's mctb playground: a repository inside a project's folder, its
  // index linking each file by its own name.
  const folder = (home: string, name: string) => path.join(home, ".claude", "projects", name, "memory");
  const playground = folder(desktopHome, "-work-accord-apps-playground");
  const plan = "---\nname: feedback_plan_first\ndescription: User wants a plan before code changes\ntype: feedback\n---\nPlan first.\n";
  const profile = "---\nname: User profile and interests\ndescription: Who the user is\ntype: user\n---\nDeveloper.\n";
  const edited = "---\nname: Edited one\ntype: reference\n---\nAs the CLI wrote it.\n";
  await put(path.join(playground, "plan.md"), plan);
  await put(path.join(playground, "profile.md"), profile);
  await put(path.join(playground, "edited.md"), edited);
  await put(path.join(playground, "MEMORY.md"), "- [plan.md](plan.md) — Old hook\n- [profile.md](profile.md)\n- [edited.md](edited.md)\n");
  // Before the folder is found on disk: isolated as unmatched.
  const before = desktopSync({ serverId: async () => server.id, folders: new ProjectFolders(async () => undefined, Date.now, async () => []) });
  assert.deepEqual((await before.syncNow()).outcomes, { created: 3 });
  await before.stop();
  const oldPlan = await note("Old hook");
  assert.equal(oldPlan.scope, "unmatched");
  // Owner promotes one to global and a member changes it: theirs from then on.
  const old = await note("Edited one");
  const promoted = ok<MemoryNote>(await desktopLink.memory({ action: "owner-set-scope", noteId: old.id, scope: "global" }));
  const changed = ok<MemoryNote>(await tool("desktop", CHAT_C, taylor, APP_MEMORY_WRITE_TOOL, { noteId: promoted.id, baseVersion: promoted.version, body: "Taylor's version." }));
  assert.equal(changed.scope, "global");

  // Now: the folder is on disk inside /work/accord, and the index's hook
  // for plan.md changed.
  const disk: Record<string, string[]> = { "/work/accord": ["apps"], "/work/accord/apps": ["playground"], "/srv/copies/accord": ["apps"], "/srv/copies/accord/apps": ["playground"] };
  const onDisk = () => new ProjectFolders(async () => undefined, Date.now, async (dir) => disk[dir] ?? []);
  await put(path.join(playground, "MEMORY.md"), "- [plan.md](plan.md) — Present a plan before making code changes\n- [profile.md](profile.md)\n- [edited.md](edited.md)\n");
  if (serverMove) {
    // A new server the notes moved to, with no record of what filled them:
    // the computer names the note each entry filled before.
    server.id = "B";
    await hubStorage.sqlExecutor().runSql("delete from member_memory_cli_sources; delete from member_memory_cli_notes;");
  }
  const after = desktopSync({ serverId: async () => server.id, folders: onDisk() });
  assert.deepEqual((await after.syncNow()).outcomes, { updated: 2, kept: 1 });
  const moved = await note("Present a plan before making code changes");
  assert.deepEqual([moved.id, moved.scope, moved.projectPath, moved.version], [oldPlan.id, "project", "/work/accord", 2], "the same note, moved and retitled");
  assert.deepEqual([(await note("User profile and interests")).scope, (await note("User profile and interests")).projectPath], ["project", "/work/accord"]);
  const kept = await note("Edited one");
  assert.deepEqual([kept.id, kept.scope, kept.body, kept.updatedBy], [old.id, "global", "Taylor's version.", "taylor"], "a member's change stays as it is");
  const notApplied = hubLog.filter((item) => item.event === "hub.memory.cli-entry-not-applied" && item.payload.noteId === old.id);
  assert.match(String(notApplied.at(-1)?.payload.reason), /^@taylor changed this note since/);
  assert.equal((await notes()).length, 3, "no copies");
  // Only the project's chats see them now.
  const titles = async (conversationId: string) => ok<MemorySearchValue>(await tool("desktop", conversationId, taylor, APP_MEMORY_SEARCH_TOOL, { tags: ["cli-memory"] }))
    .notes.map((item) => item.title).sort();
  assert.deepEqual(await titles(CHAT_A), ["Edited one", "Present a plan before making code changes", "User profile and interests"]);
  assert.deepEqual(await titles(CHAT_C), ["Edited one"]);
  // A look at the disk that fails (not answering): its entries stay where
  // they were found, not sent again as of no project.
  const failing = { on: false };
  const flaky = new ProjectFolders(async () => undefined, Date.now, async (dir) => {
    if (failing.on) throw Object.assign(new Error("EIO: i/o error"), { code: "EIO" });
    return disk[dir] ?? [];
  });
  const running = desktopSync({ serverId: async () => server.id, folders: flaky });
  assert.equal((await running.syncNow()).sent, 0);
  failing.on = true;
  running.projectsChanged();
  assert.equal((await running.syncNow()).sent, 0);
  await running.stop();
  // A look failing from the start (nothing found before): the folder's new
  // entry is held back, never sent as of no project; sent once it answers.
  await put(path.join(playground, "later.md"), "---\nname: Later one\ntype: reference\n---\nLater.\n");
  const cold = desktopSync({ serverId: async () => server.id, folders: flaky });
  assert.equal((await cold.syncNow()).sent, 0);
  failing.on = false;
  cold.projectsChanged();
  assert.deepEqual((await cold.syncNow()).outcomes, { created: 1 });
  assert.equal((await note("Later one")).projectPath, "/work/accord");
  await cold.stop();
  await unlink(path.join(playground, "later.md"));
  // A restart sends nothing.
  await after.stop();
  assert.equal((await desktopSync({ serverId: async () => server.id, folders: onDisk() }).syncNow()).sent, 0);
  // The folder deleted from disk: sent as of no project, but its notes stay
  // in the project (never wider), and no copy is made.
  for (const key of Object.keys(disk)) delete disk[key];
  assert.deepEqual((await desktopSync({ serverId: async () => server.id, folders: onDisk() }).syncNow()).outcomes, { unchanged: 2, kept: 1 });
  assert.deepEqual([(await note("User profile and interests")).scope, (await note("Present a plan before making code changes")).projectPath], ["project", "/work/accord"]);
  assert.equal((await notes()).length, 4);

  // A cloud machine with its copy of the project and the same memory files
  // there: the same notes, not copies of them.
  Object.assign(disk, { "/srv/copies/accord": ["apps"], "/srv/copies/accord/apps": ["playground"] });
  const copy = folder(machineHome, "-srv-copies-accord-apps-playground");
  await put(path.join(copy, "plan.md"), plan);
  await put(path.join(copy, "profile.md"), profile);
  await put(path.join(copy, "MEMORY.md"), "- [plan.md](plan.md) — Present a plan before making code changes\n- [profile.md](profile.md)\n");
  assert.deepEqual((await machineSync({ folders: onDisk() }).syncNow()).outcomes, { unchanged: 2 });
  assert.equal((await notes()).length, 4);
});

test("an entry's note never moves wider, two devices' notes of one title keep the device's name, and a machine follows an owner's move", async (t) => {
  const { desktopHome, machineHome, desktopSync, machineSync, desktopLink, notes, note, hubStorage } = await setup(t);
  const memoryOf = (home: string, name: string) => path.join(home, ".claude", "projects", name, "memory", "plan.md");
  const disk: Record<string, string[]> = { "/work": ["accord"], "/work/accord": ["apps"], "/work/accord/apps": ["playground"], "/srv/copies/accord": ["apps"], "/srv/copies/accord/apps": ["playground"] };
  const onDisk = () => new ProjectFolders(async () => undefined, Date.now, async (dir) => disk[dir] ?? []);
  const notOnDisk = () => new ProjectFolders(async () => undefined, Date.now, async () => []);
  // The computer and the machine each keep a playground memory of one title
  // and different text; before discovery, each starts unmatched in its own folder.
  await put(memoryOf(desktopHome, "-work-accord-apps-playground"), "---\nname: Plan first\ntype: feedback\n---\nOn the computer.\n");
  await put(memoryOf(machineHome, "-srv-copies-accord-apps-playground"), "---\nname: Plan first\ntype: feedback\n---\nOn the machine.\n");
  // And one of no project on the machine only.
  await put(path.join(machineHome, ".claude", "projects", "-srv-elsewhere", "memory", "deploy.md"), "---\nname: Deploy steps\ntype: reference\n---\nBuild, ship.\n");
  assert.deepEqual((await desktopSync({ folders: notOnDisk() }).syncNow()).outcomes, { created: 1 });
  assert.deepEqual((await machineSync({ folders: notOnDisk() }).syncNow()).outcomes, { created: 2 });
  assert.equal((await notes()).filter((item) => item.scope === "unmatched").length, 3);
  // Now both are found in /work/accord: both notes move there, the
  // machine's taking its device name when meeting the computer's title.
  assert.deepEqual((await desktopSync({ folders: onDisk() }).syncNow()).outcomes, { updated: 1 });
  assert.deepEqual((await machineSync({ folders: onDisk() }).syncNow()).outcomes, { updated: 1 });
  const placeOf = async (title: string) => { const found = await note(title); return [found.scope, found.projectPath, found.body]; };
  assert.deepEqual(await placeOf("Plan first"), ["project", "/work/accord", "On the computer."]);
  assert.deepEqual(await placeOf("Plan first (Box)"), ["project", "/work/accord", "On the machine."]);

  // A folder of projects holding /work/accord is also a project; /work/accord's
  // last chat goes away: the note stays in /work/accord, not in /work's chats.
  const withWork = (paths: string[]) => async () => projectsOfChats(paths);
  assert.equal((await desktopSync({ folders: onDisk(), projects: withWork(["/work", "/work/accord"]) }).syncNow()).sent, 0);
  const shallower = await desktopSync({ folders: onDisk(), projects: withWork(["/work"]) }).syncNow();
  assert.equal(shallower.sent, 1);
  assert.deepEqual(await placeOf("Plan first"), ["project", "/work/accord", "On the computer."]);

  // The owner moves the machine's unmatched note into a project the machine
  // hosts no member of; after the notes move to another server the machine
  // names it (knownNoteId): it follows the owner's move, no copy is made.
  const deploy = await note("Deploy steps");
  const moved = ok<MemoryNote>(await desktopLink.memory({ action: "owner-set-scope", noteId: deploy.id, scope: "project", projectPath: "/work/other" }));
  assert.equal(moved.projectPath, "/work/other");
  await hubStorage.sqlExecutor().runSql("delete from member_memory_cli_sources; delete from member_memory_cli_notes;");
  assert.deepEqual((await machineSync({ folders: onDisk(), serverId: async () => "B" }).syncNow()).outcomes, { unchanged: 1, kept: 1 });
  assert.deepEqual(await placeOf("Deploy steps"), ["project", "/work/other", "Build, ship."]);
  assert.deepEqual(await placeOf("Plan first (Box)"), ["project", "/work/accord", "On the machine."]);
  assert.equal((await notes()).length, 3);
});

test("a note filed elsewhere: one note for one entry, one device's titles are not told apart by its name, a stale id takes over nothing, a project's note stays in it", async (t) => {
  const { desktopHome, machineHome, desktopSync, machineSync, notes, note, desktopLink, machineLink } = await setup(t);
  const disk: Record<string, string[]> = { "/work/accord": ["apps"], "/work/accord/apps": ["playground"], "/srv/copies/accord": ["apps"], "/srv/copies/accord/apps": ["playground"] };
  const onDisk = () => new ProjectFolders(async () => undefined, Date.now, async (dir) => disk[dir] ?? []);
  const notOnDisk = () => new ProjectFolders(async () => undefined, Date.now, async () => []);
  // One memory on the computer and the machine, the machine's saying
  // something else at first: filed apart as unmatched in their own folders.
  const same = "---\nname: Plan first\ntype: feedback\n---\nPlan, then code.\n";
  const machinePlan = path.join(machineHome, ".claude", "projects", "-srv-copies-accord-apps-playground", "memory", "plan.md");
  await put(path.join(desktopHome, ".claude", "projects", "-work-accord-apps-playground", "memory", "plan.md"), same);
  await put(machinePlan, same.replace("then code", "then test"));
  await desktopSync({ folders: notOnDisk() }).syncNow();
  await machineSync({ folders: notOnDisk() }).syncNow();
  // Both found in /work/accord now, the machine looking first: the second
  // device to arrive takes its device name.
  await put(machinePlan, same.replace("then test", "then test well"));
  assert.deepEqual((await machineSync({ folders: onDisk() }).syncNow()).outcomes, { updated: 1 });
  assert.deepEqual((await desktopSync({ folders: onDisk() }).syncNow()).outcomes, { updated: 1 });
  const live = (await notes()).filter((item) => !item.archivedAt).map((item) => [item.title, item.projectPath]).sort();
  assert.deepEqual(live, [["Plan first", "/work/accord"], ["Plan first (Desktop)", "/work/accord"]].sort());

  // Two of one device's entries whose titles meet: not told apart by the
  // device's name (it wrote both); the second is refused, as before.
  const twin = (name: string, title: string) => ({
    provider: "claude-code" as const, file: `~/.claude/projects/-work-accord/memory/${name}`, name, kind: "article" as const, title, body: `${name} text.`, tags: [], projectPath: "/work/accord"
  });
  await desktopLink.memory({ action: "cli-sync", entries: [twin("one.md", "Twin one"), twin("two.md", "Twin two")] });
  const met = ok<CliMemorySyncValue>(await desktopLink.memory({ action: "cli-sync", entries: [twin("two.md", "Twin one")] }));
  assert.equal(met.results[0].outcome, "refused");
  assert.ok(!(await notes()).some((item) => item.title.startsWith("Twin one (")));

  // A note id from a stale record, of a note another device's entry fills
  // here now, in another place: not taken over.
  const entry = (name: string, body: string, extra: Record<string, unknown> = {}) => ({
    provider: "claude-code" as const, file: `~/.claude/projects/-work-accord/memory/${name}`, name, kind: "article" as const, title: `Entry ${name}`, body, tags: [], ...extra
  });
  const first = ok<CliMemorySyncValue>(await machineLink.memory({ action: "cli-sync", entries: [entry("a.md", "A's text.", { projectPath: "/work/accord" })] }));
  const other = ok<CliMemorySyncValue>(await desktopLink.memory({ action: "cli-sync", entries: [entry("b.md", "B's text.", { knownNoteId: first.results[0].noteId })] }));
  assert.notEqual(other.results[0].noteId, first.results[0].noteId);
  assert.equal((await note("Entry a.md")).body, "A's text.");
  // This device's own note under its old name (global before its folder was
  // found in a project): taken up and moved, whatever the server tracks.
  const mine = ok<CliMemorySyncValue>(await desktopLink.memory({ action: "cli-sync", entries: [entry("c.md", "C's text.", { name: "-work-accord-apps-x/c.md" })] }));
  const movedMine = ok<CliMemorySyncValue>(await desktopLink.memory({ action: "cli-sync", entries: [{ ...entry("c.md", "C's text.", { name: "apps-x/c.md", projectPath: "/work/accord", knownNoteId: mine.results[0].noteId }), file: "~/other-home/.claude/projects/-work-accord-apps-x/memory/c.md" }] }));
  assert.deepEqual([movedMine.results[0].outcome, movedMine.results[0].noteId], ["updated", mine.results[0].noteId]);
  assert.equal((await note("Entry c.md")).projectPath, "/work/accord");

  // A project's note whose last chat goes away: sent as of no project, it
  // stays in its project.
  await put(path.join(desktopHome, ".claude", "projects", "-work-accord", "memory", "cloud.md"), "---\nname: Cloud runs\ndescription: branch feature/cloud, merged\ntype: project\n---\nOpen: review.\n");
  await desktopSync({ folders: onDisk() }).syncNow();
  assert.equal((await note("Cloud runs")).kind, "article");
  await desktopSync({ folders: onDisk(), projects: async () => projectsOfChats(["/work/other"]) }).syncNow();
  const cloud = await note("Cloud runs");
  assert.deepEqual([cloud.kind, cloud.scope, cloud.projectPath], ["article", "project", "/work/accord"]);
});

test("a cloud machine cannot take up a note of a place it hosts no member of by naming its id", async (t) => {
  const { desktopHome, desktopSync, note, notes, machineLink } = await setup(t);
  // A note of /work/other, whose only chat has no member on the machine.
  await put(path.join(accordFolder(desktopHome, "-work-other"), "secret-plan.md"), "---\nname: Other project plan\ntype: reference\n---\nOnly for the other project.\n");
  assert.deepEqual((await desktopSync().syncNow()).outcomes, { created: 1 });
  const other = await note("Other project plan");
  assert.deepEqual([other.scope, other.projectPath], ["project", "/work/other"]);
  // The machine names it as the note its entry filled before, filing the
  // entry under a project it does host.
  const result = ok<CliMemorySyncValue>(await machineLink.memory({ action: "cli-sync", entries: [{
    provider: "claude-code", file: "~/.claude/projects/-srv-copies-accord/memory/x.md", name: "x.md", kind: "article",
    title: "Taken over", body: "Overwritten.", tags: [], projectPath: "/work/accord", knownNoteId: other.id
  }] }));
  assert.notEqual(result.results[0].noteId, other.id);
  const after = await note("Other project plan");
  assert.deepEqual([after.version, after.scope, after.projectPath, after.body], [1, "project", "/work/other", "Only for the other project."]);
  assert.equal((await notes()).length, 2);
});

test("the CLIs' own memory is only read: every file and folder is byte-identical and untouched after syncing", async (t) => {
  const { desktopHome, machineHome, desktopSync, machineSync, tool, note, desktopLink } = await setup(t);
  const claude = accordFolder(desktopHome);
  await put(path.join(claude, "MEMORY.md"), "- [Reply in Russian](reply.md) — short\n- [Gone](gone.md) — x\n");
  await put(path.join(claude, "reply.md"), "---\nname: reply\ndescription: The User writes Russian.\nmetadata:\n  type: feedback\n---\nShort replies.\nDB_PASSWORD=hunter22\n");
  await put(path.join(claude, "gone.md"), "---\nname: Gone\ntype: reference\n---\nTo be deleted on the server.\n");
  await put(path.join(claude, "edited.md"), "---\nname: Edited on the server\ntype: reference\n---\nv1\n");
  await put(path.join(desktopHome, "outside.md"), "---\nname: Outside\ntype: reference\n---\nnot in the store\n");
  await symlink(path.join(desktopHome, "outside.md"), path.join(claude, "link.md"));
  await put(path.join(desktopHome, ".claude", "projects", "-Users-x-other", "memory", "global.md"), "---\nname: Global one\ntype: user\n---\nAbout the User.\n");
  await put(path.join(desktopHome, ".claude", "projects", "-work-accord", "session.jsonl"), "{\"not\":\"memory\"}\n");
  const codex = path.join(desktopHome, ".codex", "memories");
  await put(path.join(codex, "MEMORY.md"), "# Task Group: Accord QA\nscope: qa\napplies_to: cwd=/work/accord; reuse_rule=x\n");
  await put(path.join(codex, "memory_summary.md"), "v1\n\n## User Profile\n\nExact.\n");
  await put(path.join(codex, "raw_memories.md"), "# Raw Memories\n");
  await put(path.join(codex, "rollout_summaries", "one.md"), "summary\n");
  await put(path.join(codex, ".git", "HEAD"), "ref: refs/heads/main\n");
  await put(path.join(accordFolder(machineHome, "-srv-copies-accord"), "reply.md"), "---\nname: reply\ndescription: The User writes Russian.\nmetadata:\n  type: feedback\n---\nShort replies.\nDB_PASSWORD=hunter22\n");
  await put(path.join(accordFolder(machineHome, "-srv-copies-accord"), "machine.md"), "---\nname: Machine only\ntype: reference\n---\nhere\n");
  // Writes made before the look settle (folder times included).
  await new Promise((resolve) => setTimeout(resolve, 50));
  const before = [await snapshot(desktopHome), await snapshot(machineHome)];

  // Everything the sync does: first sends, changes on the server (a
  // member's edit, the User's delete), a restart, a new server, the machine.
  const server = { id: "A" };
  assert.deepEqual((await desktopSync({ serverId: async () => server.id }).syncNow()).outcomes, { created: 6 });
  const edited = await note("Edited on the server");
  ok(await tool("desktop", CHAT_A, taylor, APP_MEMORY_WRITE_TOOL, { noteId: edited.id, baseVersion: edited.version, body: "Changed by taylor." }));
  ok(await desktopLink.memory({ action: "delete", noteId: (await note("Gone")).id }));
  assert.equal((await desktopSync({ serverId: async () => server.id }).syncNow()).sent, 0);
  server.id = "B";
  assert.equal((await desktopSync({ serverId: async () => server.id }).syncNow()).sent, 6);
  const machine = machineSync();
  await machine.syncNow();
  await machine.syncNow();

  assert.deepEqual([await snapshot(desktopHome), await snapshot(machineHome)], before, "the stores are exactly as they were");
});

/** Every file, folder and link under a folder: what it holds and when it
 *  last changed (any write, move, delete, new file or change of mode shows). */
async function snapshot(root: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  const walk = async (dir: string): Promise<void> => {
    for (const name of (await readdir(dir)).sort()) {
      const file = path.join(dir, name);
      const info = await lstat(file);
      const key = path.relative(root, file);
      const marks = `${info.mode}:${info.size}:${info.mtimeMs}:${info.ctimeMs}`;
      if (info.isSymbolicLink()) out[key] = `link ${await readlink(file)} ${marks}`;
      else if (info.isDirectory()) {
        out[key] = `dir ${marks}`;
        await walk(file);
      } else out[key] = `file ${createHash("sha256").update(await readFile(file)).digest("hex")} ${marks}`;
    }
  };
  await walk(root);
  return out;
}

async function ensure(dir: string): Promise<string> {
  await mkdir(dir, { recursive: true });
  return dir;
}

test("server startup migrates legacy untouched global CLI imports to unmatched while keeping member edits and Codex summary global", async (t) => {
  const { hubStorage, desktopLink, desktopHome, desktopSync, tool } = await setup(t);
  // Ensure hub memory and CLI-sync tables exist before seeding legacy rows.
  ok(await desktopLink.memory({ action: "list" }));
  ok(await desktopLink.memory({ action: "cli-sync", entries: [] }));
  const now = "2026-11-27T10:00:00.000Z";
  // Seed legacy pre-2026-12-04 rows directly in SQLite:
  // 1) untouched Claude Code global import -> must migrate to unmatched
  // 2) member-edited Claude Code global import -> must stay global
  // 3) untouched Codex task group with cwd -> must migrate to unmatched
  // 4) untouched Codex memory_summary -> must stay global
  await hubStorage.sqlExecutor().runSql(`
    insert into member_memory_notes(id, kind, title, title_key, tags_json, scope, scope_key, source, author, updated_by, version, created_at, updated_at, awaiting_repository, change_seq, body, search_text) values
      ('11111111-1111-4111-8111-000000000001', 'article', 'Legacy Acme note', 'legacy acme note', '["cli-memory","claude-code"]', 'global', '', 'Claude Code memory: ~/.claude/projects/-Users-x-billing-api/memory/acme.md on Mac', 'claude-code-memory', 'claude-code-memory', 1, '${now}', '${now}', 0, 1, 'Internal Acme detail.', 'legacy acme note internal acme detail'),
      ('11111111-1111-4111-8111-000000000002', 'article', 'Edited legacy note', 'edited legacy note', '["cli-memory","claude-code"]', 'global', '', 'Claude Code memory: ~/.claude/projects/-Users-x-billing-api/memory/edited.md on Mac', 'claude-code-memory', 'taylor', 2, '${now}', '${now}', 0, 2, 'Taylor kept this global.', 'edited legacy note taylor kept this global'),
      ('11111111-1111-4111-8111-000000000003', 'runbook', 'Legacy Codex cwd group', 'legacy codex cwd group', '["cli-memory","codex"]', 'global', '', 'Codex memory: ~/.codex/memories/MEMORY.md#Legacy on Mac', 'codex-memory', 'codex-memory', 1, '${now}', '${now}', 0, 3, '# Task Group: Legacy\napplies_to: cwd=/Users/x/other-repo\nSteps.', 'legacy codex cwd group steps'),
      ('11111111-1111-4111-8111-000000000004', 'article', 'Codex summary', 'codex summary', '["cli-memory","codex","preference"]', 'global', '', 'Codex memory: ~/.codex/memories/memory_summary.md on Mac', 'codex-memory', 'codex-memory', 1, '${now}', '${now}', 0, 4, 'User prefers concise replies.', 'codex summary user prefers concise replies');
    insert into member_memory_cli_notes(note_id, identity_key, synced_version) values
      ('11111111-1111-4111-8111-000000000001', 'id-1', 1),
      ('11111111-1111-4111-8111-000000000002', 'id-2', 1),
      ('11111111-1111-4111-8111-000000000003', 'id-3', 1),
      ('11111111-1111-4111-8111-000000000004', 'id-4', 1);
  `);
  // Restart HubMemory on the same storage to trigger init() migration.
  const migratedEvents: Array<{ event: string; payload: Record<string, unknown> }> = [];
  const freshHub = new HubMemory(hubStorage, (event, payload) => migratedEvents.push({ event, payload }));
  const ownerDevice: HubDevice = { deviceId: "owner-dev", publicKeyDerBase64: "", role: "owner", name: "Mac", addedAt: now };
  const listUnmatched = ok<MemoryOwnerListValue>(await freshHub.handle(ownerDevice, { action: "list", scope: "unmatched" }));
  assert.deepEqual(
    listUnmatched.notes.map((item) => [item.id, item.scope, item.unmatchedFolder, item.version]).sort(),
    [
      ["11111111-1111-4111-8111-000000000001", "unmatched", "-Users-x-billing-api", 1],
      ["11111111-1111-4111-8111-000000000003", "unmatched", "/Users/x/other-repo", 1]
    ]
  );
  assert.ok(migratedEvents.some((item) => item.event === "hub.memory.cli-unmatched-migrated" && item.payload.migrated === 2));
  const listGlobal = ok<MemoryOwnerListValue>(await freshHub.handle(ownerDevice, { action: "list", scope: "global" }));
  assert.deepEqual(listGlobal.notes.map((item) => item.title).sort(), ["Codex summary", "Edited legacy note"]);

  // Members in CHAT_A cannot see or read the migrated unmatched notes.
  const found = ok<MemorySearchValue>(await tool("desktop", CHAT_A, taylor, APP_MEMORY_SEARCH_TOOL, { query: "Acme" }));
  assert.equal(found.notes.length, 0);
  const readById = await tool("desktop", CHAT_A, taylor, APP_MEMORY_READ_TOOL, { noteId: "11111111-1111-4111-8111-000000000001" }) as MemoryResult<MemoryNote>;
  assert.equal(readById.ok, false);

  // Owner promotes the migrated note to global -> survives another restart without re-isolating.
  const promoted = ok<MemoryNote>(await desktopLink.memory({ action: "owner-set-scope", noteId: "11111111-1111-4111-8111-000000000001", scope: "global" }));
  assert.deepEqual([promoted.scope, promoted.updatedBy, promoted.version], ["global", "owner", 2]);
  const secondHub = new HubMemory(hubStorage);
  const afterRestart = ok<MemoryNote>(await secondHub.handle(ownerDevice, { action: "owner-read", noteId: "11111111-1111-4111-8111-000000000001" }));
  assert.equal(afterRestart.scope, "global");

  // Symlink skipping logs once per path and never follows symlinks; Codex memories_v2/ is read when present.
  const logs: Array<{ event: string; payload: Record<string, unknown> }> = [];
  await put(path.join(desktopHome, "outside-dir", "secret.md"), "---\nname: Secret\ntype: reference\n---\nDo not read.\n");
  await mkdir(path.join(desktopHome, ".claude", "projects", "-work-linked"), { recursive: true });
  await symlink(path.join(desktopHome, "outside-dir"), path.join(desktopHome, ".claude", "projects", "-work-linked", "memory"));
  await put(path.join(desktopHome, ".codex", "memories_v2", "MEMORY.md"), "# Task Group: V2 runbook\napplies_to: cwd=/work/accord\nRun v2 checks.\n");
  await put(path.join(desktopHome, ".codex", "memories_v2", "memory_summary.md"), "v1\n\n## User Profile\n\nV2 profile.\n");
  const sync = desktopSync({ log: (event, payload) => logs.push({ event, payload }) });
  const pass = await sync.syncNow();
  assert.deepEqual(pass.outcomes, { created: 2 });
  assert.equal(logs.filter((item) => item.event === "cli-memory.symlink-skipped").length, 1);
  // Second pass does not spam the symlink log.
  await sync.syncNow();
  assert.equal(logs.filter((item) => item.event === "cli-memory.symlink-skipped").length, 1);
  const v2Places = await sync.ownMemoryPlaces("codex", "/work/accord");
  assert.ok(v2Places.some((place) => place.includes("memories_v2/memory_summary.md")));
});

test("index ordering stays deterministic across reads, lastReadAt syncs to the mirror without bumping version, and owner-set-scope guards duplicates and archived notes", async (t) => {
  const { desktopLink, machineLink, desktopStorage, tool, clock } = await setup(t);
  clock.now = new Date("2026-12-04T09:00:00.000Z");
  const older = ok<MemoryNote>(await tool("desktop", CHAT_A, taylor, APP_MEMORY_WRITE_TOOL, { kind: "article", scope: "project", title: "Older note", body: "old" }));
  clock.now = new Date("2026-12-04T09:05:00.000Z");
  const newer = ok<MemoryNote>(await tool("desktop", CHAT_A, taylor, APP_MEMORY_WRITE_TOOL, { kind: "article", scope: "project", title: "Newer note", body: "new" }));

  const before = ok<{ notes: MemoryNote[] }>(await desktopLink.memory({ action: "index", conversationId: CHAT_A, participantId: taylor.id, full: true }));
  assert.deepEqual(before.notes.map((item) => item.id), [newer.id, older.id]);

  // Reading the older note sets lastReadAt without changing version or shuffling index order.
  clock.now = new Date("2026-12-04T10:00:00.000Z");
  const read = ok<MemoryNote>(await tool("desktop", CHAT_A, taylor, APP_MEMORY_READ_TOOL, { noteId: older.id }));
  assert.equal(read.lastReadAt, "2026-12-04T10:00:00.000Z");
  assert.equal(read.version, older.version);
  const after = ok<{ notes: MemoryNote[] }>(await desktopLink.memory({ action: "index", conversationId: CHAT_A, participantId: taylor.id, full: true }));
  assert.deepEqual(after.notes.map((item) => item.id), [newer.id, older.id], "reading a note never reorders the startup index");

  // MemoryMirror picks up lastReadAt via bumped change_seq.
  const mirror = new MemoryMirror(() => desktopStorage.sqlExecutor(), () => desktopStorage.hub());
  assert.equal(await mirror.sync(desktopLink, "hub-test"), "ok");
  const mirrored = await desktopStorage.sqlExecutor().queryJson<{ noteJson: string }>(`select note_json as noteJson from member_memory_mirror where id = '${older.id}';`);
  assert.equal((JSON.parse(mirrored[0]!.noteJson) as MemoryNote).lastReadAt, "2026-12-04T10:00:00.000Z");

  // owner-set-scope refuses non-owner, duplicates, and archived notes.
  const nonOwner = await machineLink.memory({ action: "owner-set-scope", noteId: older.id, scope: "global" });
  assert.equal(!nonOwner.ok && nonOwner.error.code, "access_denied");
  ok(await tool("desktop", CHAT_A, taylor, APP_MEMORY_WRITE_TOOL, { kind: "article", scope: "global", title: "Older note", body: "global copy" }));
  const dup = await desktopLink.memory({ action: "owner-set-scope", noteId: older.id, scope: "global" });
  assert.equal(!dup.ok && dup.error.code, "duplicate");
  ok(await tool("desktop", CHAT_A, taylor, APP_MEMORY_ARCHIVE_TOOL, { noteId: newer.id }));
  const archived = await desktopLink.memory({ action: "owner-set-scope", noteId: newer.id, scope: "global" });
  assert.equal(!archived.ok && archived.error.code, "invalid_request");
});
