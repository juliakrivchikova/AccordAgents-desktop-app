// Settings → General → New chats → "Compact without asking" decides every
// member's compaction in every chat at once, live (the User, 2026-12-03):
// on, members compact themselves between big stages and the main session
// compacts other members, without a card; off, nothing pushes a member to
// compact and a compaction it asks for anyway waits for her card. Her own
// answers about one member in one chat stand over it, as a CLI's allow and
// deny rules stand over its permission mode.
import assert from "node:assert/strict";
import test from "node:test";
import type { HubUserApproval } from "../../shared/hubOps";
import type { ChatAppToolApproval, ChatParticipant, ChatParticipantRequestPermission, Conversation } from "../../shared/types";
import { defaultChatAgentPermissions, normalizeChatAgentPermissions } from "../../shared/agentPermissions";
import { APP_CHAT_COMPACT_PARTICIPANT_TOOL, APP_CHAT_REQUEST_COMPACTION_TOOL } from "../../shared/appMcpToolContracts";
import { compactionRightNow, compactWithoutAskingOn } from "../../shared/newChatDefaults";
import { machineMayCompact } from "../../hub/hubMachineScope";
import { validMemberRules } from "../../hub/hubServer/requestChecks";
import { memberRulesFrom } from "./hubMemberRules";
import { memberCompactionRightNow } from "./chat/compaction/compactionRight";
import {
  chatConversation, chatParticipant, chatSession, ROLE, selfCompactingChat, selfCompactionActor, testService, waitFor
} from "./chat/test/compactionFixtures";

const MAIN_ROLE = { ...ROLE, id: "main-session-test", label: "Main session" };

function rights(requestCompaction: ChatParticipantRequestPermission) {
  return normalizeChatAgentPermissions({ ...defaultChatAgentPermissions(), requestCompaction });
}

/** Her answer on the member's own card: Compact with "Don't ask again in
 *  this chat" (scope chat), not answered by the main session. */
function herCompactAnswer(participantId: string): ChatAppToolApproval {
  return {
    id: `card-${participantId}`, toolName: APP_CHAT_REQUEST_COMPACTION_TOOL, capability: "compaction.request", requesterParticipantId: participantId,
    requesterHandle: "admin", request: { type: "self_compaction" }, summary: "Compact", status: "approved", approvalScope: "chat",
    createdAt: "2026-12-03T00:00:00.000Z", updatedAt: "2026-12-03T00:00:00.000Z"
  } as unknown as ChatAppToolApproval;
}

test("the rule: the switch decides ask or allow; her deny always refuses; her Compact with the box holds with the switch off", () => {
  const cases: Array<[ChatParticipantRequestPermission, boolean, boolean, ChatParticipantRequestPermission]> = [
    ["ask", true, false, "allow"],
    ["allow", true, false, "allow"],
    ["deny", true, false, "deny"],
    ["deny", true, true, "deny"],
    // Off: a stored "allow" that only seeded from the switch asks again.
    ["allow", false, false, "ask"],
    ["ask", false, false, "ask"],
    ["deny", false, false, "deny"],
    // Off: her own "Don't ask again in this chat" on its Compact holds.
    ["allow", false, true, "allow"],
    // Her answer counts only while its stored right is still "allow".
    ["ask", false, true, "ask"]
  ];
  for (const [stored, switchOn, herAnswer, expected] of cases) {
    assert.equal(compactionRightNow(stored, switchOn, herAnswer), expected, `${stored} switch ${switchOn ? "on" : "off"}${herAnswer ? " her answer" : ""}`);
  }
  assert.equal(compactWithoutAskingOn(undefined), true, "on unless turned off");
  assert.equal(compactWithoutAskingOn({ compactWithoutAsking: false }), false);

  const member = chatParticipant({ permissions: rights("allow") });
  const conversation = chatConversation([member], []);
  assert.equal(memberCompactionRightNow(conversation, member, false), "ask", "the seed alone");
  conversation.metadata.pendingAppToolApprovals = [herCompactAnswer(member.id)];
  assert.equal(memberCompactionRightNow(conversation, member, false), "allow", "her answer on its card");
  conversation.metadata.pendingAppToolApprovals = [{ ...herCompactAnswer(member.id), answeredBy: { participantId: "main" } } as never];
  assert.equal(memberCompactionRightNow(conversation, member, false), "ask", "answered by the main session, not by her");
});

test("app_chat_request_compaction follows the switch as it is when called, in a chat made before it changed", async () => {
  const member = chatParticipant({ permissions: rights("ask") });
  const conversation = chatConversation([member], [chatSession(member, "session-1")]);
  let compactions = 0;
  const made = testService({
    conversation,
    compactWithoutAsking: true,
    compactSession: async (participant) => { compactions += 1; return { participant, ok: true, sessionId: "session-1" }; }
  });
  let calls = 0;
  // Each in a turn of its own (one turn asks once).
  const ask = () => made.service.requestSelfCompactionFromTool({ ...selfCompactionActor(member), runId: `turn-${++calls}` }, {});
  const pendingCards = (): number => ((made.storage.current.metadata.pendingAppToolApprovals ?? []) as ChatAppToolApproval[]).filter((card) => card.status === "pending").length;

  // On: its stored "ask" (from a chat made while the switch was off) is not asked.
  const queued = await ask();
  assert.equal(queued.status, "queued", JSON.stringify(queued));
  assert.equal(pendingCards(), 0);
  await waitFor(() => compactions === 1, 3_000);

  // Off: her card, never refused and never let through by itself.
  made.settings.compactWithoutAsking = false;
  made.storage.current.metadata.participantSelfCompactionRequestedAtByParticipantId = {};
  const carded = await ask();
  assert.equal(carded.status, "pending_user_approval", JSON.stringify(carded));
  assert.equal(pendingCards(), 1);
  assert.equal(compactions, 1);

  // Her Compact with "Don't ask again in this chat": that member compacts
  // without a card with the switch still off.
  await made.service.respondToAppToolApproval({ conversationId: conversation.id, approvalId: String(carded.approvalId), approve: true, scope: "chat" });
  await waitFor(() => compactions === 2, 3_000);
  made.storage.current.metadata.participantSelfCompactionRequestedAtByParticipantId = {};
  const allowed = await ask();
  assert.equal(allowed.status, "queued", JSON.stringify(allowed));
  assert.equal(pendingCards(), 0);
});

test("a member she denied stays refused with the switch on, and the switch off asks a member whose stored allow was only the seed", async () => {
  const denied = chatParticipant({ id: "denied", handle: "denied", permissions: rights("deny") });
  const seeded = chatParticipant({ id: "seeded", handle: "seeded", permissions: rights("allow") });
  const conversation = chatConversation([denied, seeded], [chatSession(denied, "session-d"), chatSession(seeded, "session-s")]);
  const on = testService({ conversation, compactWithoutAsking: true, compactSession: async (participant) => ({ participant, ok: true }) });
  assert.equal((await on.service.requestSelfCompactionFromTool(selfCompactionActor(denied), {})).status, "rejected");
  const off = testService({ conversation, compactWithoutAsking: false, compactSession: async (participant) => ({ participant, ok: true }) });
  assert.equal((await off.service.requestSelfCompactionFromTool(selfCompactionActor(seeded), {})).status, "pending_user_approval");
});

test("flipped in a running chat: the next turn says the change, with its tools; off, nothing about compacting and a request shows her card", async () => {
  const tools: string[][] = [];
  const asked: Array<Record<string, unknown>> = [];
  const chat = selfCompactingChat({
    participant: { permissions: rights("allow") },
    compactWithoutAsking: true,
    turn: async ({ actor, service, call, options }) => {
      tools.push(((options.appMcp as { toolNames?: string[] } | undefined)?.toolNames) ?? []);
      if (call === 2) asked.push(await service.requestSelfCompactionFromTool(actor, { instructions: "Keep the task." }));
      return `Reply ${call}.`;
    }
  });
  // The chat's main session (not the Chat Assistant the fixture's role is):
  // it is also told about compacting other members.
  const metadata = chat.storage.current.metadata;
  metadata.mainSessionParticipantId = chat.participant.id;
  metadata.participants[0].roleConfigId = MAIN_ROLE.id;
  metadata.participantSessions[0].roleConfigId = MAIN_ROLE.id;
  const read = chat.settings.getPublicSettings.bind(chat.settings);
  chat.settings.getPublicSettings = async () => { const settings = await read(); return { ...settings, chatRoleConfigs: [...settings.chatRoleConfigs, MAIN_ROLE] }; };
  const send = async (content: string, count: number): Promise<void> => {
    await chat.service.sendMessage({ conversationId: chat.conversation.id, runId: `run-${count}`, content });
    await waitFor(() => chat.replies().length === count && chat.storage.current.metadata.running === false, 5_000);
  };

  await send("@admin first", 1);
  assert.match(chat.prompts[0].prompt, /Compaction: when a big stage of your work is finished, your next step is `app_chat_request_compaction`/);
  assert.match(chat.prompts[0].prompt, /Members' compaction: compact another member's context with `app_chat_compact_participant`/);
  assert.ok(tools[0].includes(APP_CHAT_REQUEST_COMPACTION_TOOL));
  assert.ok(tools[0].includes(APP_CHAT_COMPACT_PARTICIPANT_TOOL));

  chat.settings.compactWithoutAsking = false;
  await send("@admin second", 2);
  const second = chat.prompts[1].prompt;
  assert.match(second, /Your access changed:/, "said as an access change, not the whole instructions again");
  assert.doesNotMatch(second, /Compaction:|compact your context|Members' compaction|app_chat_compact_participant/);
  assert.ok(tools[1].includes(APP_CHAT_REQUEST_COMPACTION_TOOL), "the tool stays: a call shows her card");
  assert.ok(tools[1].includes(APP_CHAT_COMPACT_PARTICIPANT_TOOL), "and compacting another member: on her card (chat.compact.memberCard.test.ts)");
  assert.equal(asked[0]?.status, "pending_user_approval", JSON.stringify(asked[0]));
  assert.equal(chat.approvals().filter((card) => card.status === "pending").length, 1);

  await chat.service.respondToAppToolApproval({ conversationId: chat.conversation.id, approvalId: chat.approvals()[0].id, approve: false, scope: "once" });
  await waitFor(() => chat.replies().length === 3 && chat.storage.current.metadata.running === false, 5_000);
  chat.settings.compactWithoutAsking = true;
  await send("@admin fourth", 4);
  const fourth = chat.prompts.at(-1)!.prompt;
  assert.match(fourth, /Your access changed:[\s\S]*Compaction: when a big stage of your work is finished/);
  assert.ok(tools.at(-1)!.includes(APP_CHAT_COMPACT_PARTICIPANT_TOOL));
});

test("the User's server holds a machine's main session to her switch as her computer published it", () => {
  const main = chatParticipant({ id: "main-id", handle: "main", homeMachineId: "box", permissions: rights("ask") });
  const worker = chatParticipant({ id: "worker-id", handle: "worker" });
  const conversation: Conversation = chatConversation([main, worker], []);
  conversation.metadata.mainSessionParticipantId = main.id;
  const asked = { kind: "compaction", requestedByParticipantId: main.id };
  assert.equal(machineMayCompact(conversation, "box", worker.id, asked), false, "a computer from before: its stored right");
  assert.equal(machineMayCompact(conversation, "box", worker.id, asked, { compactWithoutAsking: true }), true, "on: its stored ask is not asked");
  const seeded = { ...conversation, metadata: { ...conversation.metadata, participants: [{ ...main, permissions: rights("allow") }, worker] as ChatParticipant[] } };
  assert.equal(machineMayCompact(seeded, "box", worker.id, asked, { compactWithoutAsking: false }), false, "off: the seed alone");
  (seeded.metadata as Conversation["metadata"]).pendingAppToolApprovals = [herCompactAnswer(main.id)];
  assert.equal(machineMayCompact(seeded, "box", worker.id, asked, { compactWithoutAsking: false }), true, "off: her answer on its card");
  const denied = { ...conversation, metadata: { ...conversation.metadata, participants: [{ ...main, permissions: rights("deny") }, worker] as ChatParticipant[] } };
  assert.equal(machineMayCompact(denied, "box", worker.id, asked, { compactWithoutAsking: true }), false, "her deny");

  // Off: her Compact on the main session's card naming that member, once.
  const card = { ...herCompactAnswer(main.id), id: "card-member", status: "pending", approvalScope: undefined,
    request: { type: "self_compaction", instructions: "Keep it.", targetParticipantId: worker.id, targetHandle: "worker" } };
  const answered = (answer: Record<string, unknown>): HubUserApproval[] => [{
    cardId: "c1", conversationId: conversation.id, cardKind: "permission", participantId: main.id, card: { approval: card }, state: "answered",
    answer, answerOpId: "op-answer"
  } as unknown as HubUserApproval];
  const withCard = { ...asked, approvalId: "card-member" };
  const off = { compactWithoutAsking: false };
  // Its stored "allow" only the seed, no answer of hers in this chat yet.
  (seeded.metadata as Conversation["metadata"]).pendingAppToolApprovals = [];
  assert.deepEqual(machineMayCompact(seeded, "box", worker.id, withCard, off, answered({ approve: true, scope: "once" })), { grant: `compact:op-answer:${worker.id}` });
  assert.equal(machineMayCompact(seeded, "box", worker.id, withCard, off, answered({ approve: true, scope: "once" }), new Set([`compact:op-answer:${worker.id}`])), false, "once");
  assert.equal(machineMayCompact(seeded, "box", worker.id, withCard, off, answered({ approve: false })), false, "Not now");
  assert.equal(machineMayCompact(seeded, "box", worker.id, withCard, off, answered({ approve: true, auto: true })), false, "never a machine's own word");
  assert.equal(machineMayCompact(seeded, "box", "other-id", withCard, off, answered({ approve: true })), false, "only the member it names");
  assert.equal(machineMayCompact(seeded, "box", worker.id, asked, off, answered({ approve: true })), false, "only the compaction that names her card");
  assert.equal(machineMayCompact(denied, "box", worker.id, withCard, off, answered({ approve: true })), false, "never over her deny");

  // Her computer publishes it, and the server keeps it.
  const settings = { chatRoleConfigs: [], chatParticipantConfigs: [] };
  assert.equal(memberRulesFrom({ ...settings, newChatDefaults: { compactWithoutAsking: false } }).compactWithoutAsking, false);
  assert.equal(memberRulesFrom(settings).compactWithoutAsking, true);
  assert.equal(validMemberRules({ version: 1, roles: {}, presets: {}, compactWithoutAsking: false }).compactWithoutAsking, false);
  assert.equal(validMemberRules({ version: 1, roles: {}, presets: {} }).compactWithoutAsking, undefined);
  assert.equal(validMemberRules({ version: 1, roles: {}, presets: {}, compactWithoutAsking: "no" }).compactWithoutAsking, undefined);
});
