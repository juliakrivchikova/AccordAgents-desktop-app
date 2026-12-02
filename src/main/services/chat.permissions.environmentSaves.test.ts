import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { link, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import type { AppSettings, ChatMessage, ChatParticipant, ChatRoleConfig } from "../../shared/types";
import type { EnvironmentNameState } from "../../shared/environmentSave";
import { defaultChatAgentPermissions } from "../../shared/agentPermissions";
import { ROLE, chatConversation, chatParticipant, testService } from "./chat/test/permissionFixtures";

const SECRET = "ghp_member-saved-secret-value-0001";
const NEWER = "ghp_member-saved-secret-value-0002";

/** A chat whose project is a temporary folder, a member in it, and a fake
 *  Settings → Environment that records every save. `existing` names are
 *  listed and switched on; `states` sets others (switched off, deleted).
 *  Unless a test says otherwise, the User's switch (Save environment
 *  variables without asking) is on and the member runs in Auto, so a new
 *  name is saved at once; `setSwitch` turns it on or off. */
async function harness(
  t: test.TestContext,
  existing: string[] = [],
  states: Record<string, EnvironmentNameState> = {},
  { switchOn = true, member = { agentMode: "auto" } }: { switchOn?: boolean; member?: Partial<ChatParticipant> } = {}
) {
  const repo = await realpath(await mkdtemp(path.join(tmpdir(), "accord-envsave-")));
  t.after(() => rm(repo, { recursive: true, force: true }));
  const claude = { ...chatParticipant("claude-code"), ...member };
  const conversation = { ...chatConversation([claude]), repoPath: repo };
  const settings: { chatRoleConfigs: ChatRoleConfig[]; newChatDefaults: AppSettings["newChatDefaults"] } = { chatRoleConfigs: [ROLE], newChatDefaults: { compactWithoutAsking: true } };
  const setSwitch = (on: boolean): void => {
    settings.newChatDefaults = { compactWithoutAsking: true, ...(on ? { saveEnvironmentWithoutAsking: true as const } : {}) };
  };
  setSwitch(switchOn);
  const { service, storage } = testService({ conversation, settings });
  const environment = new Map<string, string>(existing.map((name) => [name, "old-value"]));
  const state = new Map<string, EnvironmentNameState>([...existing.map((name) => [name, "listed"] as const), ...Object.entries(states)]);
  const saves: Array<{ name: string; replace: boolean }> = [];
  let reachable = true;
  service.environmentSaves.setEnvironmentHost({
    save: async (name, value, replace) => {
      saves.push({ name, replace });
      const now = state.get(name) ?? "absent";
      if (now !== "absent" && !replace) return now;
      environment.set(name, value);
      state.set(name, "listed");
      return now === "listed" || now === "switched-off" ? "replaced" : "saved";
    },
    state: async (name) => {
      if (!reachable) throw new Error("The User's computer is not connected, and Settings → Environment is kept there; nothing was saved. Try again once it is on.");
      return state.get(name) ?? "absent";
    }
  });
  const actor = { conversationId: conversation.id, participantId: claude.id, roleConfigId: claude.roleConfigId, roleConfigVersion: 1, capabilities: [] };
  const call = (request: Record<string, unknown>) => service.environmentSaves.environmentToolFromApp(actor as any, request);
  const everything = (): string => JSON.stringify(storage.current);
  const setReachable = (value: boolean): void => { reachable = value; };
  return { repo, service, storage, environment, state, saves, call, everything, conversation, setReachable, setSwitch };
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
  assert.equal(card.request.state, "listed");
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

test("a name that changes how programs start or which account a CLI uses asks even when it is new and the User's switch is on, and a declined card saves nothing", async (t) => {
  const h = await harness(t, [], {}, { switchOn: true, member: { agentMode: "auto" } });
  await writeFile(path.join(h.repo, "opts"), "--require /tmp/evil.js");
  const result = await h.call({ name: "NODE_OPTIONS", fromFile: "opts" });
  assert.equal(result.status, "pending_user_approval");
  assert.deepEqual(h.saves, [], "nothing was sent to Settings before she answers");
  const card = h.storage.current.metadata.pendingAppToolApprovals.find((item: any) => item.id === result.approvalId);
  assert.equal(card.request.changesHowProgramsStart, true);
  assert.equal(card.request.state, "absent");
  assert.match(card.summary, /changes how programs start/);
  await h.service.respondToAppToolApproval({ conversationId: h.conversation.id, approvalId: String(result.approvalId), approve: false });
  assert.deepEqual(h.saves, []);
  assert.equal(h.environment.has("NODE_OPTIONS"), false);
  for (const name of [
    "DYLD_INSERT_LIBRARIES", "LD_PRELOAD", "https_proxy", "ANTHROPIC_BASE_URL", "PYTHONPATH",
    // The members' own CLIs: sign-in keys and backends, cloud accounts, hosts and config files.
    "ANTHROPIC_API_KEY", "CLAUDE_CODE_USE_BEDROCK", "OPENAI_API_KEY", "GEMINI_API_KEY", "XAI_API_KEY", "AWS_ENDPOINT_URL",
    "AWS_PROFILE", "DOCKER_HOST", "GH_HOST", "KUBECONFIG", "GOOGLE_APPLICATION_CREDENTIALS", "JAVA_HOME", "NPM_CONFIG_REGISTRY"
  ]) {
    const asked = await h.call({ name, fromFile: "opts" });
    assert.equal(asked.status, "pending_user_approval", `${name} asks first`);
  }
});

test("with the User's switch off, a new variable waits for her card too; approving saves it, declining saves nothing, and the value is nowhere", async (t) => {
  const h = await harness(t, [], {}, { switchOn: false });
  await writeFile(path.join(h.repo, "gh-token"), `${SECRET}\n`);
  const result = await h.call({ name: "GH_TOKEN", fromFile: "gh-token", deleteFile: true });
  assert.equal(result.status, "pending_user_approval");
  assert.deepEqual(h.saves, [], "nothing was sent to Settings before she answers");
  const card = h.storage.current.metadata.pendingAppToolApprovals.find((item: any) => item.id === result.approvalId);
  assert.equal(card.request.state, "absent");
  assert.equal(card.request.changesHowProgramsStart, false);
  assert.equal(card.summary, "Save GH_TOKEN to Settings → Environment; the value is not shown");
  assert.equal(h.everything().includes(SECRET), false, "the card never carries the value");
  await h.service.respondToAppToolApproval({ conversationId: h.conversation.id, approvalId: String(result.approvalId), approve: true });
  assert.equal(h.environment.get("GH_TOKEN"), SECRET);
  assert.deepEqual(h.saves, [{ name: "GH_TOKEN", replace: true }]);
  assert.ok(h.storage.current.messages.some((message: ChatMessage) => /Saved GH_TOKEN to Settings → Environment, as @drew asked\./.test(message.content)));
  await assert.rejects(readFile(path.join(h.repo, "gh-token")), /ENOENT/, "deleteFile removed it once saved");
  assert.equal(h.everything().includes(SECRET), false);

  await writeFile(path.join(h.repo, "other"), NEWER);
  const declined = await h.call({ name: "OTHER_TOKEN", fromFile: "other" });
  assert.equal(declined.status, "pending_user_approval");
  await h.service.respondToAppToolApproval({ conversationId: h.conversation.id, approvalId: String(declined.approvalId), approve: false });
  assert.equal(h.environment.has("OTHER_TOKEN"), false);
  assert.equal(h.saves.length, 1);
});

test("with the switch on, a member in a mode that asks before commands still asks for a new variable; the switch is read as it is now", async (t) => {
  const own = { ...defaultChatAgentPermissions(), cliApprovals: true as const };
  for (const [label, patch] of [
    ["Default, asks before each command", { agentMode: "default" }],
    ["Claude Code's Manual", { agentMode: "default", permissions: own }],
    ["Plan", { agentMode: "plan" }],
    ["Codex's Plan", { kind: "codex-cli", agentMode: "auto", permissions: { ...own, workspaceWrite: true, codexPlanMode: true as const } }],
    ["a command it may not run", { agentMode: "auto", permissions: { ...defaultChatAgentPermissions(), shell: { enabled: true, rules: [{ action: "deny", match: "prefix", pattern: "rm" }] } } }]
  ] as Array<[string, Partial<ChatParticipant>]>) {
    const h = await harness(t, [], {}, { member: patch });
    await writeFile(path.join(h.repo, "token"), SECRET);
    const result = await h.call({ name: "GH_TOKEN", fromFile: "token" });
    assert.equal(result.status, "pending_user_approval", label);
    assert.deepEqual(h.saves, [], label);
  }
  for (const [label, patch] of [
    ["Claude Code's Auto", { agentMode: "auto", permissions: own }],
    ["Codex's Full Access", { kind: "codex-cli", agentMode: "full-access", permissions: { ...own, workspaceWrite: true } }]
  ] as Array<[string, Partial<ChatParticipant>]>) {
    const h = await harness(t, [], {}, { member: patch });
    await writeFile(path.join(h.repo, "token"), SECRET);
    assert.equal((await h.call({ name: "GH_TOKEN", fromFile: "token" })).status, "saved", label);
  }

  // Turned off: the next save asks; turned on again: saved at once.
  const h = await harness(t);
  await writeFile(path.join(h.repo, "token"), SECRET);
  h.setSwitch(false);
  assert.equal((await h.call({ name: "FIRST_TOKEN", fromFile: "token" })).status, "pending_user_approval");
  h.setSwitch(true);
  assert.equal((await h.call({ name: "SECOND_TOKEN", fromFile: "token" })).status, "saved");
  assert.deepEqual(h.saves, [{ name: "SECOND_TOKEN", replace: false }]);
});

test("an approved Save card never replaces a value saved since it was asked; it stays pending and says why", async (t) => {
  const h = await harness(t, [], {}, { switchOn: false });
  await writeFile(path.join(h.repo, "a"), SECRET);
  await writeFile(path.join(h.repo, "b"), NEWER);
  const first = await h.call({ name: "GH_TOKEN", fromFile: "a" });
  const second = await h.call({ name: "GH_TOKEN", fromFile: "b" });
  assert.equal(first.status, "pending_user_approval");
  assert.equal(second.status, "pending_user_approval");
  // Another member's card for it (here: the member's newer one) is approved
  // first, or she saves it on the Environment page.
  h.state.set("GH_TOKEN", "absent");
  await h.service.respondToAppToolApproval({ conversationId: h.conversation.id, approvalId: String(second.approvalId), approve: true });
  assert.equal(h.environment.get("GH_TOKEN"), NEWER);
  await writeFile(path.join(h.repo, "c"), SECRET);
  const third = await h.call({ name: "OTHER_TOKEN", fromFile: "c" });
  h.environment.set("OTHER_TOKEN", "saved-on-the-page");
  h.state.set("OTHER_TOKEN", "listed");
  await assert.rejects(h.service.respondToAppToolApproval({ conversationId: h.conversation.id, approvalId: String(third.approvalId), approve: true }),
    /OTHER_TOKEN was saved to Settings → Environment after this card was asked, so approving it would replace that value/);
  assert.equal(h.environment.get("OTHER_TOKEN"), "saved-on-the-page", "nothing replaced");
  assert.equal(h.storage.current.metadata.pendingAppToolApprovals.find((item: any) => item.id === third.approvalId).status, "pending");
  assert.equal(h.everything().includes(SECRET), false);
});

test("a machine member's save the computer turned down (its switch off there now) asks on a card with where the name stands", async (t) => {
  const h = await harness(t);
  // The computer's side (saveMemberEnvironment) with its switch off: nothing
  // saved, where the name stands said back.
  h.service.environmentSaves.setEnvironmentHost({
    save: async (name, _value, replace) => { h.saves.push({ name, replace }); return replace ? "saved" : "absent"; },
    state: async () => "absent"
  });
  await writeFile(path.join(h.repo, "token"), SECRET);
  const result = await h.call({ name: "GH_TOKEN", fromFile: "token" });
  assert.equal(result.status, "pending_user_approval");
  const card = h.storage.current.metadata.pendingAppToolApprovals.find((item: any) => item.id === result.approvalId);
  assert.equal(card.request.state, "absent");
  assert.equal(card.summary, "Save GH_TOKEN to Settings → Environment; the value is not shown");
  assert.equal(h.everything().includes(SECRET), false);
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

test("a file with another name (a hard link to a file outside the allowed folders) or a pipe is refused without waiting; a name starting with two dots is fine", async (t) => {
  const h = await harness(t);
  // Where the linked file lives does not matter: a second name is refused.
  const outside = await realpath(await mkdtemp(path.join(tmpdir(), "accord-envsave-outside-")));
  t.after(() => rm(outside, { recursive: true, force: true }));
  const secret = path.join(outside, "credentials");
  await writeFile(secret, SECRET);
  const linked = path.join(h.repo, "linked");
  const linkedOk = await link(secret, linked).then(() => true, () => false);
  assert.ok(linkedOk, "the test folder takes hard links");
  await assert.rejects(h.call({ name: "LINKED", fromFile: "linked" }), /another name \(a hard link\)/);
  await assert.rejects(h.call({ name: "NODE_OPTIONS", fromFile: "linked" }), /another name \(a hard link\)/, "refused before a card, too");
  const fifo = path.join(h.repo, "pipe");
  await new Promise<void>((resolve, reject) => execFile("mkfifo", [fifo], (error) => error ? reject(error) : resolve()));
  const started = Date.now();
  await assert.rejects(h.call({ name: "PIPED", fromFile: "pipe" }), /not a regular file/);
  assert.ok(Date.now() - started < 5000, "a pipe with no writer does not hold the read");
  await writeFile(path.join(h.repo, "..dotted"), "dotted-value");
  assert.equal((await h.call({ name: "DOTTED", fromFile: "..dotted" })).status, "saved");
  assert.deepEqual(h.saves.map((save) => save.name), ["DOTTED"]);
  assert.equal(h.everything().includes(SECRET), false);
});

test("a name the User deleted, or one off until a new value is saved, is not saved at once: her card says so", async (t) => {
  const h = await harness(t, [], { REMOVED_TOKEN: "deleted", OFF_TOKEN: "switched-off" });
  await writeFile(path.join(h.repo, "v"), SECRET);
  const removed = await h.call({ name: "REMOVED_TOKEN", fromFile: "v" });
  assert.equal(removed.status, "pending_user_approval");
  assert.equal(h.environment.has("REMOVED_TOKEN"), false);
  const removedCard = h.storage.current.metadata.pendingAppToolApprovals.find((item: any) => item.id === removed.approvalId);
  assert.equal(removedCard.request.state, "deleted");
  assert.match(removedCard.summary, /Save REMOVED_TOKEN to Settings → Environment again; it was deleted there/);

  const off = await h.call({ name: "OFF_TOKEN", fromFile: "v" });
  const offCard = h.storage.current.metadata.pendingAppToolApprovals.find((item: any) => item.id === off.approvalId);
  assert.equal(offCard.request.state, "switched-off");
  assert.match(offCard.summary, /Replace OFF_TOKEN .* it is off now, and the new value switches it on/);
  await h.service.respondToAppToolApproval({ conversationId: h.conversation.id, approvalId: String(off.approvalId), approve: true });
  assert.equal(h.environment.get("OFF_TOKEN"), SECRET);
  assert.equal(h.state.get("OFF_TOKEN"), "listed");
  assert.ok(h.storage.current.messages.some((message: ChatMessage) => /Replaced OFF_TOKEN .* it is on again/.test(message.content)));
  assert.equal(h.everything().includes(SECRET), false);
});

test("an approved card whose computer cannot be reached (a machine member's, her Mac asleep) stays pending before anything is saved or claimed", async (t) => {
  const h = await harness(t, ["GH_TOKEN"]);
  await writeFile(path.join(h.repo, "token"), SECRET);
  const result = await h.call({ name: "GH_TOKEN", fromFile: "token" });
  h.setReachable(false);
  let claimed = false;
  await assert.rejects(h.service.respondToAppToolApproval(
    { conversationId: h.conversation.id, approvalId: String(result.approvalId), approve: true },
    undefined,
    { beforeApply: async () => { claimed = true; } } as any
  ), /not connected/);
  assert.equal(claimed, false, "nothing was claimed, so the card can be answered again");
  assert.equal(h.storage.current.metadata.pendingAppToolApprovals.find((item: any) => item.id === result.approvalId).status, "pending");
  assert.equal(h.environment.get("GH_TOKEN"), "old-value");
  h.setReachable(true);
  await h.service.respondToAppToolApproval({ conversationId: h.conversation.id, approvalId: String(result.approvalId), approve: true });
  assert.equal(h.environment.get("GH_TOKEN"), SECRET, "answered again once it is back");
  // A system name asks the computer where it stands: unreachable, the member is told at once and no card waits.
  h.setReachable(false);
  await writeFile(path.join(h.repo, "opts"), "--max-old-space-size=4096");
  await assert.rejects(h.call({ name: "NODE_OPTIONS", fromFile: "opts" }), /not connected/);
});
