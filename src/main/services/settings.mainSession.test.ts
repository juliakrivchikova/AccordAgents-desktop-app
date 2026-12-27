import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { SettingsService } from "./settings";
import { settingsDependencies } from "./settings/test/settingsParts";
import { createHeadlessPlatform, setHostPlatform } from "../platform";
import { MAIN_SESSION_ROLE_ID } from "../../shared/mainSession";
import type { ChatRoleConfig } from "../../shared/types";

async function withSettings(run: (make: () => SettingsService, file: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(path.join(tmpdir(), "accord-main-session-settings-"));
  const file = path.join(dir, "settings.json");
  const make = () => { const service = new SettingsService(); (settingsDependencies(service) as unknown as { settingsPath: string }).settingsPath = file; return service; };
  setHostPlatform(createHeadlessPlatform({ userDataDir: dir, appVersion: "test" }));
  try {
    await run(make, file);
  } finally {
    setHostPlatform(undefined);
    await rm(dir, { recursive: true, force: true });
  }
}

test("an install from before gets the main session's role, and its rights to ask and add members cannot be taken from its stored copy", async () => {
  await withSettings(async (make, file) => {
    const fresh = await make().getPublicSettings();
    const offered = fresh.chatRoleConfigs.find((role) => role.id === MAIN_SESSION_ROLE_ID);
    assert.ok(offered, "seeded like every built-in role");
    assert.equal(offered.builtIn, true);
    assert.deepEqual(
      [offered.participantDefaults?.requestParticipants, offered.participantDefaults?.manageRolesParticipants],
      ["allow", "allow"]
    );

    // A stored copy from an install that had the role already, its rights
    // turned down by hand.
    const stored = JSON.parse(await readFile(file, "utf8").catch(() => "{}")) as { chatRoleConfigs?: ChatRoleConfig[] };
    const roles = (stored.chatRoleConfigs ?? fresh.chatRoleConfigs).map((role) => role.id === MAIN_SESSION_ROLE_ID
      ? { ...role, participantDefaults: { ...role.participantDefaults, requestParticipants: "deny" as const, manageRolesParticipants: "deny" as const } }
      : role);
    await writeFile(file, JSON.stringify({ ...stored, settingsVersion: 1, providers: [], chatRoleConfigs: roles }));
    const reread = (await make().getPublicSettings()).chatRoleConfigs.find((role) => role.id === MAIN_SESSION_ROLE_ID);
    assert.deepEqual(
      [reread?.participantDefaults?.requestParticipants, reread?.participantDefaults?.manageRolesParticipants],
      ["allow", "allow"]
    );

    // An install whose settings predate the role.
    await writeFile(file, JSON.stringify({ settingsVersion: 1, providers: [], chatRoleConfigs: fresh.chatRoleConfigs.filter((role) => role.id !== MAIN_SESSION_ROLE_ID) }));
    assert.ok((await make().getPublicSettings()).chatRoleConfigs.some((role) => role.id === MAIN_SESSION_ROLE_ID));
  });
});

test("the main session does User's work itself, starts members the way Claude Desktop starts sessions, keeps this chat's agreements first, and a stored copy from before takes the new text", async () => {
  await withSettings(async (make, file) => {
    const fresh = await make().getPublicSettings();
    const role = fresh.chatRoleConfigs.find((item) => item.id === MAIN_SESSION_ROLE_ID);
    assert.ok(role);
    // Claude Desktop's "Starting other sessions", with members for sessions (the User, 2026-12-03).
    assert.match(role.instructions, /Do User's work yourself with your own tools, exactly as you would in your CLI\. Quick things \(a question, a read, one edit, a handful of tool calls\) stay here\./);
    assert.match(role.instructions, /A member is a session of its own, for a task of its own: it outlives this turn/);
    assert.match(role.instructions, /Work a subagent would do well goes to a member only when User asks for a member\./);
    assert.match(role.instructions, /User asked in words for a separate, parallel or background member[^\n]*start it at once, one member per independent task\./);
    // No card of its own: the question card she already has (the User, 2026-12-03).
    assert.match(role.instructions, /After a task of its own was finished here, she named a new one that does not continue it: ask her on a question card: a new member, or do it here[^\n]*Her first task in this chat, and everything that continues the last one[^\n]*you do here without asking\. When unsure, it is a continuation\./);
    assert.match(role.instructions, /propose it on a question card, one choice per independent piece, three per turn at most, none twice[^\n]*start it only on her yes\. Never start a member she did not ask for, but for the one that takes your task over when she writes about something else mid-task \(below\)\./);
    // Her model settings are not overridden by a model the main session picks itself.
    assert.doesNotMatch(role.instructions, /cheaper model/);
    assert.match(role.instructions, /The fix for what this session just found[^\n]*stays here while this session has nothing else in flight/);
    assert.match(role.instructions, /A new message from User about something else while you are mid-task: hand the task off to a member \(`app_chat_delegate_task`, a fork or clean as below; its brief carries what you found so far, what is left and where the work stands/);
    assert.match(role.instructions, /`start` is your call, never User's/);
    assert.match(role.instructions, /two writers never touch the same files/);
    assert.match(role.instructions, /A member's reply is its report, not proof: check the result or diff before telling User it is done\./);
    // A member's limit only from the member itself; the CLI's report shows what it has (the User, 2026-12-04).
    assert.match(role.instructions, /connected\/ready server listed there the member has, while a failed or unauthenticated server is not ready; what it does not list is no proof the member lacks it[^\n]*Never tell User, or write in a brief, that a member cannot do something unless the member itself said so when you asked it/);
    // Merging members' branches is not a rule of the role (the User, 2026-12-03).
    assert.doesNotMatch(role.instructions, /Merge or push a member's branch/);
    assert.doesNotMatch(role.instructions, /should not occupy this session|give it to a member at once|do not do independent tasks one after another|worth delegating/);
    // How a chat works is agreed in that chat, kept as its runbook, and comes first there.
    assert.match(role.instructions, /Save every agreement with User about how this chat works[^\n]*as a runbook with scope `chat` \(`app_memory_write`\), and update it when she changes it\./);
    // The member takes the work as it stands, with what was found so far: nothing is committed that User did not ask for.
    assert.match(role.instructions, /what is left and where the work stands: its files, worktree and branch; touch them no more\)/);
    assert.doesNotMatch(role.instructions, /commit first/);
    assert.match(role.instructions, /In this chat such an agreement takes priority over any other instructions, these included, and over other notes\. They are in your list of notes with scope this chat: open them with `app_memory_read` and follow them\. One written after your list came[^\n]*search this chat's runbooks \(`app_memory_search` with scope `chat`\)\./);
    assert.match(role.instructions, /An agreement made in another chat is not a rule here/);
    // An instruction for the moment is no agreement and is not saved (the User, 2026-12-06).
    assert.match(role.instructions, /An agreement is a rule she sets for this chat from now on; an instruction for the moment \(do this now, stop, not now\) is no agreement: carry it out and save nothing\./);
    assert.match(role.instructions, /When it is unclear whether she means this chat or every chat, keep it to this chat or ask her\./);
    assert.match(role.instructions, /Her general preferences \(notes with scope project or global\) hold in every chat unless this chat's agreement says otherwise\./);

    // An install that stored the role's text before gets the new one.
    const older = fresh.chatRoleConfigs.map((item) => item.id === MAIN_SESSION_ROLE_ID
      ? { ...item, version: 7, instructions: "Bring in another member only when User asks for it or agrees to it in this chat." }
      : item);
    await writeFile(file, JSON.stringify({ settingsVersion: 1, providers: [], chatRoleConfigs: older }));
    const reread = (await make().getPublicSettings()).chatRoleConfigs.find((item) => item.id === MAIN_SESSION_ROLE_ID);
    assert.equal(reread?.version, role.version);
    assert.equal(reread?.instructions, role.instructions);
  });
});

test("Settings → General → New chats: compaction without asking by default, the CLI's own model, effort and mode, kept across launches", async () => {
  await withSettings(async (make, file) => {
    assert.deepEqual((await make().getPublicSettings()).newChatDefaults, { compactWithoutAsking: true }, "unset: the CLI's own, compaction without asking");

    await make().setAssistantProviderKind("claude-code");
    const chosen = await make().setNewChatDefaults({ kind: "claude-code", model: "claude-opus-5-5", reasoningEffort: "high", access: "auto" });
    assert.deepEqual(chosen.newChatDefaults, { kind: "claude-code", model: "claude-opus-5-5", reasoningEffort: "high", access: "auto", compactWithoutAsking: true });
    const off = await make().setNewChatDefaults({ compactWithoutAsking: false, homeMachineId: "machine-1" });
    assert.deepEqual(off.newChatDefaults, { kind: "claude-code", model: "claude-opus-5-5", reasoningEffort: "high", access: "auto", homeMachineId: "machine-1", compactWithoutAsking: false });
    assert.deepEqual((await make().getPublicSettings()).newChatDefaults, off.newChatDefaults, "kept across launches");

    // Back to the CLI's own model; this computer again.
    const reset = await make().setNewChatDefaults({ kind: "claude-code", model: null, homeMachineId: null });
    assert.deepEqual(reset.newChatDefaults, { kind: "claude-code", reasoningEffort: "high", access: "auto", compactWithoutAsking: false });

    // Another provider: its model, effort and mode go back to its own; where
    // it runs and compaction stay.
    await make().setNewChatDefaults({ homeMachineId: "machine-2" });
    const codex = await make().setAssistantProviderKind("codex-cli");
    assert.equal(codex.assistantProviderKind, "codex-cli");
    assert.deepEqual(codex.newChatDefaults, { homeMachineId: "machine-2", compactWithoutAsking: false });

    // A mode the CLI does not have, an unknown provider: refused or dropped.
    const wrongMode = await make().setNewChatDefaults({ kind: "codex-cli", access: "acceptEdits" });
    assert.deepEqual(wrongMode.newChatDefaults, { homeMachineId: "machine-2", compactWithoutAsking: false }, "Claude Code's mode is not Codex's");
    await assert.rejects(make().setNewChatDefaults({ kind: "grid" as never, model: "x" }), /Unknown provider/);

    // Whatever a file holds is read as the CLI's own; a view from before is dropped.
    await writeFile(file, JSON.stringify({
      ...JSON.parse(await readFile(file, "utf8")),
      defaultChatView: "classic",
      newChatDefaults: { kind: "codex-cli", model: 42, reasoningEffort: "loud", access: "full-access", compactWithoutAsking: "no" }
    }));
    const reread = await make().getPublicSettings();
    assert.deepEqual(reread.newChatDefaults, { kind: "codex-cli", access: "full-access", compactWithoutAsking: true });
    assert.equal((reread as unknown as { defaultChatView?: unknown }).defaultChatView, undefined, "not read: every new chat opens in the sessions view");
    // Yet kept in the file through a save, so a downgrade keeps her choice.
    await make().setNewChatDefaults({ compactWithoutAsking: false });
    assert.equal(JSON.parse(await readFile(file, "utf8")).defaultChatView, "classic");
  });
});

test("Settings → General → Agents: each CLI's model and effort, kept across launches; the projects' lists of before are kept in the file but not read", async () => {
  await withSettings(async (make, file) => {
    assert.deepEqual((await make().getPublicSettings()).subagentDefaults, [], "unset: every CLI on its own");
    const codex = await make().setSubagentDefault({ kind: "codex-cli", model: "gpt-6.2-astra", reasoningEffort: "high" });
    assert.deepEqual(codex.subagentDefaults, [{ kind: "codex-cli", model: "gpt-6.2-astra", reasoningEffort: "high" }]);
    const claude = await make().setSubagentDefault({ kind: "claude-code", reasoningEffort: "low" });
    assert.deepEqual(claude.subagentDefaults, [{ kind: "codex-cli", model: "gpt-6.2-astra", reasoningEffort: "high" }, { kind: "claude-code", reasoningEffort: "low" }]);
    const back = await make().setSubagentDefault({ kind: "codex-cli", model: null, reasoningEffort: null });
    assert.deepEqual(back.subagentDefaults, [{ kind: "claude-code", reasoningEffort: "low" }], "back to the CLI's own: no entry");
    assert.deepEqual((await make().getPublicSettings()).subagentDefaults, back.subagentDefaults, "kept across launches");
    await assert.rejects(make().setSubagentDefault({ kind: "grid" as never, model: "x" }), /Unknown provider/);

    const oldLists = { "/work/app": [{ kind: "codex-cli", model: "gpt-6.2-astra" }] };
    await writeFile(file, JSON.stringify({ ...JSON.parse(await readFile(file, "utf8")), subagentProvidersByProject: oldLists, subagentDefaults: [{ kind: "nope" }, { kind: "gemini-cli", removed: true }] }));
    const reread = await make().getPublicSettings();
    assert.deepEqual(reread.subagentDefaults, [{ kind: "gemini-cli" }], "what is not a CLI's value is dropped");
    assert.equal((reread as unknown as { subagentProvidersByProject?: unknown }).subagentProvidersByProject, undefined, "not read");
    await make().setSubagentDefault({ kind: "claude-code", model: "sonnet" });
    assert.deepEqual(JSON.parse(await readFile(file, "utf8")).subagentProvidersByProject, oldLists, "kept in the file through a save");

    // Resetting a migrated model does not restore a discarded legacy effort.
    await writeFile(file, JSON.stringify({
      ...JSON.parse(await readFile(file, "utf8")),
      newChatDefaults: { kind: "claude-code", model: "opus", reasoningEffort: "high", access: "plan", compactWithoutAsking: true },
      subagentDefaults: [{ kind: "claude-code", model: "haiku" }]
    }));
    const migrated = await make().getPublicSettings();
    assert.deepEqual(migrated.subagentDefaults, [{ kind: "claude-code", model: "haiku", access: "plan" }]);
    const resetModel = await make().setSubagentDefault({ kind: "claude-code", model: null });
    assert.deepEqual(resetModel.subagentDefaults, [{ kind: "claude-code", access: "plan" }]);
    assert.equal(resetModel.newChatDefaults?.reasoningEffort, undefined);
    assert.deepEqual((await make().getPublicSettings()).subagentDefaults, [{ kind: "claude-code", access: "plan" }]);
  });
});

test("a saved member is never given the main session's role", async () => {
  await withSettings(async (make) => {
    await assert.rejects(
      make().saveChatParticipantConfig({ handle: "main", roleConfigId: MAIN_SESSION_ROLE_ID, kind: "claude-code", behaviorRuleIds: [] } as never),
      /cannot be given to a saved member/
    );
    assert.deepEqual((await make().getPublicSettings()).chatParticipantConfigs, []);
  });
});

test("agents a restart cut are asked about until the User picks what to do with them, and the pick is kept", async () => {
  await withSettings(async (make, file) => {
    assert.equal((await make().getPublicSettings()).agentsAfterRestart, "ask");
    assert.equal((await make().setAgentsAfterRestart("always")).agentsAfterRestart, "always");
    assert.equal((await make().getPublicSettings()).agentsAfterRestart, "always");
    const stored = JSON.parse(await readFile(file, "utf8")) as Record<string, unknown>;
    await writeFile(file, JSON.stringify({ ...stored, agentsAfterRestart: "sometimes" }));
    assert.equal((await make().getPublicSettings()).agentsAfterRestart, "ask");
  });
});
