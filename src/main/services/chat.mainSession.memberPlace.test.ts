import assert from "node:assert/strict";
import test from "node:test";
import { chatParts } from "./chat/test/chatParts";
import type { ChatAppToolApproval, ChatParticipantChangeRequest, Conversation } from "../../shared/types";
import { mainActor, mainSession, mainSessionChat, participantsOf, permissions, sessionRecord, testService, waitFor } from "./chat/test/mainSessionFixtures";
import { normalizeParticipantChangeRequest, normalizeRosterChangeRequest } from "./chat/members/rosterRequests";

// A new member runs where the main session runs; another place, or its
// Manage members "ask", waits for User's card (the User, 2026-12-20).

const lena = { id: "machine-1", name: "Lena Mac", lastHello: { providers: [{ kind: "claude-code", installed: true }, { kind: "grok-cli", installed: false }] } };
const approvalsOf = (conversation: Conversation) => (conversation.metadata.pendingAppToolApprovals ?? []) as ChatAppToolApproval[];
const task = { title: "Check the build", description: "What and why.", task: "Run the build there and report.", type: "Bug" };

function placed(main = mainSession("claude-code", { agentMode: "auto", permissions: permissions({ workspaceWrite: true, requestParticipants: "allow" }) })) {
  const parts = testService({ conversation: mainSessionChat([main], { participantSessions: [sessionRecord(main, "s")] }), machines: [lena] });
  chatParts(parts.service).participantRequests.startDeferredParticipantRequestRunners = () => undefined;
  return { ...parts, main };
}

test("another place than the main session's waits for User's card; approved, the member is added there and given its task", async () => {
  const { service, storage, main } = placed();
  const before = participantsOf(storage.current).length;
  const asked = await service.delegateTaskFromTool(mainActor(), { ...task, place: "lena mac", kind: "claude-code" });
  assert.equal(asked.ok, true, JSON.stringify(asked));
  assert.deepEqual([asked.status, asked.place], ["pending_user_approval", "Lena Mac"]);
  assert.equal(participantsOf(storage.current).length, before, "not added before her answer");
  const card = approvalsOf(storage.current).find((approval) => approval.id === asked.approvalId)!;
  const request = card.request as ChatParticipantChangeRequest;
  assert.match(card.summary, /on the machine "Lena Mac"/);
  assert.match(request.reason ?? "", /not where @main runs/);
  assert.equal(request.operations[0].type === "add_new_participant_to_chat" && request.operations[0].participant.homeMachineId, "machine-1");
  assert.equal(request.delegation?.task, task.task);

  await service.respondToAppToolApproval({ conversationId: storage.current.id, approvalId: card.id, approve: true, scope: "chat" });
  const child = participantsOf(storage.current).find((participant) => participant.id !== main.id)!;
  assert.deepEqual([child.homeMachineId, child.taskTitle, child.delegatedByParticipantId], ["machine-1", task.title, undefined], "hers, where she approved it");
  await waitFor(() => storage.current.messages.some((message) => message.metadata?.participantRequest?.items[0]?.targetParticipantId === child.id));
});

test("declined, nothing is added and the chat says so; an unknown place or a CLI not ready there is refused before any card", async () => {
  const { service, storage } = placed();
  const before = participantsOf(storage.current).length;
  const unknown = await service.delegateTaskFromTool(mainActor(), { ...task, place: "Box" });
  assert.deepEqual([unknown.ok, unknown.code], [false, "unknown_place"]);
  assert.match(String(unknown.reason), /"computer" \(User's computer\), "Lena Mac"/);
  const notReady = await service.delegateTaskFromTool(mainActor(), { ...task, place: "machine-1", kind: "grok-cli" });
  assert.deepEqual([notReady.ok, notReady.code], [false, "provider_unavailable"], JSON.stringify(notReady));
  assert.match(String(notReady.reason), /not ready on the machine "Lena Mac"/);
  assert.equal(approvalsOf(storage.current).length, 0, "no card");

  const asked = await service.delegateTaskFromTool(mainActor(), { ...task, place: "Lena Mac" });
  await service.respondToAppToolApproval({ conversationId: storage.current.id, approvalId: String(asked.approvalId), approve: false });
  assert.equal(participantsOf(storage.current).length, before);
  assert.ok(storage.current.messages.some((message) => /User declined: Add @\S+ on the machine "Lena Mac"\. Nothing was added\./.test(message.content)));
  assert.equal(storage.current.messages.some((message) => message.metadata?.participantRequest), false, "nothing was asked");
});

test("its own place adds at once; under Manage members ask every new member waits for the card", async () => {
  const own = placed();
  const added = await own.service.delegateTaskFromTool(mainActor(), { ...task, place: "computer" });
  assert.equal(added.status, "running", JSON.stringify(added));
  const asking = placed(mainSession("claude-code", { agentMode: "auto", permissions: permissions({ workspaceWrite: true, requestParticipants: "allow", manageRolesParticipants: "ask" }) }));
  const asked = await asking.service.delegateTaskFromTool(mainActor(), task);
  assert.equal(asked.status, "pending_user_approval", JSON.stringify(asked));
  assert.equal(asked.place, undefined);
  const fork = await asking.service.delegateTaskFromTool(mainActor(), { ...task, start: "fork" });
  assert.deepEqual([fork.ok, fork.code], [false, "fork_unavailable"]);
  await asking.service.respondToAppToolApproval({ conversationId: asking.storage.current.id, approvalId: String(asked.approvalId), approve: true, scope: "chat" });
  const child = participantsOf(asking.storage.current).find((participant) => participant.id !== asking.main.id)!;
  assert.equal(child.homeMachineId, undefined, "where the main session runs");
});

test("a main session on a machine places a member by the places its computer published, CLIs checked there", async () => {
  const main = mainSession("claude-code", { agentMode: "auto", homeMachineId: "machine-1", permissions: permissions({ workspaceWrite: true, requestParticipants: "allow" }) });
  const { service, storage } = testService({ conversation: mainSessionChat([main], { participantSessions: [sessionRecord(main, "s")] }) });
  service.setHostMachineId("machine-1");
  const none = await service.delegateTaskFromTool(mainActor(), { ...task, place: "computer" });
  assert.match(String(none.reason), /does not know User's machines yet/);
  service.setMachineDocument({ projects: {}, places: [{ name: "computer", ready: ["claude-code"] }, { id: "machine-1", name: "Lena Mac", ready: ["claude-code"] }, { id: "machine-2", name: "Box", ready: [] }] });
  const box = await service.delegateTaskFromTool(mainActor(), { ...task, place: "Box", kind: "claude-code" });
  assert.match(String(box.reason), /not ready on the machine "Box"/);
  const asked = await service.delegateTaskFromTool(mainActor(), { ...task, place: "computer", kind: "claude-code" });
  assert.equal(asked.status, "pending_user_approval", JSON.stringify(asked));
  const request = approvalsOf(storage.current)[0].request as ChatParticipantChangeRequest;
  assert.equal(request.operations[0].type === "add_new_participant_to_chat" && request.operations[0].participant.homeMachineId, undefined, "on her computer");
  const here = await service.delegateTaskFromTool(mainActor(), { ...task, place: "Lena Mac" });
  assert.equal(here.status, "running", "its own machine: at once");
});

test("a place comes only from the app's own card: never from a tool's input, kept as raised for a Cloud run main session; a failure once approved is told to it", async () => {
  const raw = { operations: [{ type: "add_new_participant_to_chat", participant: { handle: "x", roleConfigId: "r", kind: "claude-code", homeMachineId: "machine-2" } }] };
  const operation = normalizeParticipantChangeRequest(raw).operations[0];
  assert.equal(operation.type === "add_new_participant_to_chat" && operation.participant.homeMachineId, undefined, "a tool's input places nothing");
  assert.equal(normalizeRosterChangeRequest({ operations: [{ type: "add", participant: raw.operations[0].participant }] }).operations[0].participant.homeMachineId, undefined);

  const cloudMain = mainSession("claude-code", { agentMode: "auto", homeMachineId: "machine-1", cloudRun: { instanceId: "i-1" }, permissions: permissions({ workspaceWrite: true, requestParticipants: "allow", manageRolesParticipants: "ask" }) });
  const cloud = testService({ conversation: mainSessionChat([cloudMain], { participantSessions: [sessionRecord(cloudMain, "s")] }) });
  cloud.service.setHostMachineId("machine-1");
  chatParts(cloud.service).participantRequests.startDeferredParticipantRequestRunners = () => undefined;
  const first = await cloud.service.delegateTaskFromTool(mainActor(), task);
  const second = await cloud.service.delegateTaskFromTool(mainActor(), task);
  assert.notEqual(first.handle, second.handle, "two cards waiting at once never name the same member");
  await cloud.service.respondToAppToolApproval({ conversationId: cloud.storage.current.id, approvalId: String(first.approvalId), approve: true, scope: "chat" });
  const child = participantsOf(cloud.storage.current).find((participant) => `@${participant.handle}` === first.handle)!;
  assert.deepEqual([child.homeMachineId, child.cloudRun], ["machine-1", { instanceId: "i-1" }], "as the main session runs");

  chatParts(cloud.service).turnQueue.runParticipantTurnSerialized = async () => [];
  participantsOf(cloud.storage.current).push({ ...child, id: "taken", handle: String(second.handle).slice(1) });
  await cloud.service.respondToAppToolApproval({ conversationId: cloud.storage.current.id, approvalId: String(second.approvalId), approve: true, scope: "chat" });
  await waitFor(() => cloud.storage.current.messages.some((message) => /^Could not add the member User approved for your task \(Add @\S+\): /.test(message.content)));
});
