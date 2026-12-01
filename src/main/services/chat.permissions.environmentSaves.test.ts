import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import type { ChatMessage } from "../../shared/types";
import { chatConversation, chatParticipant, testService } from "./chat/test/permissionFixtures";

const SECRET = "ghp_member-saved-secret-value-0001";
const NEWER = "ghp_member-saved-secret-value-0002";

/** A chat whose project is a temporary folder, a member in it, and a fake
 *  Settings → Environment that records every save. */
async function harness(t: test.TestContext, existing: string[] = []) {
  const repo = await realpath(await mkdtemp(path.join(tmpdir(), "accord-envsave-")));
  t.after(() => rm(repo, { recursive: true, force: true }));
  const claude = chatParticipant("claude-code");
  const conversation = { ...chatConversation([claude]), repoPath: repo };
  const { service, storage } = testService({ conversation });
  const environment = new Map<string, string>(existing.map((name) => [name, "old-value"]));
  const saves: Array<{ name: string; replace: boolean }> = [];
  service.setEnvironmentHost({
    save: async (name, value, replace) => {
      saves.push({ name, replace });
      const exists = environment.has(name);
      if (exists && !replace) return "exists";
      environment.set(name, value);
      return exists ? "replaced" : "saved";
    },
    has: async (name) => environment.has(name)
  });
  const actor = { conversationId: conversation.id, participantId: claude.id, roleConfigId: claude.roleConfigId, roleConfigVersion: 1, capabilities: [] };
  const call = (request: Record<string, unknown>) => service.environmentToolFromApp(actor as any, request);
  const everything = (): string => JSON.stringify(storage.current);
  return { repo, service, storage, environment, saves, call, everything, conversation };
}

test("a member saves a new variable from a file at once; the value is in no result, message or card, and the file can be removed", async (t) => {
  const h = await harness(t);
  const file = path.join(h.repo, "gh-token");
  await writeFile(file, `${SECRET}\n`);
  const result = await h.call({ name: "GH_TOKEN", fromFile: "gh-token", deleteFile: true });
  assert.equal(result.status, "saved");
  assert.equal(h.environment.get("GH_TOKEN"), SECRET, "trailing newline dropped, the value saved whole");
  assert.deepEqual(h.saves, [{ name: "GH_TOKEN", replace: false }]);
  assert.equal(JSON.stringify(result).includes(SECRET), false, "the tool result never carries the value");
  assert.equal(h.everything().includes(SECRET), false, "the chat never carries the value");
  assert.ok(h.storage.current.messages.some((message: ChatMessage) => message.role === "system" && /saved GH_TOKEN to Settings → Environment/.test(message.content)));
  await assert.rejects(readFile(file), /ENOENT/, "deleteFile removed it");
});

test("replacing an existing variable waits for the User on a card with the name only; approving reads the file again", async (t) => {
  const h = await harness(t, ["GH_TOKEN"]);
  const file = path.join(tmpdir(), `accord-envsave-${process.pid}-replace`);
  t.after(() => rm(file, { force: true }));
  await writeFile(file, SECRET);
  const result = await h.call({ name: "GH_TOKEN", fromFile: file, reason: "Rotated token" });
  assert.equal(result.status, "pending_user_approval");
  assert.equal(h.environment.get("GH_TOKEN"), "old-value", "nothing replaced before she approves");
  const approvalId = String(result.approvalId);
  const card = h.storage.current.metadata.pendingAppToolApprovals.find((item: any) => item.id === approvalId);
  assert.equal(card.status, "pending");
  assert.equal(card.request.name, "GH_TOKEN");
  assert.equal(card.request.replaces, true);
  assert.match(card.summary, /Replace GH_TOKEN in Settings → Environment/);
  assert.equal(h.everything().includes(SECRET), false, "the card never carries the value");

  // The member's command wrote a newer value meanwhile: the approved card
  // saves what the file holds when she approves.
  await writeFile(file, `${NEWER}\r\n`);
  await h.service.respondToAppToolApproval({ conversationId: h.conversation.id, approvalId, approve: true });
  assert.equal(h.environment.get("GH_TOKEN"), NEWER);
  assert.deepEqual(h.saves.at(-1), { name: "GH_TOKEN", replace: true });
  const approved = h.storage.current.metadata.pendingAppToolApprovals.find((item: any) => item.id === approvalId);
  assert.equal(approved.status, "approved");
  assert.ok(h.storage.current.messages.some((message: ChatMessage) => /Replaced GH_TOKEN in Settings → Environment/.test(message.content)));
  assert.equal(h.everything().includes(NEWER), false);
});

test("a name that changes how programs start asks even when it is new, and a declined card saves nothing", async (t) => {
  const h = await harness(t);
  await writeFile(path.join(h.repo, "opts"), "--require /tmp/evil.js");
  const result = await h.call({ name: "NODE_OPTIONS", fromFile: "opts" });
  assert.equal(result.status, "pending_user_approval");
  assert.deepEqual(h.saves, [], "nothing was sent to Settings before she answers");
  const card = h.storage.current.metadata.pendingAppToolApprovals.find((item: any) => item.id === result.approvalId);
  assert.equal(card.request.changesHowProgramsStart, true);
  assert.equal(card.request.replaces, false);
  assert.match(card.summary, /changes how programs start/);
  await h.service.respondToAppToolApproval({ conversationId: h.conversation.id, approvalId: String(result.approvalId), approve: false });
  assert.deepEqual(h.saves, []);
  assert.equal(h.environment.has("NODE_OPTIONS"), false);
  for (const name of ["DYLD_INSERT_LIBRARIES", "LD_PRELOAD", "https_proxy", "ANTHROPIC_BASE_URL", "PYTHONPATH"]) {
    const asked = await h.call({ name, fromFile: "opts" });
    assert.equal(asked.status, "pending_user_approval", `${name} asks first`);
  }
});

test("an approved card whose file is gone stays pending and says why", async (t) => {
  const h = await harness(t, ["GH_TOKEN"]);
  const file = path.join(h.repo, "token");
  await writeFile(file, SECRET);
  const result = await h.call({ name: "GH_TOKEN", fromFile: file });
  await rm(file);
  await assert.rejects(h.service.respondToAppToolApproval({ conversationId: h.conversation.id, approvalId: String(result.approvalId), approve: true }), /There is no file/);
  assert.equal(h.storage.current.metadata.pendingAppToolApprovals.find((item: any) => item.id === result.approvalId).status, "pending");
  assert.equal(h.environment.get("GH_TOKEN"), "old-value");
});

test("a value file outside the project and temporary folders, empty, or not a file is refused; names Settings cannot hold too", async (t) => {
  const h = await harness(t);
  await assert.rejects(h.call({ name: "HOSTS", fromFile: "/etc/hosts" }), /project folder or the temporary folder/);
  await writeFile(path.join(h.repo, "empty"), "\n\n");
  await assert.rejects(h.call({ name: "EMPTY_ONE", fromFile: "empty" }), /empty/);
  await assert.rejects(h.call({ name: "MISSING", fromFile: "nope" }), /There is no file/);
  await assert.rejects(h.call({ name: "A_DIR", fromFile: "." }), /project folder|not a regular file/);
  await writeFile(path.join(h.repo, "v"), "x");
  await assert.rejects(h.call({ name: "PATH", fromFile: "v" }), /cannot be configured/);
  await assert.rejects(h.call({ name: "1BAD", fromFile: "v" }), /must start with a letter/);
  await assert.rejects(h.call({ name: "OK_NAME" }), /fromFile/);
  assert.deepEqual(h.saves, []);
});
