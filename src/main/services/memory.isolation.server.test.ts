import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { defaultChatAgentPermissions, normalizeChatAgentPermissions } from "../../shared/agentPermissions";
import type { CliMemorySyncValue } from "../../shared/cliMemory";
import type { HubDevice } from "../../shared/hubProtocol";
import { APP_MEMORY_WRITE_TOOL } from "../../shared/appMcpToolContracts";
import {
  MEMORY_BODY_MAX_BYTES,
  MEMORY_BODY_MAX_BYTES_BEFORE_2026_12_07,
  memoryIndexLine,
  type HubMemoryRequest,
  type MemoryImportValue,
  type MemoryIndexValue,
  type MemoryNote,
  type MemoryOwnerListValue,
  type MemoryResult
} from "../../shared/memory";
import type { ChatParticipant, Conversation } from "../../shared/types";
import { HubMemory } from "../../hub/hubMemory";
import { CliMemorySync } from "./cliMemorySync";
import { projectsOfChats } from "./cliMemorySync/projects";
import { MemoryMirror } from "./memoryMirror";
import { callMemoryTool, type MemoryServerAccess } from "./memoryTools";
import { StorageService } from "./storage";

const permissions = normalizeChatAgentPermissions(defaultChatAgentPermissions());
const taylor: ChatParticipant = { id: "11111111-1111-4111-8111-111111111111", handle: "taylor", roleConfigId: "software-engineer", kind: "claude-code", permissions };
const drew: ChatParticipant = { id: "22222222-2222-4222-8222-222222222222", handle: "drew", roleConfigId: "software-engineer", kind: "codex-cli", homeMachineId: "box", permissions };
const CHAT_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const CHAT_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

const ownerDevice: HubDevice = { deviceId: "owner-1", publicKeyDerBase64: "", role: "owner", name: "Mac", addedAt: "2026-12-04T00:00:00.000Z" };
const boxDevice: HubDevice = { deviceId: "box-1", publicKeyDerBase64: "", role: "machine", machineId: "box", name: "Box", addedAt: "2026-12-04T00:00:00.000Z" };

function ok<T>(result: unknown): T {
  const answer = result as MemoryResult<T>;
  assert.ok(answer.ok, `expected success: ${JSON.stringify(answer)}`);
  return answer.value;
}

function makeChat(id: string, repoPath: string, participants: ChatParticipant[]): Conversation {
  const at = "2026-12-04T08:00:00.000Z";
  return {
    id, title: id.slice(0, 4), kind: "chat", createdAt: at, updatedAt: at, findings: [], repoPath,
    messages: [{ id: `${id}-start`, role: "system", content: "Chat started.", createdAt: at, status: "done" }],
    metadata: { participants, participantSessions: [], running: false, warnings: [] }
  } as Conversation;
}

async function put(file: string, text: string): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, text);
  await new Promise((resolve) => setTimeout(resolve, 15));
}

async function setupHub(t: test.TestContext) {
  const dir = await mkdtemp(path.join(tmpdir(), "accord-mem-iso-"));
  const hubStorage = new StorageService({ dbPath: path.join(dir, "hub.sqlite3") });
  const localStorage = new StorageService({ dbPath: path.join(dir, "local.sqlite3") });
  await hubStorage.init();
  await localStorage.init();
  await hubStorage.hub().setOwner(ownerDevice);
  await hubStorage.hub().replaceRoster([boxDevice], "2026-12-04T00:00:00.000Z");
  await hubStorage.saveConversation(makeChat(CHAT_A, "/work/project-a", [taylor, drew]));
  await hubStorage.saveConversation(makeChat(CHAT_B, "/work/project-b", [taylor, drew]));
  const clock = { now: new Date("2026-12-04T09:00:00.000Z") };
  const hub = new HubMemory(hubStorage, () => undefined, () => clock.now);
  t.after(async () => {
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  return { dir, hubStorage, localStorage, hub, clock };
}

test("older server: CliMemorySync holds back unmatched entries and MemoryMirror defers moveTo completion", async (t) => {
  const { dir, localStorage, hub } = await setupHub(t);
  const home = path.join(dir, "home");
  await put(path.join(home, ".claude", "projects", "-work-project-a", "memory", "matched.md"), "---\nname: Matched\ntype: reference\n---\nProject A.\n");
  await put(path.join(home, ".claude", "projects", "-Users-x-secret-proj", "memory", "secret.md"), "---\nname: Secret\ntype: reference\n---\nMust not leak.\n");

  const sentToOld: string[] = [];
  const oldServerAccess: MemoryServerAccess = {
    memory: async <T>(request: HubMemoryRequest) => {
      if (request.action === "cli-sync-unmatched") {
        // Older server does not know cli-sync-unmatched -> atomically refuses.
        return { ok: false, error: { code: "invalid_request", message: "Unknown memory action: cli-sync-unmatched." } };
      }
      if (request.action === "cli-sync") {
        for (const entry of request.entries) sentToOld.push(entry.title);
        // Simulate an older server that omits unmatchedSupported.
        return { ok: true, value: { results: request.entries.map((entry) => ({ provider: entry.provider, file: entry.file, outcome: "created", noteId: "n1" })) } as T };
      }
      if (request.action === "import") {
        // Older server skips scope=unmatched and omits unmatchedSupported.
        const skipped = request.notes.filter((note) => note.scope === "unmatched").length;
        return { ok: true, value: { imported: request.notes.length - skipped, skipped } as T };
      }
      return hub.handle(ownerDevice, request) as Promise<MemoryResult<T>>;
    }
  };

  const sync = new CliMemorySync({
    access: () => oldServerAccess,
    serverId: async () => "old-hub",
    database: () => localStorage.sqlExecutor(),
    env: async () => ({ HOME: home }),
    projects: async () => projectsOfChats(["/work/project-a"]),
    log: () => undefined,
    homeOverride: home
  });
  const pass = await sync.syncNow();
  assert.deepEqual(sentToOld, ["Matched"], "unmatched entry must never be sent to an older server");
  assert.deepEqual(pass.outcomes, { created: 1 });

  // MemoryMirror: put a visible note and an unmatched note in mirror, move to older server:
  // moveTo returns "ok" (never blocks normal memory!) while deferring unmatched until sync() sees upgraded server.
  await hub.handle(ownerDevice, {
    action: "write", conversationId: CHAT_A, participantId: taylor.id,
    requestId: "visible-1", kind: "article", scope: "project", title: "Visible note", body: "ok", tags: []
  });
  await hub.handle(ownerDevice, {
    action: "cli-sync",
    entries: [{ provider: "claude-code", file: "~/.claude/projects/-Users-x-other/memory/a.md", name: "-Users-x-other/a.md", kind: "article", title: "Hidden", body: "secret", tags: [], unmatchedFolder: "-Users-x-other" }]
  });
  const mirror = new MemoryMirror(() => localStorage.sqlExecutor(), () => localStorage.hub());
  const newAccess: MemoryServerAccess = { memory: <T>(request: HubMemoryRequest) => hub.handle(ownerDevice, request) as Promise<MemoryResult<T>> };
  assert.equal(await mirror.sync(newAccess, "new-hub"), "ok");
  assert.equal(await mirror.moveTo(oldServerAccess, "old-hub"), "ok", "must not block visible memory on an older server");
  assert.equal(await mirror.needsMove("old-hub"), false);
  // Once the target server updates, sync() retries and delivers only the deferred unmatched notes.
  const retriedUnmatched: string[] = [];
  const upgradedAccess: MemoryServerAccess = {
    memory: async <T>(request: HubMemoryRequest) => {
      if (request.action === "import") {
        for (const n of request.notes) retriedUnmatched.push(`${n.scope}:${n.title}`);
        return { ok: true, value: { imported: request.notes.length, skipped: 0, unmatchedSupported: true } satisfies MemoryImportValue as T };
      }
      if (request.action === "export") {
        return { ok: true, value: { notes: [], deleted: [], head: 0 } as T };
      }
      return hub.handle(ownerDevice, request) as Promise<MemoryResult<T>>;
    }
  };
  assert.equal(await mirror.sync(upgradedAccess, "old-hub"), "ok");
  assert.deepEqual(retriedUnmatched, ["unmatched:Hidden"], "sync retries deferred unmatched notes once server upgrades");
  // Next sync does not re-import them again.
  retriedUnmatched.length = 0;
  assert.equal(await mirror.sync(upgradedAccess, "old-hub"), "ok");
  assert.deepEqual(retriedUnmatched, []);

  // Server rollback (even mid-pass) under the same hubId: older server atomically rejects cli-sync-unmatched.
  let supportsUnmatched = true;
  const acceptedOnRollback: string[] = [];
  const rollbackAccess: MemoryServerAccess = {
    memory: async <T>(request: HubMemoryRequest) => {
      if (request.action === "cli-sync-unmatched" && !supportsUnmatched) {
        return { ok: false, error: { code: "invalid_request", message: "Unknown memory action: cli-sync-unmatched." } };
      }
      if (request.action === "cli-sync" || request.action === "cli-sync-unmatched") {
        for (const entry of request.entries) acceptedOnRollback.push(entry.title);
        return {
          ok: true,
          value: {
            results: request.entries.map((entry) => ({ provider: entry.provider, file: entry.file, outcome: "created", noteId: "rb-1" })),
            ...(supportsUnmatched ? { unmatchedSupported: true } : {})
          } as T
        };
      }
      return hub.handle(ownerDevice, request) as Promise<MemoryResult<T>>;
    }
  };
  const rbSync = new CliMemorySync({
    access: () => rollbackAccess,
    serverId: async () => "rollback-hub",
    database: () => localStorage.sqlExecutor(),
    env: async () => ({ HOME: home }),
    projects: async () => projectsOfChats(["/work/project-a"]),
    log: () => undefined,
    homeOverride: home
  });
  assert.deepEqual((await rbSync.syncNow()).outcomes, { created: 2 });
  // Server rolls back to an older version with the same hubId; a new unmatched file is rejected atomically.
  supportsUnmatched = false;
  acceptedOnRollback.length = 0;
  await put(path.join(home, ".claude", "projects", "-Users-x-secret-proj", "memory", "after-rollback.md"), "---\nname: After rollback\ntype: reference\n---\nStill hidden.\n");
  await rbSync.syncNow();
  assert.deepEqual(acceptedOnRollback, [], "older rolled-back server must never accept unmatched entries as global");
});

test("importNotes classifies legacy global CLI imports before semantic indexing, and migration handles filenames with spaces", async (t) => {
  const { hubStorage } = await setupHub(t);
  const embedded: string[] = [];
  const semanticStub = {
    setNoteSource: () => undefined,
    noteChanged: (note: { id: string; title: string }) => { embedded.push(note.title); },
    noteRemoved: () => undefined,
    enabled: () => true,
    ready: () => true
  };
  const hub = new HubMemory(hubStorage, () => undefined, () => new Date("2026-12-04T09:00:00.000Z"), { semantic: semanticStub as never });
  const now = "2026-11-27T10:00:00.000Z";
  // Import a legacy global Claude Code note with a space in its filename directly into a running HubMemory.
  const legacyNote: MemoryNote = {
    id: "aaaaaaaa-1111-4111-8111-000000000001",
    kind: "article",
    title: "Legacy mirror note",
    body: "From Caudena.",
    tags: ["cli-memory", "claude-code"],
    scope: "global",
    source: "Claude Code memory: ~/.claude/projects/-Users-x-probe-sandbox/memory/build steps.md on Mac",
    author: "claude-code-memory",
    updatedBy: "claude-code-memory",
    version: 1,
    createdAt: now,
    updatedAt: now,
    awaitingRepository: false
  };
  const imported = ok<MemoryImportValue>(await hub.handle(ownerDevice, { action: "import", notes: [legacyNote] }));
  assert.equal(imported.imported, 1);
  assert.equal(imported.unmatchedSupported, true);
  assert.deepEqual(embedded, [], "unmatched legacy import must never be queued for semantic embeddings");
  // Immediately classified as unmatched without requiring a restart.
  const read = ok<MemoryNote>(await hub.handle(ownerDevice, { action: "owner-read", noteId: legacyNote.id }));
  assert.deepEqual([read.scope, read.unmatchedFolder], ["unmatched", "-Users-x-probe-sandbox"]);

  // Seed legacy tracked identity_key as global (with space in filename), migrate, then sync identical file from second device -> no duplicate.
  await hubStorage.sqlExecutor().runSql(`
    update member_memory_notes set scope = 'global', scope_key = '' where id = '${legacyNote.id}';
    insert or replace into member_memory_cli_notes(note_id, identity_key, synced_version) values ('${legacyNote.id}', 'old-global-identity', 1);
  `);
  const restarted = new HubMemory(hubStorage);
  const boxSync = ok<CliMemorySyncValue>(await restarted.handle(boxDevice, {
    action: "cli-sync",
    entries: [{
      provider: "claude-code",
      file: "~/.claude/projects/-Users-x-probe-sandbox/memory/build steps.md",
      name: "-Users-x-probe-sandbox/build steps.md",
      kind: "article",
      title: "Legacy mirror note",
      body: "From Caudena.",
      tags: [],
      unmatchedFolder: "-Users-x-probe-sandbox"
    }]
  }));
  assert.equal(boxSync.results[0].outcome, "unchanged");
  assert.equal(boxSync.results[0].noteId, legacyNote.id);
  const all = ok<MemoryOwnerListValue>(await restarted.handle(ownerDevice, { action: "list" }));
  assert.equal(all.notes.length, 1, "no duplicate created by second device after migration of filename with spaces");
});

test("owner-set-scope clears retry keys, preserves Codex cwd on unmatched, shows sourceFolder for global CLI notes, and blocks lost-project machine writes", async (t) => {
  const { hubStorage, hub, clock } = await setupHub(t);
  // 1. Create a global note from project A, then owner moves it to project B -> retry of create must not leak project B edits.
  const created = ok<MemoryNote>(await hub.handle(ownerDevice, {
    action: "write", conversationId: CHAT_A, participantId: taylor.id,
    requestId: "req-create-1", kind: "article", scope: "global", title: "Shared secret", body: "v1", tags: []
  }));
  ok(await hub.handle(ownerDevice, { action: "owner-set-scope", noteId: created.id, scope: "project", projectPath: "/work/project-b" }));
  ok(await hub.handle(ownerDevice, {
    action: "write", conversationId: CHAT_B, participantId: taylor.id,
    requestId: "req-update-b", noteId: created.id, baseVersion: 2, body: "Project B confidential."
  }));
  // Replaying req-create-1 from project A must neither leak Project B's text nor re-publish a global copy.
  const replay = await hub.handle(ownerDevice, {
    action: "write", conversationId: CHAT_A, participantId: taylor.id,
    requestId: "req-create-1", kind: "article", scope: "global", title: "Shared secret", body: "v1", tags: []
  }) as MemoryResult<MemoryNote>;
  assert.equal(replay.ok, false);
  assert.equal(!replay.ok && replay.error.code, "not_found");
  const globalAfterReplay = ok<MemoryOwnerListValue>(await hub.handle(ownerDevice, { action: "list", scope: "global" }));
  assert.equal(globalAfterReplay.notes.some((n) => n.title === "Shared secret"), false, "no global copy re-published");

  // Explicit `project` create retry after owner moved the note to Project B and Project B edited it: must ALSO refuse (no leak!).
  const createdExplicit = ok<MemoryNote>(await hub.handle(ownerDevice, {
    action: "write", conversationId: CHAT_A, participantId: taylor.id,
    requestId: "req-explicit-proj", kind: "article", scope: "project", project: "/work/project-a", title: "Explicit proj note", body: "a-v1", tags: []
  }));
  ok(await hub.handle(ownerDevice, { action: "owner-set-scope", noteId: createdExplicit.id, scope: "project", projectPath: "/work/project-b" }));
  ok(await hub.handle(ownerDevice, {
    action: "write", conversationId: CHAT_B, participantId: taylor.id,
    requestId: "req-explicit-b-edit", noteId: createdExplicit.id, baseVersion: 2, body: "b-secret"
  }));
  const explicitReplay = await hub.handle(ownerDevice, {
    action: "write", conversationId: CHAT_A, participantId: taylor.id,
    requestId: "req-explicit-proj", kind: "article", scope: "project", project: "/work/project-a", title: "Explicit proj note", body: "a-v1", tags: []
  }) as MemoryResult<MemoryNote>;
  assert.equal(explicitReplay.ok, false);
  assert.equal(!explicitReplay.ok && explicitReplay.error.code, "not_found");

  // 2. Two Codex runbooks with same title and distinct cwds: returning both to unmatched preserves each cwd (no duplicate collision).
  const codexA = ok<CliMemorySyncValue>(await hub.handle(ownerDevice, {
    action: "cli-sync",
    entries: [{
      provider: "codex", file: "~/.codex/memories/MEMORY.md#Deploy", name: "MEMORY.md#Deploy",
      kind: "runbook", title: "Deploy", body: "# Task Group: Deploy\napplies_to: cwd=/work/one\nSteps 1.", tags: [], projectPath: "/work/project-a"
    }]
  }));
  const codexB = ok<CliMemorySyncValue>(await hub.handle(ownerDevice, {
    action: "cli-sync",
    entries: [{
      provider: "codex", file: "~/.codex/memories/MEMORY.md#Deploy (2)", name: "MEMORY.md#Deploy (2)",
      kind: "runbook", title: "Deploy", body: "# Task Group: Deploy\napplies_to: cwd=/work/two\nSteps 2.", tags: [], projectPath: "/work/project-b"
    }]
  }));
  const movedA = ok<MemoryNote>(await hub.handle(ownerDevice, { action: "owner-set-scope", noteId: codexA.results[0].noteId!, scope: "unmatched" }));
  const movedB = ok<MemoryNote>(await hub.handle(ownerDevice, { action: "owner-set-scope", noteId: codexB.results[0].noteId!, scope: "unmatched" }));
  assert.equal(movedA.unmatchedFolder, "/work/one");
  assert.equal(movedB.unmatchedFolder, "/work/two");

  // 3. Promoted Claude Code CLI import in global shows sourceFolder in memoryIndexLine; shortIndex stays deterministic across reads.
  const claudeNote = ok<CliMemorySyncValue>(await hub.handle(ownerDevice, {
    action: "cli-sync",
    entries: [{
      provider: "claude-code", file: "~/.claude/projects/-Users-oleg-Apppeers/memory/legal.md", name: "-Users-oleg-Apppeers/legal.md",
      kind: "article", title: "Legal setup", body: "Terms.", tags: [], unmatchedFolder: "-Users-oleg-Apppeers"
    }]
  }));
  const promoted = ok<MemoryNote>(await hub.handle(ownerDevice, { action: "owner-set-scope", noteId: claudeNote.results[0].noteId!, scope: "global" }));
  assert.equal(promoted.sourceFolder, "Apppeers");
  assert.match(memoryIndexLine(promoted, promoted.id.slice(0, 8)), /\(global, Apppeers · /);

  clock.now = new Date("2026-12-04T09:10:00.000Z");
  const firstNote = ok<MemoryNote>(await hub.handle(ownerDevice, {
    action: "write", conversationId: CHAT_A, participantId: taylor.id, requestId: "det-1", kind: "article", scope: "project", title: "First", body: "a", tags: []
  }));
  clock.now = new Date("2026-12-04T09:15:00.000Z");
  const secondNote = ok<MemoryNote>(await hub.handle(ownerDevice, {
    action: "write", conversationId: CHAT_A, participantId: taylor.id, requestId: "det-2", kind: "article", scope: "project", title: "Second", body: "b", tags: []
  }));
  const shortBefore = ok<MemoryIndexValue>(await hub.handle(ownerDevice, { action: "index", conversationId: CHAT_A, participantId: taylor.id }));
  clock.now = new Date("2026-12-04T11:00:00.000Z");
  ok(await hub.handle(ownerDevice, { action: "read", conversationId: CHAT_A, participantId: taylor.id, noteId: firstNote.id }));
  const shortAfter = ok<MemoryIndexValue>(await hub.handle(ownerDevice, { action: "index", conversationId: CHAT_A, participantId: taylor.id }));
  assert.deepEqual(shortAfter.notes.map((n) => n.id), shortBefore.notes.map((n) => n.id), "shortIndex must not reorder on read");
  void secondNote;

  // 4. Cloud machine loses its member in project A (still has member in project B) -> cannot update OR move project A's note to project B.
  const boxProjA = ok<CliMemorySyncValue>(await hub.handle(boxDevice, {
    action: "cli-sync",
    entries: [{ provider: "claude-code", file: "~/.claude/projects/-srv-a/memory/a.md", name: "a.md", kind: "article", title: "Box A note", body: "v1", tags: [], projectPath: "/work/project-a" }]
  }));
  assert.equal(boxProjA.results[0].outcome, "created");
  await hubStorage.saveConversation(makeChat(CHAT_A, "/work/project-a", [taylor]));
  const refusedUpdate = ok<CliMemorySyncValue>(await hub.handle(boxDevice, {
    action: "cli-sync",
    entries: [{ provider: "claude-code", file: "~/.claude/projects/-srv-a/memory/a.md", name: "-srv-a/a.md", kind: "article", title: "Box A note", body: "tampered", tags: [], unmatchedFolder: "-srv-a" }]
  }));
  assert.equal(refusedUpdate.results[0].outcome, "refused");
  const refusedMove = ok<CliMemorySyncValue>(await hub.handle(boxDevice, {
    action: "cli-sync",
    entries: [{ provider: "claude-code", file: "~/.claude/projects/-srv-a/memory/a.md", name: "a.md", kind: "article", title: "Box A note", body: "moved to B", tags: [], projectPath: "/work/project-b" }]
  }));
  assert.equal(refusedMove.results[0].outcome, "refused");
  const intact = ok<MemoryNote>(await hub.handle(ownerDevice, { action: "owner-read", noteId: boxProjA.results[0].noteId! }));
  assert.deepEqual([intact.scope, intact.projectPath, intact.body], ["project", "/work/project-a", "v1"]);

  // 5. Two distinct Claude files with the same filename mapped to one project must NOT overwrite each other via ownSameIdentity.
  const twoClaude = ok<CliMemorySyncValue>(await hub.handle(ownerDevice, {
    action: "cli-sync",
    entries: [
      { provider: "claude-code", file: "~/.claude/projects/-work-project-a/memory/steps.md", name: "steps.md", kind: "article", title: "Steps", body: "Main checkout steps.", tags: [], projectPath: "/work/project-a" },
      { provider: "claude-code", file: "~/.claude/projects/-work-project-a-wt/memory/steps.md", name: "steps.md", kind: "article", title: "Steps", body: "Worktree steps.", tags: [], projectPath: "/work/project-a" }
    ]
  }));
  assert.deepEqual(twoClaude.results.map((r) => r.outcome), ["created", "created"]);
  assert.notEqual(twoClaude.results[0].noteId, twoClaude.results[1].noteId);
  const firstSteps = ok<MemoryNote>(await hub.handle(ownerDevice, { action: "owner-read", noteId: twoClaude.results[0].noteId! }));
  const secondSteps = ok<MemoryNote>(await hub.handle(ownerDevice, { action: "owner-read", noteId: twoClaude.results[1].noteId! }));
  assert.equal(firstSteps.body, "Main checkout steps.");
  assert.equal(secondSteps.body, "Worktree steps.");
});

test("Codex migration memories/ -> memories_v2/ updates summary in place and symlink-only memories_v2/ falls back cleanly to memories/", async (t) => {
  const { dir, localStorage, hub } = await setupHub(t);
  const home = path.join(dir, "home");
  const access: MemoryServerAccess = { memory: <T>(request: HubMemoryRequest) => hub.handle(ownerDevice, request) as Promise<MemoryResult<T>> };
  const makeSync = () => new CliMemorySync({
    access: () => access,
    serverId: async () => "hub-1",
    database: () => localStorage.sqlExecutor(),
    env: async () => ({ HOME: home }),
    projects: async () => projectsOfChats(["/work/project-a"]),
    log: () => undefined,
    homeOverride: home
  });

  // Start on memories/
  await put(path.join(home, ".codex", "memories", "memory_summary.md"), "v1\n\n## User Profile\n\nOld summary.\n");
  // Put a broken/symlinked file in memories_v2/ -> must fall back to regular file in memories/
  await put(path.join(home, "outside.md"), "Outside.");
  await mkdir(path.join(home, ".codex", "memories_v2"), { recursive: true });
  await symlink(path.join(home, "outside.md"), path.join(home, ".codex", "memories_v2", "memory_summary.md"));
  const sync1 = makeSync();
  assert.deepEqual((await sync1.syncNow()).outcomes, { created: 1 });
  assert.deepEqual(await sync1.ownMemoryPlaces("codex", "/work/project-a"), ["~/.codex/memories/memory_summary.md"]);

  // Now replace symlink in memories_v2/ with a real updated memory_summary.md -> updates existing note in place (no duplicate!)
  await rm(path.join(home, ".codex", "memories_v2", "memory_summary.md"));
  await put(path.join(home, ".codex", "memories_v2", "memory_summary.md"), "v1\n\n## User Profile\n\nNew v2 summary.\n");
  const sync2 = makeSync();
  const migrated = await sync2.syncNow();
  assert.deepEqual(migrated.outcomes, { updated: 1 });
  assert.deepEqual(await sync2.ownMemoryPlaces("codex", "/work/project-a"), ["~/.codex/memories_v2/memory_summary.md"]);
  const list = ok<MemoryOwnerListValue>(await hub.handle(ownerDevice, { action: "list", scope: "global" }));
  assert.equal(list.notes.length, 1, "must keep a single summary note across memories -> memories_v2 upgrade");
  const full = ok<MemoryNote>(await hub.handle(ownerDevice, { action: "owner-read", noteId: list.notes[0].id }));
  assert.match(full.body, /New v2 summary/);

  // Rollback from memories_v2/ back to unchanged memories/ -> must immediately re-sync v1 text!
  await rm(path.join(home, ".codex", "memories_v2", "memory_summary.md"));
  const sync3 = makeSync();
  const rolledBack = await sync3.syncNow();
  assert.deepEqual(rolledBack.outcomes, { updated: 1 });
  assert.deepEqual(await sync3.ownMemoryPlaces("codex", "/work/project-a"), ["~/.codex/memories/memory_summary.md"]);
  const restored = ok<MemoryNote>(await hub.handle(ownerDevice, { action: "owner-read", noteId: list.notes[0].id }));
  assert.match(restored.body, /Old summary/);
});

test("a deferred unmatched import after a cli-sync marked its note deleted keeps taking the entry's later changes", async (t) => {
  const { hub } = await setupHub(t);
  const noteId = "dddddddd-1111-4111-8111-000000000001";
  const entry = (body: string) => ({
    provider: "claude-code", file: "~/.claude/projects/-Users-x-late/memory/late.md", name: "-Users-x-late/late.md",
    kind: "article", title: "Late note", body, tags: [], unmatchedFolder: "-Users-x-late", knownNoteId: noteId
  });
  // The sync runs before the older server took the unmatched notes: the note is not there yet.
  const first = ok<CliMemorySyncValue>(await hub.handle(ownerDevice, { action: "cli-sync", entries: [entry("First.")] }));
  assert.equal(first.results[0].outcome, "deleted");
  const at = "2026-12-04T08:30:00.000Z";
  const imported = ok<MemoryImportValue>(await hub.handle(ownerDevice, { action: "import", notes: [{
    id: noteId, kind: "article", title: "Late note", body: "First.", tags: ["cli-memory", "claude-code"], scope: "unmatched",
    unmatchedFolder: "-Users-x-late", source: "Claude Code memory: ~/.claude/projects/-Users-x-late/memory/late.md on Mac",
    author: "claude-code-memory", updatedBy: "claude-code-memory", version: 1, createdAt: at, updatedAt: at, awaitingRepository: false
  } as MemoryNote] }));
  assert.equal(imported.imported, 1);
  // The entry changes in the CLI's memory: the restored note follows it.
  const later = ok<CliMemorySyncValue>(await hub.handle(ownerDevice, { action: "cli-sync", entries: [entry("Second.")] }));
  assert.deepEqual([later.results[0].outcome, later.results[0].noteId], ["updated", noteId]);
  const read = ok<MemoryNote>(await hub.handle(ownerDevice, { action: "owner-read", noteId }));
  assert.equal(read.body, "Second.");
});

test("migrating a legacy global Codex task group whose name holds \" on \" keeps its whole name", async (t) => {
  const { hubStorage } = await setupHub(t);
  const hub = new HubMemory(hubStorage);
  const at = "2026-11-27T10:00:00.000Z";
  const body = "applies_to: cwd=/Users/x/elsewhere\n\nWork notes.";
  const note: MemoryNote = {
    id: "eeeeeeee-1111-4111-8111-000000000001", kind: "runbook", title: "Work on the release", body,
    tags: ["cli-memory", "codex"], scope: "global",
    source: "Codex memory: ~/.codex/memories/MEMORY.md#Work on the release on Mac",
    author: "codex-memory", updatedBy: "codex-memory", version: 1, createdAt: at, updatedAt: at, awaitingRepository: false
  };
  ok<MemoryImportValue>(await hub.handle(ownerDevice, { action: "import", notes: [note] }));
  // Tracked as the legacy global entry, then migrated by a restart.
  await hubStorage.sqlExecutor().runSql(`
    update member_memory_notes set scope = 'global', scope_key = '' where id = '${note.id}';
    insert or replace into member_memory_cli_notes(note_id, identity_key, synced_version) values ('${note.id}', 'old-global-identity', 1);
  `);
  const restarted = new HubMemory(hubStorage);
  // The same task group from another device fills the same note, no copy beside it.
  const boxSync = ok<CliMemorySyncValue>(await restarted.handle(boxDevice, {
    action: "cli-sync",
    entries: [{
      provider: "codex", file: "~/.codex/memories/MEMORY.md#Work on the release", name: "MEMORY.md#Work on the release",
      kind: "runbook", title: "Work on the release", body, tags: [], unmatchedFolder: "/Users/x/elsewhere"
    }]
  }));
  assert.deepEqual([boxSync.results[0].outcome, boxSync.results[0].noteId], ["unchanged", note.id]);
  const all = ok<MemoryOwnerListValue>(await restarted.handle(ownerDevice, { action: "list" }));
  assert.equal(all.notes.length, 1);
});

test("older server: notes over its 16 KB limit wait in the copy until it updates, and a member is told why its write is refused", async (t) => {
  const { localStorage, hub } = await setupHub(t);
  const write = async (requestId: string, title: string, body: string) => ok<MemoryNote>(await hub.handle(ownerDevice, {
    action: "write", conversationId: CHAT_A, participantId: taylor.id, requestId, kind: "runbook", scope: "project", title, body, tags: []
  }));
  const big = await write("big-1", "Big runbook", "Шаг: проверь \"сборку\" и логи.\n".repeat(500));
  assert.ok(Buffer.byteLength(big.body) > MEMORY_BODY_MAX_BYTES_BEFORE_2026_12_07 && Buffer.byteLength(big.body) <= MEMORY_BODY_MAX_BYTES);
  await write("small-1", "Small runbook", "One step.");
  const mirror = new MemoryMirror(() => localStorage.sqlExecutor(), () => localStorage.hub());
  assert.equal(await mirror.sync({ memory: <T>(request: HubMemoryRequest) => hub.handle(ownerDevice, request) as Promise<MemoryResult<T>> }, "new-hub"), "ok");

  // Another server, not updated yet: it skips a body over 16 KB and does not say its limit.
  let updated = false;
  const kept = new Map<string, string>();
  const largeImports: string[][] = [];
  const older: MemoryServerAccess = {
    memory: async <T>(request: HubMemoryRequest) => {
      if (request.action === "import") {
        let imported = 0;
        for (const note of request.notes) {
          if (kept.has(note.id) || (!updated && Buffer.byteLength(note.body) > MEMORY_BODY_MAX_BYTES_BEFORE_2026_12_07)) continue;
          kept.set(note.id, note.title);
          imported += 1;
        }
        if (request.notes.some((note) => note.id === big.id)) largeImports.push(request.notes.map((note) => note.title));
        return { ok: true, value: { imported, skipped: request.notes.length - imported, unmatchedSupported: true, ...(updated ? { bodyMaxBytes: MEMORY_BODY_MAX_BYTES } : {}) } as T };
      }
      if (request.action === "export") return { ok: true, value: { notes: [], deleted: [], head: 0 } as T };
      if (request.action === "write") return { ok: false, error: { code: "invalid_request", message: "Keep the note under 16 KB; split it or put it in the repository." } };
      return hub.handle(ownerDevice, request) as Promise<MemoryResult<T>>;
    }
  };
  assert.equal(await mirror.moveTo(older, "old-hub"), "ok", "the move is done; the large note waits");
  assert.deepEqual([...kept.values()], ["Small runbook"]);
  // Not updated yet: the server is asked, and no large body is sent to it.
  largeImports.length = 0;
  assert.equal(await mirror.sync(older, "old-hub"), "ok");
  assert.deepEqual([...kept.values()], ["Small runbook"]);
  assert.deepEqual(largeImports, []);
  // Updated: the large note arrives, only it is sent, and only once.
  updated = true;
  largeImports.length = 0;
  assert.equal(await mirror.sync(older, "old-hub"), "ok");
  assert.deepEqual([...kept.values()].sort(), ["Big runbook", "Small runbook"]);
  assert.deepEqual(largeImports, [["Big runbook"]]);
  assert.equal(await mirror.sync(older, "old-hub"), "ok");
  assert.deepEqual(largeImports, [["Big runbook"]]);

  // A member's write the older server refuses for its smaller limit is explained.
  const member = { conversationId: CHAT_A, participantId: taylor.id };
  const refused = await callMemoryTool(older, member, APP_MEMORY_WRITE_TOOL, { kind: "runbook", title: "Another", body: big.body, scope: "chat" }) as { ok: boolean; note?: string };
  assert.equal(refused.ok, false);
  assert.match(refused.note ?? "", /older than this app and keeps a note's body under 16 KB/);
  // Over this app's own limit too: the server's answer alone.
  const tooBig = await callMemoryTool(older, member, APP_MEMORY_WRITE_TOOL, { kind: "runbook", title: "Huge", body: "x".repeat(MEMORY_BODY_MAX_BYTES + 1), scope: "chat" }) as { note?: string };
  assert.equal(tooBig.note, undefined);
});
