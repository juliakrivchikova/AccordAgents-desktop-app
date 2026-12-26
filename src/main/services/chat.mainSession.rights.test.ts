import assert from "node:assert/strict";
import test from "node:test";
import { chatDependencies, chatParts } from "./chat/test/chatParts";
import { mainSessionHandleForMember, participantForRun } from "./chat/members/identity";
import { appToolCapabilitiesForRun, handleWritingLines } from "./chat/turns/promptSections";
import { accordLaunchCardForMessage } from "../../shared/accordLaunchCard";
import { defaultChatAgentPermissions, normalizeChatAgentPermissions } from "../../shared/agentPermissions";
import { applyChatAccessOptionById, selectedChatAccessOption } from "../../shared/chatAccessModes";
import { buildGeminiExecInvocation } from "./geminiExec";
import { wireArtifactToolHandler } from "../appToolWiring";
import { APP_ARTIFACT_CREATE_TOOL } from "../../shared/appMcpToolContracts";
import type { ChatAgentPermissions, ChatMessage, ChatParticipant, ChatProviderKind, Conversation } from "../../shared/types";
import {
  accordSkills, childActor, clone, delegatedManager, delegationBatches, GENERIC_ROLE, MAIN_ROLE, mainActor, mainSession, mainSessionChat,
  member, NOW, participantsOf, permissions, sessionRecord, testService, waitFor
} from "./chat/test/mainSessionFixtures";

// --- capabilities --------------------------------------------------------------

test("delegate and start-Accord tools reach only the chat's own main session, whatever another member's role says", () => {
  const main = mainSession();
  const impostor = { ...member("impostor-id", "impostor"), roleConfigId: MAIN_ROLE.id, kind: "claude-code" as const };
  const conversation = mainSessionChat([main, impostor]);
  const { service } = testService({ conversation });
  const internals = service as any;
  const forMain = appToolCapabilitiesForRun(conversation, main, sessionRecord(main, "s"), normalizeChatAgentPermissions(main.permissions));
  const forImpostor = appToolCapabilitiesForRun(conversation, impostor, sessionRecord(impostor, "s"), normalizeChatAgentPermissions(impostor.permissions));
  assert.ok(forMain.includes("participants.delegate"));
  assert.ok(forMain.includes("accord.start"));
  assert.equal(forImpostor.includes("participants.delegate"), false);
  assert.equal(forImpostor.includes("accord.start"), false);
  // A chat without a main session gives them to nobody.
  const plain = { ...conversation, metadata: { participants: [main, impostor] } } as Conversation;
  assert.equal(appToolCapabilitiesForRun(plain, main, sessionRecord(main, "s"), normalizeChatAgentPermissions(main.permissions)).includes("participants.delegate"), false);
});

test("with Any agent can start an Accord on, every member gets the start-Accord tool, in any chat; delegating stays the main session's", () => {
  const main = mainSession();
  const worker = member("worker-id", "worker");
  const conversation = mainSessionChat([main, worker]);
  testService({ conversation });
  const forWorker = (chat: Conversation, on: boolean) =>
    appToolCapabilitiesForRun(chat, worker, sessionRecord(worker, "s", GENERIC_ROLE), normalizeChatAgentPermissions(worker.permissions), on);
  assert.equal(forWorker(conversation, false).includes("accord.start"), false, "off: as before");
  assert.ok(forWorker(conversation, true).includes("accord.start"));
  assert.equal(forWorker(conversation, true).includes("participants.delegate"), false);
  const plain = { ...conversation, metadata: { participants: [main, worker] } } as Conversation;
  assert.ok(forWorker(plain, true).includes("accord.start"), "a chat without a main session too");
  assert.ok(appToolCapabilitiesForRun(conversation, main, sessionRecord(main, "s"), normalizeChatAgentPermissions(main.permissions), false).includes("accord.start"),
    "the main session keeps it with the switch off");
});

// --- delegation ----------------------------------------------------------------

test("the main session adds a member without a card, within its own rights, and its task runs at once", async () => {
  const main = mainSession();
  const conversation = mainSessionChat([main], { participantSessions: [sessionRecord(main, "main-cli-session")] });
  const { service, storage, runs, debugEvents } = testService({ conversation });

  const result = await service.delegateTaskFromTool(mainActor(), {
    title: "  Review   app.ts ",
    description: "What and why.",
    task: "Review src/app.ts and report the bugs you find.",
    // Asks for more than the main session has: web access and Auto.
    agentMode: "auto",
    permissions: { repoRead: true, workspaceWrite: true, webAccess: true, shell: { enabled: true, rules: [{ action: "allow", match: "prefix", pattern: "rm" }, { action: "allow", match: "prefix", pattern: "git diff" }] } }
  });

  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.status, "running");
  assert.equal(result.start, "clean");
  assert.equal(result.forked, false);
  const child = participantsOf(storage.current).find((participant) => participant.id === result.participantId)!;
  assert.ok(child, "the member is in the chat");
  assert.equal(result.handle, `@${child.handle}`);
  assert.equal(child.handle, "claude", "the generic role is named after its CLI");
  assert.equal(child.kind, "claude-code", "the main session's provider");
  assert.equal(child.model, "opus", "and its model");
  assert.equal(child.roleConfigId, GENERIC_ROLE.id);
  assert.equal(child.taskTitle, "Review app.ts", "the member keeps the title it is named by, whatever a device has loaded");
  assert.equal(child.delegatedByParticipantId, main.id);
  assert.equal(child.agentMode, "default", "never above the main session's mode");
  const granted = normalizeChatAgentPermissions(child.permissions);
  assert.equal(granted.cliApprovals, true, "in its CLI's own mode (Accept edits), never Custom in the sessions view");
  assert.equal(granted.webAccess, false, "nothing the main session lacks");
  assert.equal(granted.workspaceWrite, true);
  assert.deepEqual(granted.shell.rules, [
    { action: "allow", match: "prefix", pattern: "git diff" },
    { action: "deny", match: "prefix", pattern: "git push" }
  ]);
  assert.equal(granted.requestParticipants, "allow", "it may ask the main session without a card");
  assert.equal(granted.manageRolesParticipants, "deny");

  // No card: the addition is recorded as auto-applied, and the chat says who added it.
  const approvals = (storage.current.metadata.pendingAppToolApprovals ?? []) as Array<{ status: string; appliedParticipantIds?: string[] }>;
  assert.deepEqual(approvals.map((approval) => approval.status), ["auto-applied"]);
  assert.deepEqual(approvals[0].appliedParticipantIds, [child.id]);
  assert.ok(storage.current.messages.some((message: ChatMessage) => message.role === "system" && message.content === `Auto-applied member request from @main: Add @${child.handle}.`));

  // The task is a running request from the main session to the member.
  const [batch] = delegationBatches(storage.current);
  assert.equal(batch.requesterParticipantId, main.id);
  assert.equal(batch.resumeRequester, true);
  assert.deepEqual(batch.delegation, { start: "clean" }, "given outside a turn running here: resumed on its own");
  assert.equal(batch.items[0].targetParticipantId, child.id);
  assert.equal(batch.items[0].prompt, "Review src/app.ts and report the bugs you find.");
  assert.equal(batch.items[0].title, "Review app.ts", "the task's short title, kept on its item");
  assert.equal(result.requestId, batch.id);

  // The member runs its task, then the main session gets its answer in a fresh turn.
  await waitFor(() => runs.some((run) => run.participant.id === child.id));
  await waitFor(() => runs.some((run) => run.participant.id === main.id && run.prompt.includes("Auto-resumed @main")));
  const childRun = runs.find((run) => run.participant.id === child.id)!;
  assert.equal(childRun.options.forkFromSessionId, undefined, "a clean member starts its own session");
  assert.equal(childRun.options.sessionId || undefined, undefined);
  assert.match(childRun.prompt, /Review src\/app\.ts/);
  await waitFor(() => delegationBatches(storage.current)[0]?.autoResumeMessageId !== undefined);
  assert.deepEqual(debugEvents.filter((item) => item.event.endsWith(".error")), []);
});

test("a member the main session gives no permissions inherits its rights, and member management stays off", async () => {
  const main = mainSession("claude-code", { agentMode: "plan" });
  const { service, storage } = testService({ conversation: mainSessionChat([main], { participantSessions: [sessionRecord(main, "s")] }) });
  const result = await service.delegateTaskFromTool(mainActor(), { description: "What and why.", task: "Plan it." });
  assert.equal(result.ok, true, JSON.stringify(result));
  const child = participantsOf(storage.current).find((participant) => participant.id === result.participantId)!;
  assert.equal(child.agentMode, "plan");
  const granted = normalizeChatAgentPermissions(child.permissions);
  assert.equal(granted.workspaceWrite, false, "plan mode has no edits, so the child has none");
  assert.equal(granted.shell.enabled, false);
  assert.equal(granted.manageRolesParticipants, "deny");
});

test("a main session in its CLI's never-asking mode gives every member it makes its own CLI's never-asking mode, one rule for all", async () => {
  // The User, 2026-12-02: the same rule for every CLI, Claude Code's Bypass
  // permissions included, whatever CLI the main session runs.
  for (const mainKind of ["codex-cli", "claude-code"] as const) {
    for (const memberKind of ["claude-code", "codex-cli", "gemini-cli"] as const) {
      const main = mainSession(mainKind, { agentMode: "full-access", permissions: { ...defaultChatAgentPermissions(), cliApprovals: true } });
      const { service, storage } = testService({ conversation: mainSessionChat([main], { participantSessions: [sessionRecord(main, "s")] }) });
      chatDependencies(service).cliRunner.detectAgents = async () => [
        { kind: "codex-cli", label: "Codex CLI", installed: true },
        { kind: "claude-code", label: "Claude Code", installed: true },
        { kind: "gemini-cli", label: "Antigravity", installed: true }
      ];
      const result = await service.delegateTaskFromTool(mainActor(), { description: "What and why.", task: "Check it.", kind: memberKind });
      assert.equal(result.ok, true, JSON.stringify(result));
      const child = participantsOf(storage.current).find((participant) => participant.id === result.participantId)!;
      assert.equal(child.agentMode, "full-access", `a ${memberKind} member under a ${mainKind} main session`);
    }
  }
});

test("a member given a task is a generic member: a chat with a main session uses no roles, and one named in the call is not taken", async () => {
  const main = mainSession();
  const { service, storage } = testService({ conversation: mainSessionChat([main], { participantSessions: [sessionRecord(main, "s")] }) });
  const result = await service.delegateTaskFromTool(mainActor(), { description: "What and why.", task: "T", roleConfigId: "administrator" });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(participantsOf(storage.current).find((participant) => participant.id === result.participantId)!.roleConfigId, GENERIC_ROLE.id);
});

// "No Custom in the sessions view" (the User, 2026-11-22): every member added
// to a chat with a main session runs in its CLI's own mode, whoever added it.
test("in a chat with a main session the member tool adds no one, for the main session or a member it made; a member she adds from the roster runs in its CLI's own mode", async () => {
  const main = mainSession();
  const { service, storage } = testService({ conversation: mainSessionChat([main, delegatedManager()]) });
  chatDependencies(service).cliRunner.detectAgents = async () => [
    { kind: "codex-cli", label: "Codex CLI", installed: true },
    { kind: "claude-code", label: "Claude Code", installed: true }
  ];
  const accessOf = (handle: string) => {
    const added = participantsOf(storage.current).find((participant) => participant.handle === handle)!;
    assert.equal(normalizeChatAgentPermissions(added.permissions).cliApprovals, true, `@${handle} in its CLI's own mode`);
    return selectedChatAccessOption(added.kind, added.agentMode, added.permissions)?.id;
  };
  for (const actor of [mainActor(["participants.manage"]), childActor()]) {
    await assert.rejects(() => service.requestParticipantChangeFromTool(actor, {
      operations: [{ type: "add_new_participant_to_chat", saveAsPreset: false, participant: { handle: "web", roleConfigId: GENERIC_ROLE.id, kind: "codex-cli", permissions: permissions() } }]
    }), /Operation 1 \(add_new_participant_to_chat\) adds a member, which this tool does not do here\. In a chat with a main session this tool only removes members/);
    await assert.rejects(() => service.requestRoleChangeFromTool(actor, { operations: [{ type: "create_role", role: { label: "Reviewer", instructions: "Review." } }] }),
      /Roles and saved members are not used/);
  }
  assert.equal(participantsOf(storage.current).length, 2, "nobody added");
  // By her, from the roster.
  await service.addParticipant({
    conversationId: storage.current.id,
    participant: { handle: "editor", roleConfigId: GENERIC_ROLE.id, kind: "claude-code", agentMode: "default", permissions: permissions({ workspaceWrite: true }) } as any
  });
  assert.equal(accessOf("editor"), "acceptEdits");
  const editor = participantsOf(storage.current).find((participant) => participant.handle === "editor")!;
  assert.equal(editor.delegatedByParticipantId, undefined, "hers: not held to the main session's rights");
});

// A main session sent operations as JSON text and was told only that roles
// are not used here (2026-12-01): the answer names what is wrong instead.
test("in a chat with a main session a malformed member change is told what is wrong in it, and changes nothing", async () => {
  const main = mainSession();
  const { service, storage } = testService({ conversation: mainSessionChat([main, delegatedManager()]) });
  const actor = mainActor(["participants.manage"]);
  const said = async (request: unknown, expected: RegExp) => {
    await assert.rejects(() => service.requestParticipantChangeFromTool(actor, request), (error: Error) => {
      assert.match(error.message, expected);
      assert.doesNotMatch(error.message, /Roles and saved members/, "not the roles answer");
      assert.match(error.message, /only removes members \(a new member is added with app_chat_delegate_task, with its task or, when User asked for none, without one\): send operations as an array, for example \[\{ "type": "remove_participant_from_chat", "handle": "<member>" \}\]/);
      return true;
    });
  };
  await said({ operations: JSON.stringify([{ type: "remove_participant_from_chat", handle: "manager" }]) }, /^operations is text, not an array: send the array itself, not JSON written as a string\./);
  await said({ type: "remove_participant_from_chat", handle: "manager" }, /^operations is missing: the removal goes inside operations, not at the top level/);
  await said({}, /^operations is missing\./);
  await said({ operations: { type: "remove_participant_from_chat", handle: "manager" } }, /^operations is an object, not an array\./);
  await said({ operations: [] }, /^operations is empty\./);
  await said({ operations: [{ type: "remove_participant", handle: "manager" }] }, /^Operation 1 has type "remove_participant", not remove_participant_from_chat\./);
  await said({ operations: [{ handle: "manager" }] }, /^Operation 1 has no type\./);
  await said({ operations: [{ type: "remove_participant_from_chat", handle: "manager" }, { type: "add_new_participant_to_chat", participant: { handle: "web" } }] },
    /^Operation 2 \(add_new_participant_to_chat\) adds a member, which this tool does not do here\./);
  // Additions alone get the same answer: that chat has no roles to speak of (the User, 2026-12-06).
  await said({ operations: [{ type: "add_existing_participant_to_chat", participantConfigId: "x" }] },
    /^Operation 1 \(add_existing_participant_to_chat\) adds a member, which this tool does not do here\./);
  assert.equal(participantsOf(storage.current).length, 2, "nobody added or removed");
});

test("a member added to a chat without a main session keeps the rights it was given", async () => {
  const conversation = { ...mainSessionChat([member("worker-id", "worker")]), metadata: { participants: [member("worker-id", "worker")] } } as Conversation;
  const { service, storage } = testService({ conversation });
  chatDependencies(service).cliRunner.detectAgents = async () => [{ kind: "codex-cli", label: "Codex CLI", installed: true }];
  await service.addParticipant({
    conversationId: conversation.id,
    participant: { handle: "classic", roleConfigId: GENERIC_ROLE.id, kind: "codex-cli", agentMode: "default", permissions: permissions({ workspaceWrite: true }) } as any
  });
  const added = participantsOf(storage.current).find((participant) => participant.handle === "classic")!;
  assert.equal(normalizeChatAgentPermissions(added.permissions).cliApprovals, undefined);
});

test("a chat in the sessions view opened on the computer moves its classic-rights members into their CLI's own mode once, and is marked so a later change is not undone", async () => {
  const main = mainSession("claude-code", { permissions: { ...normalizeChatAgentPermissions(mainSession().permissions), cliApprovals: true } });
  const classic = member("worker-id", "worker", { kind: "claude-code", permissions: permissions({ workspaceWrite: true }) });
  const { service, storage } = testService({ conversation: mainSessionChat([main, classic], { chatView: "sessions" }) });
  await service.hydrateContextUsage(clone(storage.current));
  await waitFor(() => typeof storage.current.metadata.cliModesConvertedAt === "string");
  const worker = participantsOf(storage.current).find((participant) => participant.id === "worker-id")!;
  assert.equal(normalizeChatAgentPermissions(worker.permissions).cliApprovals, true);
  assert.equal(selectedChatAccessOption(worker.kind, worker.agentMode, worker.permissions)?.id, "acceptEdits", "the mode it ran in");
  // Something sets classic rights on it later: opening the chat again leaves it.
  storage.current.metadata.participants = participantsOf(storage.current).map((participant) =>
    participant.id === "worker-id" ? { ...participant, permissions: permissions({ workspaceWrite: true }) } : participant);
  const marked = storage.current.metadata.cliModesConvertedAt;
  await service.hydrateContextUsage(clone(storage.current));
  const fresh = testService({ conversation: clone(storage.current) });
  await fresh.service.hydrateContextUsage(clone(fresh.storage.current));
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(normalizeChatAgentPermissions(participantsOf(fresh.storage.current).find((participant) => participant.id === "worker-id")!.permissions).cliApprovals, undefined,
    "marked: not converted again, also after a restart");
  assert.equal(fresh.storage.current.metadata.cliModesConvertedAt, marked);
  assert.equal(fresh.storage.current.metadata.cliModesConvertedHereAt, marked, "and recorded on this computer");

  // A server on an older program drops the shared mark (a full read from it
  // deletes it here): the computer's own record keeps it from converting again.
  const dropped = clone(fresh.storage.current);
  delete (dropped.metadata as Record<string, unknown>).cliModesConvertedAt;
  const afterOldServer = testService({ conversation: dropped });
  await afterOldServer.service.hydrateContextUsage(clone(afterOldServer.storage.current));
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(normalizeChatAgentPermissions(participantsOf(afterOldServer.storage.current).find((participant) => participant.id === "worker-id")!.permissions).cliApprovals, undefined,
    "not converted again after an older server dropped the mark");
});

test("a chat on a machine is not converted when opened", async () => {
  const main = mainSession();
  const classic = member("worker-id", "worker", { kind: "claude-code" });
  const onMachine = testService({ conversation: mainSessionChat([main, classic], { chatView: "sessions" }) });
  onMachine.service.setHostMachineId("box");
  await onMachine.service.hydrateContextUsage(clone(onMachine.storage.current));
  await new Promise((resolve) => setTimeout(resolve, 50));
  for (const { storage } of [onMachine]) {
    assert.equal(storage.current.metadata.cliModesConvertedAt, undefined);
    assert.equal(normalizeChatAgentPermissions(participantsOf(storage.current)[1].permissions).cliApprovals, undefined);
  }
});

// --- what other members are told -----------------------------------------------

test("members of a main-session chat ask the main session, not User, and do not start Accords", () => {
  const main = mainSession();
  const worker = member("worker-id", "worker");
  const conversation = mainSessionChat([main, worker]);
  const { service } = testService({ conversation });
  const internals = service as any;
  assert.equal(mainSessionHandleForMember(conversation, worker), "main");
  assert.equal(mainSessionHandleForMember(conversation, main), undefined);

  const access = { agentMode: "default", permissions: defaultChatAgentPermissions() };
  const workerInstructions = chatParts(internals).memberSessions.sessionInstructions(conversation, worker, sessionRecord(worker, "s", GENERIC_ROLE), access, "/tmp/accordagents-history") as string;
  assert.match(workerInstructions, /ask @main with `app_chat_request_participants` \(target `main`\) instead of asking User/);
  // How to ask User is said once: in the rule that says when (the main
  // session asked it to), not again in the response rules or the tools.
  assert.match(workerInstructions, /Do not put any other question or proposal to User \(your CLI's own question tool, or `app_chat_ask_user`\) unless @main asked you to; then ask with/);
  assert.doesNotMatch(workerInstructions, /Only when @main asked you to put a question to User/);
  // A Codex member: its own request_user_input in Plan mode, the app's otherwise; no `User choice:` block.
  assert.match(workerInstructions, /request_user_input\) in Plan mode.*outside Plan mode, with `app_chat_ask_user`/);
  assert.doesNotMatch(workerInstructions, /include one dedicated `User choice:` block/);
  assert.match(workerInstructions, /Start an Accord only with `app_chat_start_accord`; when you do not have that tool and one is needed, ask @main\./);
  assert.doesNotMatch(workerInstructions, /Questions for User go to the main session/);
  assert.doesNotMatch(workerInstructions, /When goals, requirements/);

  const mainInstructions = chatParts(internals).memberSessions.sessionInstructions(conversation, main, sessionRecord(main, "s"), access, "/tmp/accordagents-history") as string;
  assert.doesNotMatch(mainInstructions, /ask @main/);
  // Claude Code asks with its own AskUserQuestion, as in its terminal: a
  // question card, its turn waiting for her answer (the User, 2026-12-01).
  assert.match(mainInstructions, /- When goals, requirements, preferences, acceptance criteria or User's intent are unclear, or User must decide something before you can continue, ask with your CLI's own question tool \(AskUserQuestion\)/);
  assert.equal(mainInstructions.match(/AskUserQuestion/g)?.length, 1, mainInstructions);
  assert.doesNotMatch(mainInstructions, /do not use provider-native interactive question/);
  assert.doesNotMatch(mainInstructions, /include one dedicated `User choice:` block/);
  // Antigravity on a Gemini API key (agy --print) has no question tool: the app's.
  const agyMain = { ...main, kind: "gemini-cli" as const, model: undefined, hostId: "gemini-key" };
  const agyInstructions = chatParts(internals).memberSessions.sessionInstructions(mainSessionChat([agyMain, worker]), agyMain,
    sessionRecord(agyMain, "s"), access, "/tmp/accordagents-history") as string;
  assert.match(agyInstructions, /or User must decide something before you can continue, ask with `app_chat_ask_user`/);
  assert.doesNotMatch(agyInstructions, /User choice:/);
});

// --- Accord --------------------------------------------------------------------

test("the main session's Accord is launched as its own message and read as an Accord card", async () => {
  const main = mainSession();
  const worker = member("worker-id", "worker");
  const { service, storage, runs } = testService({ conversation: mainSessionChat([main, worker]), userSkills: accordSkills() });

  const result = await service.startAccordFromTool(mainActor(), { targets: ["@worker"], subject: "Pick the database." });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.facilitator, "@main", "the main session leads it by default");
  const launch = storage.current.messages.find((message: ChatMessage) => message.id === result.launchMessageId)!;
  assert.equal(launch.role, "participant", "written as the main session's, not as if User wrote it");
  assert.equal(launch.participantId, main.id);
  assert.equal(launch.metadata?.accordLaunchByMainSession, true);
  assert.deepEqual(accordLaunchCardForMessage(launch), { facilitator: "main", members: ["worker"], subject: "Pick the database." });
  // Another member's message of the same text is not a launch.
  assert.equal(accordLaunchCardForMessage({ role: launch.role, content: launch.content, metadata: {} }), undefined);
  await waitFor(() => runs.some((run) => run.participant.id === main.id && run.prompt.includes("/accord")));
});

test("the facilitator the main session names gets leave to ask members no broader than the main session's", async () => {
  const main = mainSession("claude-code", { permissions: permissions({ requestParticipants: "ask" }) });
  const lead = member("lead-id", "lead", { permissions: permissions({ requestParticipants: "deny" }) });
  const worker = member("worker-id", "worker");
  const { service, storage } = testService({ conversation: mainSessionChat([main, lead, worker]), userSkills: accordSkills() });
  const result = await service.startAccordFromTool(mainActor(), { targets: ["worker"], subject: "Agree on the plan.", facilitator: "lead" });
  assert.equal(result.ok, true, JSON.stringify(result));
  const leadAfter = participantsOf(storage.current).find((participant) => participant.id === lead.id)!;
  assert.equal(normalizeChatAgentPermissions(leadAfter.permissions).requestParticipants, "ask");
});

test("only the main session starts an Accord through the tool", async () => {
  const main = mainSession();
  const worker = member("worker-id", "worker");
  const { service, storage } = testService({ conversation: mainSessionChat([main, worker]), userSkills: accordSkills() });
  const result = await service.startAccordFromTool(mainActor(["accord.start"], { participantId: worker.id }), { targets: ["main"], subject: "X" });
  assert.equal(result.ok, false);
  assert.equal(result.code, "not_main_session");
  assert.equal(storage.current.messages.length, 1);
});

test("with Any agent can start an Accord on, another member starts one through the tool, as its own message, its facilitator's leave held to its own; off, it is refused again", async () => {
  const main = mainSession();
  const worker = member("worker-id", "worker", { permissions: permissions({ requestParticipants: "ask" }) });
  const lead = member("lead-id", "lead", { permissions: permissions({ requestParticipants: "deny" }) });
  const settings: Record<string, unknown> = { newChatDefaults: { compactWithoutAsking: true, accordFromAnySession: true } };
  const { service, storage, runs } = testService({ conversation: mainSessionChat([main, worker, lead]), userSkills: accordSkills(), settings: settings as never });
  const workerActor = (patch: Record<string, unknown> = {}) => mainActor(["participants.request", "accord.start"], { participantId: worker.id, ...patch });

  const own = await service.startAccordFromTool(workerActor(), { targets: ["main"], subject: "Pick the queue." });
  assert.equal(own.ok, true, JSON.stringify(own));
  assert.equal(own.facilitator, "@worker", "it leads it by default");
  assert.match(String(own.next), /end this turn/);
  const launch = storage.current.messages.find((message: ChatMessage) => message.id === own.launchMessageId)!;
  assert.deepEqual([launch.role, launch.participantId, launch.metadata?.accordLaunchByMainSession], ["participant", worker.id, true]);
  assert.deepEqual(accordLaunchCardForMessage(launch), { facilitator: "worker", members: ["main"], subject: "Pick the queue." });
  await waitFor(() => runs.some((run) => run.participant.id === worker.id && run.prompt.includes("/accord")));

  const named = await service.startAccordFromTool(workerActor(), { targets: ["main"], subject: "Agree on it.", facilitator: "lead" });
  assert.equal(named.ok, true, JSON.stringify(named));
  const leadAfter = participantsOf(storage.current).find((participant) => participant.id === lead.id)!;
  assert.equal(normalizeChatAgentPermissions(leadAfter.permissions).requestParticipants, "ask", "never more than the worker may ask itself");

  assert.match(String(storage.current.messages.find((message: ChatMessage) => message.id === named.launchMessageId)?.content),
    /left your requests to members to the user's approval/, "the launch tells the facilitator what it may do");

  // Turned off while its turn still has the tool: refused, nothing written.
  settings.newChatDefaults = { compactWithoutAsking: true };
  const count = storage.current.messages.length;
  const refused = await service.startAccordFromTool(workerActor(), { targets: ["main"], subject: "Again." });
  assert.deepEqual([refused.ok, refused.code], [false, "not_main_session"]);
  assert.equal(storage.current.messages.length, count);
  // The main session still starts one.
  assert.equal((await service.startAccordFromTool(mainActor(), { targets: ["worker"], subject: "Main's own." })).ok, true);
});

test("a member the main session added gives its facilitator no more than the main session may now", async () => {
  const main = mainSession("claude-code", { permissions: permissions({ requestParticipants: "ask" }) });
  const worker = member("worker-id", "worker", { delegatedByParticipantId: main.id, permissions: permissions({ requestParticipants: "allow" }) });
  const lead = member("lead-id", "lead", { permissions: permissions({ requestParticipants: "deny" }) });
  const settings = { newChatDefaults: { compactWithoutAsking: true, accordFromAnySession: true } };
  const { service, storage } = testService({ conversation: mainSessionChat([main, worker, lead]), userSkills: accordSkills(), settings: settings as never });
  const result = await service.startAccordFromTool(mainActor(["accord.start"], { participantId: worker.id }), { targets: ["main"], subject: "X", facilitator: "lead" });
  assert.equal(result.ok, true, JSON.stringify(result));
  const leadAfter = participantsOf(storage.current).find((participant) => participant.id === lead.id)!;
  assert.equal(normalizeChatAgentPermissions(leadAfter.permissions).requestParticipants, "ask", "its stored allow is held to the main session's ask");
});

test("the Chat Assistant gets no start-Accord tool from the switch", () => {
  const main = mainSession();
  const assistant = { ...member("assistant-id", "assistant"), roleConfigId: "administrator" };
  const conversation = mainSessionChat([main, assistant]);
  testService({ conversation });
  const session = { ...sessionRecord(assistant, "s", GENERIC_ROLE), roleConfigId: "administrator" };
  assert.equal(appToolCapabilitiesForRun(conversation, assistant, session, normalizeChatAgentPermissions(assistant.permissions), true).includes("accord.start"), false);
});

test("with Any agent can start an Accord on, any member's ad hoc draft collection is refused as the main session's is; off, it is not", async () => {
  const main = mainSession();
  const worker = member("worker-id", "worker");
  const settings: Record<string, unknown> = { newChatDefaults: { compactWithoutAsking: true, accordFromAnySession: true } };
  const { service } = testService({ conversation: mainSessionChat([main, worker]), userSkills: accordSkills(), settings: settings as never });
  let handler: ((actor: unknown, toolName: string, request: unknown) => Promise<any>) | undefined;
  wireArtifactToolHandler({ setArtifactToolHandler: (next: typeof handler) => { handler = next; } } as never, service,
    async () => ({ ok: true, value: {} }));
  const collection = { initialState: "collecting_drafts", name: "Pick the queue", operationId: "accord:y:create" };
  const workerActor = mainActor(["participants.request", "accord.start"], { participantId: worker.id });
  const adHoc = await handler!(workerActor, APP_ARTIFACT_CREATE_TOOL, collection);
  assert.equal(adHoc.ok, false);
  assert.equal(adHoc.error.code, "accord_not_launched");
  assert.match(adHoc.error.message, /app_chat_start_accord/);
  // A member without the tool (its turn began with the switch off) is not held to it.
  assert.equal((await handler!(mainActor(["participants.request"], { participantId: worker.id }), APP_ARTIFACT_CREATE_TOOL, collection)).ok, true);
  settings.newChatDefaults = { compactWithoutAsking: true };
  assert.equal((await handler!(workerActor, APP_ARTIFACT_CREATE_TOOL, collection)).ok, true, "off: as before");
});

test("the main session's Accord always has its card: a draft collection is filed under the launch it runs for, and one with no launch at all is refused", async () => {
  const main = mainSession();
  const worker = member("worker-id", "worker");
  const { service, storage } = testService({ conversation: mainSessionChat([main, worker]), userSkills: accordSkills() });
  const dispatched: Array<{ member: string; origin?: string }> = [];
  let handler: ((actor: unknown, toolName: string, request: unknown) => Promise<any>) | undefined;
  wireArtifactToolHandler({ setArtifactToolHandler: (next: typeof handler) => { handler = next; } } as never, service,
    async (member, _conversationId, _toolName, _request, context) => {
      dispatched.push({ member, ...(context?.originMessageId ? { origin: context.originMessageId } : {}) });
      return { ok: true, value: {} };
    });
  const collection = { initialState: "collecting_drafts", name: "Pick the database", operationId: "accord:x:create" };
  const create = async (actor: unknown) => {
    dispatched.length = 0;
    const result = await handler!(actor, APP_ARTIFACT_CREATE_TOOL, collection);
    return { result, origin: dispatched[0]?.origin, reached: dispatched.length > 0 };
  };

  // Run by itself in the turn of User's message (the accord skill straight
  // away), with no launch in the chat: refused before anything is made,
  // pointing at app_chat_start_accord.
  const adHoc = await create(mainActor());
  assert.equal(adHoc.result.ok, false);
  assert.equal(adHoc.result.error.code, "accord_not_launched");
  assert.match(adHoc.result.error.message, /app_chat_start_accord/);
  assert.equal(adHoc.reached, false, "nothing reached the documents");

  // A plain document, another member's collection, or a main session that
  // cannot start an Accord with the tool, is not held to it.
  assert.equal((await handler!(mainActor(), APP_ARTIFACT_CREATE_TOOL, { name: "Notes", content: "Text" })).ok, true);
  const workerOwn = await create(mainActor(["participants.request"], { participantId: worker.id }));
  assert.deepEqual([workerOwn.result.ok, workerOwn.origin], [true, undefined]);
  const noStartTool = await create(mainActor(["participants.request"]));
  assert.deepEqual([noStartTool.result.ok, noStartTool.origin], [true, undefined]);

  // Started with the tool, as User's button does: the main session leads it
  // and is told to end the turn.
  const started = await service.startAccordFromTool(mainActor(), { targets: ["worker"], subject: "Pick the database." });
  assert.equal(started.ok, true, JSON.stringify(started));
  assert.match(String(started.next), /end this turn/);
  const launchId = String(started.launchMessageId);
  assert.ok(storage.current.messages.some((message: ChatMessage) => message.id === launchId && accordLaunchCardForMessage(message)));
  // Its collection is filed under the launch: in the turn the launch starts,
  // in a later turn of the launch's thread, and in a turn whose trigger is
  // another message -- the one that called the tool, her message that joined
  // the running step, a "go on" after the launch's turn was stopped -- as long
  // as the launch is the chat's newest, open and without a document.
  for (const patch of [
    { triggerMessageId: launchId, triggerThreadId: launchId },
    { triggerMessageId: "auto-resume", triggerThreadId: launchId },
    {},
    { triggerMessageId: "user-joined", triggerThreadId: "user-joined" }
  ]) {
    const filed = await create(mainActor(undefined, patch));
    assert.deepEqual([filed.result.ok, filed.origin], [true, launchId], JSON.stringify(patch));
  }

  // Once a document is filed under it, a collection outside its turns is not
  // reached back for: with no other launch, it is refused again.
  await service.postArtifactChatNote(storage.current.id, "e1", "@main created draft collection [Pick](#artifact:a1) · Drafts 0/2", { originMessageId: launchId });
  assert.equal((await create(mainActor())).result.error?.code, "accord_not_launched");
  assert.equal((await create(mainActor(undefined, { triggerMessageId: launchId, triggerThreadId: launchId }))).origin, launchId,
    "its own turns still file under it");

  // A newer launch another member leads hides it; a folded one is not open.
  const named = await service.startAccordFromTool(mainActor(), { targets: ["main"], subject: "Other.", facilitator: "worker" });
  assert.equal(named.ok, true, JSON.stringify(named));
  assert.equal(named.next, undefined, "a facilitator it names is told nothing of the kind");
  assert.equal((await create(mainActor())).result.error?.code, "accord_not_launched", "the newest launch is the worker's");
  const workerLeads = await create(mainActor(["participants.request"], { participantId: worker.id }));
  assert.equal(workerLeads.origin, String(named.launchMessageId), "the worker's collection files under the launch it leads");
  await service.closeAccordCard({ conversationId: storage.current.id, launchMessageId: String(named.launchMessageId) });
  assert.equal((await create(mainActor(["participants.request"], { participantId: worker.id }))).origin, undefined, "a folded launch is not open");

  // A turn whose trigger cannot be read files the collection under nothing,
  // as before, rather than refusing it for a reason that is not the member's.
  const lookup = storage.conversationMessageById;
  storage.conversationMessageById = async () => { throw new Error("sqlite busy"); };
  const unread = await create(mainActor(undefined, { triggerMessageId: "paged-out", triggerThreadId: "paged-out" }));
  storage.conversationMessageById = lookup;
  assert.deepEqual([unread.result.ok, unread.origin], [true, undefined]);
});

test("in a chat with a main session an @handle in a member's reply or post starts nobody, whatever view it once saved (the User, 2026-11-22)", async () => {
  const main = mainSession("codex-cli", { model: undefined });
  const worker = member("worker-id", "worker", { permissions: permissions({ requestParticipants: "allow" }) });
  const other = member("other-id", "other");
  const reply = (id: string, from: ChatParticipant, content: string, extra: Record<string, unknown> = {}): ChatMessage => ({
    id, role: "participant", participantId: from.id, participantLabel: `@${from.handle}`, content, createdAt: NOW, status: "done",
    metadata: { threadId: "user-message", runId: `${id}-run`, ...extra }
  });
  const requests = (conversation: Conversation) => conversation.messages.filter((message) => message.metadata?.participantRequest);

  for (const chatView of [undefined, "sessions", "classic"] as const) {
    const conversation = mainSessionChat([main, worker, other], chatView ? { chatView } : {});
    const { service } = testService({ conversation });
    chatParts(service).participantRequests.startDeferredParticipantRequestRunners = () => undefined;
    const messages = [
      reply("main-reply", main, "@worker please check the logs."),
      reply("worker-reply", worker, "Done. @other can you confirm the numbers?"),
      reply("worker-post", worker, "@main the build is green.", { appMessageSource: "app_chat_send_message" }),
      reply("main-accord", main, "@other /accord on the rollout plan."),
      reply("worker-accord", worker, "@other /accord on the rollout plan.")
    ];
    for (const message of messages) {
      conversation.messages.push(message);
      const from = message.participantId === main.id ? main : worker;
      const started = await chatParts(service).inferredRequests.createImplicitParticipantRequestApproval(conversation, from, [message]);
      assert.deepEqual(started, [], `${chatView ?? "default view"}: ${message.id} starts nobody`);
    }
    assert.equal(requests(conversation).length, 0, "no task row, no turn");
    assert.deepEqual(conversation.metadata.warnings ?? [], [], "no warning either, the Accord one included");
    assert.equal(normalizeChatAgentPermissions(participantsOf(conversation).find((item) => item.id === other.id)!.permissions).requestParticipants, "ask",
      "no Accord leave either");
    assert.match(handleWritingLines(conversation).join("\n"), /starts nobody/);
  }
});

test("an Antigravity member in agy's own Accept edits or Auto, under a main session set from the classic controls, never runs with every confirmation skipped", () => {
  // The main session from the classic controls: edits on, no CLI mode.
  const main = mainSession("claude-code", { permissions: permissions({ workspaceWrite: true, requestParticipants: "allow" }) });
  const { service } = testService({ conversation: mainSessionChat([main]) });
  for (const id of ["accept-edits", "auto"]) {
    const own = applyChatAccessOptionById("gemini-cli", id, permissions({ workspaceWrite: true }));
    const agy = member(`agy-${id}`, `agy${id.length}`, { kind: "gemini-cli", delegatedByParticipantId: main.id, agentMode: own.agentMode, permissions: own.permissions });
    const chat = mainSessionChat([main, agy]);
    const run = participantForRun(chat, agy) as ChatParticipant;
    const invocation = buildGeminiExecInvocation({
      participant: { ...agy, label: agy.handle } as never, prompt: "Go.", repoPath: "/work/app", kind: "chat",
      options: { agentMode: run.agentMode, permissions: run.permissions }
    } as never);
    assert.ok(!invocation.args.includes("--dangerously-skip-permissions"), `${id}: ${invocation.args.join(" ")}`);
    // The most restrictive run: agy's Default, whose asks print mode refuses (no --sandbox in any mode).
    assert.ok(!invocation.args.includes("--mode") && !invocation.args.includes("--sandbox"), `${id}: the most restrictive run`);
    // Its own settings are kept for when the main session has the mode again.
    assert.equal(normalizeChatAgentPermissions(agy.permissions).cliApprovals, true);
  }
});

test("scheduled tasks without a card: a member the main session makes creates one while it runs commands, never beyond the main session, and no member gives the right", async () => {
  // Auto, no right stored for it (the User's switch decides, 2026-11-30).
  // No deny rule for commands: a task would get around one.
  const main = { ...mainSession(), agentMode: "auto" as const, permissions: { ...mainSession().permissions!, shell: { enabled: true, rules: [] } } };
  const conversation = mainSessionChat([main], { participantSessions: [sessionRecord(main, "s")] });
  const { service, storage } = testService({ conversation });
  chatParts(service).participantRequests.startDeferredParticipantRequestRunners = () => undefined;
  const delegated = await service.delegateTaskFromTool(mainActor(), { description: "What and why.", task: "Watch the build every minute.", agentMode: "auto" });
  // Its saves are done before the chat is changed under it here.
  await chatParts(service).store.waitForQueuedSave(conversation.id);
  const stored = (): ChatParticipant[] => storage.current.metadata.participants as ChatParticipant[];
  const child = () => stored().find((participant) => participant.id === delegated.participantId)!;
  chatDependencies(service).settings.getPublicSettings = ((read) => async () => ({ ...await read(), newChatDefaults: { compactWithoutAsking: true, scheduleWithoutAsking: true } }))(
    chatDependencies(service).settings.getPublicSettings.bind(chatDependencies(service).settings));
  const creates = () => chatParts(service).scheduledTasks.managesScheduledTasksWithoutCard(storage.current, child()) as Promise<boolean>;
  // What it is told is decided the same way, both ways.
  const told = async () => (await chatParts(service).scheduledTasks.withSchedulingWhileOn(
    storage.current, child(), normalizeChatAgentPermissions(child().permissions))).scheduleWithoutAsking === true;
  assert.deepEqual([await creates(), await told()], [true, true], "in Auto, as the main session is");
  storage.current.metadata.participants = stored().map((participant) => participant.id === main.id ? { ...participant, agentMode: "default" } : participant);
  assert.deepEqual([await creates(), await told()], [false, false], "never beyond the main session: it asks before commands now, though Auto of its own");

  const plain = mainSession();
  const without = testService({ conversation: mainSessionChat([plain], { participantSessions: [sessionRecord(plain, "s")] }) });
  chatParts(without.service).participantRequests.startDeferredParticipantRequestRunners = () => undefined;
  const raised = await without.service.delegateTaskFromTool(mainActor(), { description: "What and why.", task: "Watch it.", permissions: { scheduleWithoutAsking: true } });
  const raisedChild = (without.storage.current.metadata.participants as ChatParticipant[]).find((participant) => participant.id === raised.participantId)!;
  assert.equal(raisedChild.permissions?.scheduleWithoutAsking, undefined);
});

test("the app's question tool goes only to a member whose CLI has no question tool of its own here (the User, 2026-12-01)", () => {
  const conversation = mainSessionChat([mainSession(), member("worker-id", "worker")]);
  const asks = (patch: Partial<ChatParticipant>, permissions: ChatAgentPermissions = normalizeChatAgentPermissions(defaultChatAgentPermissions())): boolean => {
    const participant = member("p", "p", patch);
    return appToolCapabilitiesForRun(conversation, participant, sessionRecord(participant, "s", GENERIC_ROLE), permissions).includes("questions.ask");
  };
  assert.equal(asks({ kind: "codex-cli" }), true, "Codex: its own only in Plan mode");
  assert.equal(asks({ kind: "gemini-cli", hostId: "gemini-key" }), true, "agy --print on a Gemini API key cannot ask");
  assert.equal(asks({ kind: "gemini-cli" }), false, "agy over ACP: its own ask_question");
  assert.equal(asks({ kind: "grok-cli" }), false, "Grok: its own ask_user_question");
  assert.equal(asks({ kind: "claude-code", agentMode: "default" }), false, "Claude Code: AskUserQuestion through its permission prompt");
  assert.equal(asks({ kind: "claude-code", agentMode: "plan" }, { ...normalizeChatAgentPermissions(defaultChatAgentPermissions()), cliApprovals: true }), false,
    "its own Plan mode asks through the prompt too");
  assert.equal(asks({ kind: "claude-code", agentMode: "full-access" }), true, "a classic mode without the prompt tool");
});
