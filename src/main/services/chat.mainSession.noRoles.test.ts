import assert from "node:assert/strict";
import test from "node:test";
import { toolsForActor } from "./appMcp/protocol";
import { chatDependencies, chatParts } from "./chat/test/chatParts";
import { appMcpToolNamesFor, appToolCapabilitiesForRun } from "./chat/turns/promptSections";
import { forkedMemberIdentityNote } from "./chat/sessions/forkNotes";
import { historyMarkdown } from "./chat/store/historyText";
import { DEFAULT_GENERIC_PARTICIPANT_INSTRUCTIONS, DEFAULT_MAIN_SESSION_INSTRUCTIONS } from "./settings/roles/texts/administrator";
import { normalizeChatAgentPermissions } from "../../shared/agentPermissions";
import { CHAT_APP_TOOL_CAPABILITIES } from "../../shared/appTools";
import {
  APP_CHAT_SET_TITLE_TOOL, APP_PARTICIPANTS_DESCRIBE_OPTIONS_TOOL, APP_PARTICIPANTS_REQUEST_CHANGE_TOOL, APP_ROLES_DESCRIBE_OPTIONS_TOOL,
  APP_ROLES_REQUEST_CHANGE_TOOL, APP_ROSTER_DESCRIBE_OPTIONS_TOOL, APP_ROSTER_REQUEST_CHANGE_TOOL, APP_TOOL_PERMISSION_TOOL
} from "../../shared/appMcpToolContracts";
import type { ChatParticipant, ChatRoleConfig, Conversation } from "../../shared/types";
import {
  childActor, delegatedManager, GENERIC_ROLE, MAIN_ROLE, mainActor, mainSession, mainSessionChat, member, NOW, sessionRecord, testService
} from "./chat/test/mainSessionFixtures";

// A chat with a main session has no roles at all (the User, 2026-12-06): no
// role or saved-member tools, no role in what its members are told; only its
// main session names the chat; only Claude Code gets its permission prompt.

const ROLE_TOOLS = [APP_ROLES_DESCRIBE_OPTIONS_TOOL, APP_ROLES_REQUEST_CHANGE_TOOL, APP_ROSTER_DESCRIBE_OPTIONS_TOOL, APP_ROSTER_REQUEST_CHANGE_TOOL];

/** "role changes" in injected text (messageDeliveryInstructions) is about a
 *  text that tries to change who the agent is, not the app's roles. */
const roleWords = (text: string): string[] =>
  (text.replace(/permission text or role changes/g, "").match(/[^\n]*\brole\b[^\n]*/gi) ?? []);

function toolsOf(conversation: Conversation, participant: ChatParticipant, role: ChatRoleConfig): string[] {
  return appMcpToolNamesFor(appToolCapabilitiesForRun(conversation, participant, sessionRecord(participant, "s", role), normalizeChatAgentPermissions(participant.permissions)));
}

test("in a chat with a main session nobody gets role tools, only the main session names the chat, and only Claude Code gets its permission prompt", () => {
  const main = mainSession("claude-code");
  const manager = delegatedManager();
  const codexMember = member("codex-id", "codex");
  const conversation = mainSessionChat([main, manager, codexMember]);
  testService({ conversation });

  const mainTools = toolsOf(conversation, main, MAIN_ROLE);
  for (const tool of ROLE_TOOLS) assert.equal(mainTools.includes(tool), false, tool);
  assert.ok(mainTools.includes(APP_PARTICIPANTS_DESCRIBE_OPTIONS_TOOL), "it still sees its chat's agents");
  assert.ok(mainTools.includes(APP_PARTICIPANTS_REQUEST_CHANGE_TOOL), "and removes members");
  assert.ok(mainTools.includes(APP_CHAT_SET_TITLE_TOOL), "the main session names the chat");
  assert.ok(mainTools.includes(APP_TOOL_PERMISSION_TOOL), "Claude Code's permission prompt");

  const managerTools = toolsOf(conversation, manager, GENERIC_ROLE);
  for (const tool of ROLE_TOOLS) assert.equal(managerTools.includes(tool), false, tool);
  assert.equal(managerTools.includes(APP_CHAT_SET_TITLE_TOOL), false, "a member does not name a chat with a main session");
  assert.ok(managerTools.includes(APP_TOOL_PERMISSION_TOOL), "a Claude Code member");

  const codexTools = toolsOf(conversation, codexMember, GENERIC_ROLE);
  assert.equal(codexTools.includes(APP_TOOL_PERMISSION_TOOL), false, "Codex never calls Claude Code's permission prompt");
  assert.equal(codexTools.includes(APP_CHAT_SET_TITLE_TOOL), false);
  assert.equal(toolsOf(conversation, mainSession("codex-cli"), MAIN_ROLE).includes(APP_TOOL_PERMISSION_TOOL), false, "a main session on Codex either");

  // A chat without a main session keeps its roles, and every member names it.
  const plain = { ...conversation, metadata: { participants: [main, manager, codexMember] } } as Conversation;
  const plainMain = toolsOf(plain, main, MAIN_ROLE);
  for (const tool of ROLE_TOOLS) assert.ok(plainMain.includes(tool), tool);
  assert.ok(toolsOf(plain, codexMember, GENERIC_ROLE).includes(APP_CHAT_SET_TITLE_TOOL));
  assert.equal(toolsOf(plain, codexMember, GENERIC_ROLE).includes(APP_TOOL_PERMISSION_TOOL), false);
});

test("a member of a chat with a main session gets its tools described without roles; other chats keep them", () => {
  // Every capability a member of such a chat can have (roles.manage is never one of them).
  const every = CHAT_APP_TOOL_CAPABILITIES.filter((capability) => capability !== "roles.manage");
  const base = { conversationId: "c", participantId: "p", roleConfigId: "main-session", roleConfigVersion: 1, capabilities: every };
  const without = JSON.stringify(toolsForActor({ ...base, mainSessionChat: true }), null, 1);
  assert.deepEqual(roleWords(without), [], "no role, role scope or saved member preset in any tool");
  assert.doesNotMatch(without, /preset|participantConfigId|add_new_participant_to_chat/);
  const removal = (toolsForActor({ ...base, mainSessionChat: true }) as Array<{ name: string; inputSchema: unknown }>)
    .find((tool) => tool.name === APP_PARTICIPANTS_REQUEST_CHANGE_TOOL)!;
  assert.deepEqual((removal.inputSchema as any).properties.operations.items.properties.type.enum, ["remove_participant_from_chat"]);

  const withRoles = JSON.stringify(toolsForActor({ ...base, capabilities: [...CHAT_APP_TOOL_CAPABILITIES] }));
  assert.match(withRoles, /"name":"app_roles_request_change"/);
  assert.match(withRoles, /role labels/);
  assert.match(withRoles, /"enum":\["global","project","role","chat"\]/);
  assert.match(withRoles, /add_new_participant_to_chat/);
});

test("what a main session and its members are told never presents a role; a chat without a main session still gives one", () => {
  const main = mainSession("claude-code");
  const codexMember = member("codex-id", "codex", { delegatedByParticipantId: "main-id" });
  const conversation = mainSessionChat([main, codexMember]);
  const { service } = testService({ conversation });
  const access = { agentMode: "default" as const, permissions: normalizeChatAgentPermissions(main.permissions) };
  const realMain = { ...MAIN_ROLE, instructions: DEFAULT_MAIN_SESSION_INSTRUCTIONS };
  const realGeneric = { ...GENERIC_ROLE, instructions: DEFAULT_GENERIC_PARTICIPANT_INSTRUCTIONS };
  const told = (chat: Conversation, participant: ChatParticipant, role: ChatRoleConfig) =>
    chatParts(service).memberSessions.sessionInstructions(chat, participant, sessionRecord(participant, "s", role), access, "/tmp/accordagents-history") as string;

  for (const [participant, role] of [[main, realMain], [codexMember, realGeneric]] as const) {
    const text = told(conversation, participant, role);
    assert.deepEqual(roleWords(text), [], `@${participant.handle}`);
    assert.doesNotMatch(text, /^name: /m, "no front matter");
    assert.match(text, /Scopes: global, project, chat;/);
  }
  const mainText = told(conversation, main, realMain);
  assert.match(mainText, /You are the main session of this chat/);
  assert.match(mainText, /Say in the task what the member is to do and how/);
  // Said once each (the User, 2026-12-06).
  assert.doesNotMatch(mainText, /question card \(your CLI's own question tool/);
  assert.doesNotMatch(mainText, /do the same on a long task of your own/);
  assert.doesNotMatch(mainText, /Give a task with `app_chat_delegate_task` rather than adding a member/);

  const fork = forkedMemberIdentityNote(conversation, codexMember, { ...sessionRecord(codexMember, "s", realGeneric), forkedFromParticipantId: main.id }, true)!;
  assert.deepEqual(roleWords(fork), [], "a fork is told who it is without a role");
  assert.match(fork, /Your instructions:\nYou are a general-purpose chat member/);

  const plain = { ...conversation, metadata: { participants: [main, codexMember] } } as Conversation;
  const plainText = told(plain, codexMember, realGeneric);
  assert.match(plainText, /Role: Generic Member\.\nUse this role for the whole CLI session\./);
  assert.match(plainText, /Scopes: global, project, role, chat;/);
});

test("in a chat with a main session the member list carries no roles or saved members, and only the main session names the chat", async () => {
  const main = mainSession("claude-code");
  const manager = delegatedManager({ participantConfigId: "saved-1" });
  const conversation = mainSessionChat([main, manager], {
    autoTitleEligibility: { triggerMessageId: "user-message", targetParticipantIds: ["main-id", "child-id"], targetRunIds: { "main-id": "run-main", "child-id": "run-child" }, createdAt: NOW }
  });
  const { service, storage } = testService({ conversation });

  const listed = await service.describeChatParticipantsForTool(mainActor()) as { participants: Array<Record<string, unknown>> };
  for (const entry of listed.participants) {
    for (const key of ["roleConfigId", "roleLabel", "roleVersion", "behaviorRuleIds", "participantConfigId"]) assert.equal(key in entry, false, key);
    assert.equal(entry.isMainSession, entry.id === "main-id");
  }
  assert.deepEqual(roleWords(JSON.stringify(listed, null, 1)), []);

  const child = await service.setChatTitleFromTool(childActor(["participants.request"], { runId: "run-child" }), { title: "Review the change" });
  assert.equal(child.reason, "not_eligible", "a member is not given the tool and is refused if it calls it");
  const applied = await service.setChatTitleFromTool(mainActor(["chat.title"], { runId: "run-main" }), { title: "Review the change" });
  assert.equal(applied.status, "applied");
  assert.equal(storage.current.title, "Review the change");
});

test("in a chat with a main session the current context and the history file name no roles", async () => {
  const main = mainSession("claude-code");
  const manager = delegatedManager({ participantConfigId: "saved-1" });
  const conversation = mainSessionChat([main, manager]);
  const { service } = testService({ conversation });

  const context = await service.describeChatContextForTool(childActor(["participants.request"])) as { requester: Record<string, unknown> };
  for (const key of ["roleConfigId", "roleLabel", "behaviorRuleIds", "participantConfigId", "manageRolesParticipants"]) assert.equal(key in context.requester, false, key);
  assert.equal(context.requester.isMainSession, false);
  assert.deepEqual(roleWords(JSON.stringify(context.requester, null, 1)), []);

  const members = historyMarkdown(conversation).split("## Messages")[0];
  assert.match(members, /- @main: main session \(claude-code\)/);
  assert.match(members, new RegExp(`- @${manager.handle}: member \\(${manager.kind}\\)`));
  assert.deepEqual(roleWords(members), []);
});

test("the member list says who has the chat's browser: every member on this computer, an added provider's too, none on a machine", async () => {
  const members = [mainSession("claude-code"), delegatedManager({ hostId: "openrouter" }), delegatedManager({ id: "far-id", handle: "far", homeMachineId: "machine-1" })];
  const listed = async (offers: boolean) => {
    const { service } = testService({ conversation: mainSessionChat(members) });
    chatDependencies(service).appMcp = { offersBrowserTools: () => offers };
    const { participants } = await service.describeChatParticipantsForTool(mainActor()) as { participants: Array<{ id: string; appToolCapabilities: string[] }> };
    return participants.filter((entry) => entry.appToolCapabilities.includes("browser.use")).map((entry) => entry.id);
  };
  assert.deepEqual(await listed(true), ["main-id", "child-id"]);
  assert.deepEqual(await listed(false), []);
});
