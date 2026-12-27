import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { ArtifactService } from "../../main/services/artifacts";
import { ArtifactStore } from "../../main/services/artifactStore";
import { StorageService } from "../../main/services/storage";
import { CHAT_ARTIFACT_TEXT_MAX, type MemoryResult } from "../../shared/memory";
import type { Conversation } from "../../shared/types";
import { readProjectChatArtifacts } from "./projectChatArtifacts";

// The documents of another chat of the member's project, read from the User's
// server (the User, 2026-12-13: everything of every chat of the project is
// readable); a draft its members keep among themselves is not.

const at = (n: number): string => new Date(Date.UTC(2026, 11, 1, 10, n)).toISOString();
const chat = (id: string, title: string, repoPath: string | undefined): Conversation => ({
  id, title, kind: "chat", createdAt: at(0), updatedAt: at(1), ...(repoPath ? { repoPath } : {}), messages: [], findings: [],
  metadata: { participants: [{ id: "p1", handle: "@gera" }] }
}) as unknown as Conversation;

async function setup(t: test.TestContext) {
  const dir = await mkdtemp(path.join(tmpdir(), "project-chat-artifacts-"));
  const storage = new StorageService({ dbPath: path.join(dir, "hub.sqlite3"), sqliteExecutable: "sqlite3" });
  await storage.init();
  for (const conversation of [chat("here", "Here", "/work/a"), chat("there", "Specs", "/work/a"), chat("elsewhere", "Other", "/work/b")]) await storage.saveConversation(conversation);
  const sql = storage.sqlExecutor();
  const store = new ArtifactStore(sql.path, "sqlite3", sql);
  await store.init();
  // The chat's own members make documents, as they do.
  const rules = new ArtifactService({ store, getMembers: async (id) => (["there", "elsewhere", "here"].includes(id) ? ["user", "gera"] : undefined) });
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  return { storage, rules };
}

const valueOf = (result: MemoryResult<unknown>): { chatTitle: string; result: any } => {
  assert.ok(result.ok, JSON.stringify(result));
  return result.value as { chatTitle: string; result: any };
};

test("a member lists, reads and compares the published documents of another chat of its project, and cannot open its members' own drafts", async (t) => {
  const { storage, rules } = await setup(t);
  const made = await rules.create("gera", { conversationId: "there", name: "Plan", content: "first line\n" });
  assert.ok(made.ok);
  const id = made.value.summary.id;
  assert.ok((await rules.revise("gera", { conversationId: "there", artifactId: id, baseVersion: 1, content: "first line\nsecond line\n" })).ok);
  // A document its members still collect drafts for: a draft of one member, shared with nobody.
  const collecting = await rules.create("gera", { conversationId: "there", name: "Secret collection", initialState: "collecting_drafts", allowedDraftAuthors: ["gera"], requiredDraftAuthors: ["gera"], audiencePolicyByAuthor: { gera: { allowedReaders: [], requiredReaders: [] } }, operationId: "collect-1" });
  assert.ok(collecting.ok);
  assert.ok((await rules.saveDraft("gera", { conversationId: "there", artifactId: collecting.value.summary.id, expectedEditRevision: 0, content: "PRIVATE DRAFT TEXT", readers: [], operationId: "draft-1" })).ok);
  const deps = { storage };
  const member = { conversationId: "here", projectPath: "/work/a" };

  const list = valueOf(await readProjectChatArtifacts(deps, member, { chatId: "there", op: "list" }));
  assert.equal(list.chatTitle, "Specs");
  assert.deepEqual(list.result.map((summary: { name: string }) => summary.name).sort(), ["Plan", "Secret collection"]);

  const read = valueOf(await readProjectChatArtifacts(deps, member, { chatId: "there", op: "read", name: "plan" }));
  assert.equal(read.result.lifecycle, "published");
  assert.equal(read.result.version.version, 2);
  assert.equal(read.result.version.content, "first line\nsecond line\n");
  const old = valueOf(await readProjectChatArtifacts(deps, member, { chatId: "there", op: "read", artifactId: id, version: 1, includeHistory: true }));
  assert.equal(old.result.version.content, "first line\n");
  assert.equal(old.result.history.length, 2);
  const diff = valueOf(await readProjectChatArtifacts(deps, member, { chatId: "there", op: "diff", artifactId: id, fromVersion: 1, toVersion: 2 }));
  assert.match(diff.result.diff, /\+second line/);

  // A draft its members keep among themselves stays among them.
  const closed = valueOf(await readProjectChatArtifacts(deps, member, { chatId: "there", op: "read", name: "Secret collection" }));
  assert.equal(closed.result.lifecycle, "collecting_drafts");
  assert.ok(!JSON.stringify(closed).includes("PRIVATE DRAFT TEXT"));
  assert.deepEqual(closed.result.drafts, []);

  // Not found, another project's chat, bad asks.
  const gone = await readProjectChatArtifacts(deps, member, { chatId: "there", op: "read", name: "No such" });
  assert.ok(!gone.ok && gone.error.code === "not_found");
  const denied = await readProjectChatArtifacts(deps, member, { chatId: "elsewhere", op: "list" });
  assert.deepEqual(denied, await readProjectChatArtifacts(deps, member, { chatId: "nothing", op: "list" }));
  assert.ok(!denied.ok && denied.error.code === "access_denied");
  assert.ok(!(await readProjectChatArtifacts(deps, member, { chatId: "there", op: "write" as "list" })).ok);
});

test("a long document is given up to the limit and says it was cut", async (t) => {
  const { storage, rules } = await setup(t);
  // Two bytes a character: the cut is by bytes, and never in half a character.
  const long = `${"д".repeat(160_000)}END`;
  assert.ok((await rules.create("gera", { conversationId: "there", name: "Big", content: long })).ok);
  const read = valueOf(await readProjectChatArtifacts({ storage }, { conversationId: "here", projectPath: "/work/a" }, { chatId: "there", op: "read", name: "Big" }));
  assert.ok(long.length < CHAT_ARTIFACT_TEXT_MAX && Buffer.byteLength(long) > CHAT_ARTIFACT_TEXT_MAX, "more bytes than the limit, fewer characters");
  assert.equal(Buffer.byteLength(read.result.version.content), CHAT_ARTIFACT_TEXT_MAX);
  assert.ok(!read.result.version.content.includes("\uFFFD"));
  assert.deepEqual(read.result.truncated, { bytes: Buffer.byteLength(long), kept: CHAT_ARTIFACT_TEXT_MAX });
});

test("a long rationale is cut after the text, within the same limit", async (t) => {
  const { storage, rules } = await setup(t);
  const created = await rules.create("gera", { conversationId: "there", name: "Why", content: "Yes." });
  assert.ok(created.ok && (await rules.setRationale("gera", { conversationId: "there", artifactId: created.value.summary.id, rationale: "д".repeat(200_000) })).ok);
  const read = valueOf(await readProjectChatArtifacts({ storage }, { conversationId: "here", projectPath: "/work/a" }, { chatId: "there", op: "read", name: "Why" }));
  assert.equal(read.result.version.content, "Yes.");
  assert.equal(Buffer.byteLength(read.result.version.content) + Buffer.byteLength(read.result.rationale), CHAT_ARTIFACT_TEXT_MAX);
  assert.deepEqual(read.result.truncated, { bytes: 4 + 400_000, kept: CHAT_ARTIFACT_TEXT_MAX });
});
