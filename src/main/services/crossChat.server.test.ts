import assert from "node:assert/strict";
import test from "node:test";
import { APP_CHAT_CREATE_TOOL, APP_CHAT_MESSAGE_MEMBER_TOOL } from "../../shared/appMcpToolContracts";
import { CROSS_CHAT_CHAIN_MAX, CROSS_CHAT_WAKES_PER_HOUR, crossChatOfMessage, type HubCrossChatRequest } from "../../shared/crossChat";
import { MAIN_SESSION_ROLE_ID } from "../../shared/mainSession";
import { HUB_MEMBER_RULES_DOCUMENT } from "../../hub/hubOps";
import type { ChatAppToolApproval, ChatMessage, ChatParticipant, Conversation } from "../../shared/types";
import type { ChatService } from "./chat";
import { appliers } from "./chat/test/cardFixtures";
import { chatParts } from "./chat/test/chatParts";
import { MAIN_SESSION_ROLE } from "./chat/test/permissionFixtures";
import { messageAuthor } from "./chat/members/identity";
import { participantTurnMode, postJoinsRunningTurn } from "./chat/members/roleRuntime";
import { isPromptContextMessage } from "./chat/turns/promptContextRecords";
import { triggerPromptText } from "./chat/turns/promptSections";
import { memberRulesFrom } from "./hubMemberRules";
import { chat, CHAT_C, permissions as defaults, PROJECT, save, setup, taylor, until } from "./test/tasksServer";
import { withoutSentTimes } from "./chat/test/sentTimes";

/**
 * Messages between chats and chats a main session starts, over a real
 * server, computer and cloud machine (tasksServer.ts): the members' tools as
 * the App MCP calls them. No CLI runs here, so a woken member's turn ends in
 * an error reply, which still says who was woken.
 */

const permissions = { ...defaults, requestParticipants: "allow" as const };
const TRIAGE = "e1e1e1e1-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const TOPIC = "e2e2e2e2-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const mainOf = (id: string, over: Partial<ChatParticipant> = {}): ChatParticipant =>
  ({ id, handle: "main", roleConfigId: MAIN_SESSION_ROLE_ID, kind: "claude-code", permissions: { ...permissions, cliApprovals: true, manageRolesParticipants: "allow" }, ...over });
const triage = mainOf("70000000-0000-4000-8000-000000000001");
const topicMain = mainOf("70000000-0000-4000-8000-000000000002", { homeMachineId: "box" });

const sessionsChat = (id: string, title: string, members: ChatParticipant[], repoPath = PROJECT): Conversation => {
  const made = chat(id, repoPath, members, title);
  return { ...made, metadata: { ...made.metadata, mainSessionParticipantId: members[0]!.id, chatView: "sessions" } };
};

type Answer = { ok: boolean; chatId?: string; member?: string; status?: string; requestId?: string; delivered?: boolean; note?: string; error?: { code: string; message: string } };

async function stand(t: test.TestContext, triageMain = triage) {
  const s = await setup(t);
  await s.hubStorage.hub().setDocument(HUB_MEMBER_RULES_DOCUMENT, memberRulesFrom({ chatRoleConfigs: [MAIN_SESSION_ROLE], chatParticipantConfigs: [] }), new Date().toISOString());
  s.ops.memberRulesChanged();
  await save(s.desktopChat, sessionsChat(TRIAGE, "Slack triage", [triageMain]));
  await save(s.desktopChat, sessionsChat(TOPIC, "Billing", [topicMain, taylor]));
  for (const id of [TRIAGE, TOPIC]) await until(() => s.page(id), (page) => Boolean(page.messages?.length));
  await until(() => chatParts(s.machineChat).store.requireChat(TOPIC).catch(() => undefined), Boolean);
  const call = (service: ChatService, conversationId: string, member: ChatParticipant, tool: string, args: Record<string, unknown>, triggerMessageId?: string) =>
    service.crossChat.toolFromApp({ conversationId, participantId: member.id, roleConfigId: member.roleConfigId, roleConfigVersion: 0, capabilities: [], ...(triggerMessageId ? { triggerMessageId } : {}) } as never, tool, args) as Promise<Answer>;
  const sent = async (id: string) => ((await s.page(id)).messages ?? []).filter((message) => crossChatOfMessage(message));
  const replies = async (id: string) => ((await s.page(id)).messages ?? []).filter((message) => message.role === "participant");
  return { ...s, call, sent, replies };
}

test("a message reaches the named member of a chat on a cloud machine, or its main session, wakes only it, and is written once for one requestId", async (t) => {
  const { call, sent, replies, desktopChat } = await stand(t);
  const first = await call(desktopChat, TRIAGE, triage, APP_CHAT_MESSAGE_MEMBER_TOOL, { chatId: TOPIC, text: "Anna asks for the invoice.", requestId: "slack-1" });
  assert.deepEqual([first.ok, first.delivered, first.member, first.chatId], [true, true, "@main", TOPIC], JSON.stringify(first));
  const again = await call(desktopChat, TRIAGE, triage, APP_CHAT_MESSAGE_MEMBER_TOOL, { chatId: TOPIC, text: "Anna asks for the invoice.", requestId: "slack-1" });
  assert.equal(again.ok, true);
  const [message, ...more] = await sent(TOPIC);
  assert.equal(more.length, 0, "sent again, it is there once");
  const notice = crossChatOfMessage(message!)!;
  assert.deepEqual([notice.participantId, notice.by, notice.fromChatId, notice.fromChatTitle, notice.text, notice.chain], [topicMain.id, "@main", TRIAGE, "Slack triage", "Anna asks for the invoice.", 1]);
  await until(() => replies(TOPIC), (found) => found.some((reply) => reply.participantId === topicMain.id && reply.status !== "pending"));
  assert.deepEqual([...new Set((await replies(TOPIC)).map((reply) => reply.participantId))], [topicMain.id], "taylor is not woken");
  assert.deepEqual([await sent(TRIAGE), await replies(TRIAGE)], [[], []], "its reply there wakes nobody here");
  const named = await call(desktopChat, TRIAGE, triage, APP_CHAT_MESSAGE_MEMBER_TOOL, { chatId: TOPIC, member: "@Taylor", text: "And you?" });
  assert.equal(named.member, "@taylor");
  await until(() => replies(TOPIC), (found) => found.some((reply) => reply.participantId === taylor.id));
});

test("a member whose machine is off gets its messages in the order they were sent when it is back, and the sender hears that they wait", async (t) => {
  const { call, desktopChat, machineLink, hubStorage, connected, machineDeviceId } = await stand(t);
  await machineLink.stop();
  connected.delete(machineDeviceId);
  const sentIds: string[] = [];
  for (const text of ["First", "Second", "Third", "Fourth"]) {
    const answer = await until(() => call(desktopChat, TRIAGE, triage, APP_CHAT_MESSAGE_MEMBER_TOOL, { chatId: TOPIC, text, requestId: text }), (item) => item.ok);
    assert.equal(answer.delivered, false);
    assert.match(answer.note!, /waits there: the machine, where @main runs, is not connected now.*do not send it again/);
    const notice = (await hubStorage.getConversation(TOPIC))!.messages.find((message) => crossChatOfMessage(message)?.text === text)!;
    sentIds.push(notice.id);
  }
  // A device that was away reads the chat whole, and starts what waits so.
  assert.deepEqual((await hubStorage.hubOps().turnsFor(TOPIC, [...sentIds].reverse())).map((turn) => turn.messageId), sentIds);
});

test("what is not delivered says why: an archived chat, a member that left, another project, a deleted chat, its own chat", async (t) => {
  const { call, desktopChat, page, sent } = await stand(t);
  const why = async (args: Record<string, unknown>) => {
    const answer = await call(desktopChat, TRIAGE, triage, APP_CHAT_MESSAGE_MEMBER_TOOL, { text: "Hi", ...args });
    assert.equal(answer.ok, false, JSON.stringify(answer));
    return `${answer.error!.code}: ${answer.error!.message}`;
  };
  assert.match(await why({ chatId: TOPIC, member: "gone" }), /^not_found: .*@gone is not in “Billing”.*Its members: @main, @taylor/);
  assert.match(await why({ chatId: CHAT_C, member: "taylor" }), /^access_denied: .*another project/);
  assert.match(await why({ chatId: "99999999-9999-4999-8999-999999999999" }), /^not_found: .*no such chat/);
  assert.match(await why({ chatId: TRIAGE }), /^invalid_request: .*this chat/);
  // Taylor may ask members only by her approval, which no message to another chat has.
  const asks = await call(desktopChat, TOPIC, taylor, APP_CHAT_MESSAGE_MEMBER_TOOL, { chatId: TRIAGE, text: "Hi" });
  assert.match(`${asks.error?.code}: ${asks.error?.message}`, /^access_denied: .*approves each request of @taylor.*Ask your chat's main session/);
  await desktopChat.setArchived({ conversationId: TOPIC, archived: true });
  await until(async () => (await page(TOPIC)).conversation.metadata.archived, (archived) => archived === true);
  assert.match(await why({ chatId: TOPIC }), /^not_delivered: .*archived/);
  assert.deepEqual(await sent(TOPIC), []);
});

test("members answering each other stop after a row of messages, and one member wakes another only so often an hour", async (t) => {
  const { desktopLink, machineLink, sent, clock, hubStorage } = await stand(t);
  const send = (from: "desktop" | "machine", text: string, triggerMessageId?: string, chainRootId?: string) => {
    const [link, conversationId, participantId, chatId] = from === "desktop" ? [desktopLink, TRIAGE, triage.id, TOPIC] as const : [machineLink, TOPIC, topicMain.id, TRIAGE] as const;
    return link.crossChat({ action: "message", conversationId, participantId, chatId, text, requestId: text.replace(/\W/g, "-"), triggerMessageId, chainRootId } as HubCrossChatRequest);
  };
  let trigger: string | undefined;
  for (let n = 1; n <= CROSS_CHAT_CHAIN_MAX; n += 1) {
    const result = await send(n % 2 ? "desktop" : "machine", `row ${n}`, trigger);
    assert.ok(result.ok, JSON.stringify(result));
    trigger = result.value.messageId;
  }
  const over = await send("desktop", "row over", trigger);
  assert.equal(!over.ok && over.error.code, "limit");
  const resumed = await send("desktop", "row over by an answer here", undefined, trigger);
  assert.equal(!resumed.ok && resumed.error.code, "limit", "asking a member of its own chat in between starts no new row");
  assert.equal((await sent(TOPIC)).at(-1)?.metadata?.crossChat?.chain, CROSS_CHAT_CHAIN_MAX - 1);

  // The rest of the hour's messages, as the server keeps them.
  await hubStorage.sqlExecutor().runSql(`with recursive n(i) as (select ${CROSS_CHAT_CHAIN_MAX / 2 + 2} union all select i + 1 from n where i < ${CROSS_CHAT_WAKES_PER_HOUR})
    insert into hub_cross_chat_sends select 'kept-' || i, request_hash, kind, from_chat, from_member, to_chat, to_member, at, answer_json
    from n, (select * from hub_cross_chat_sends where from_chat = '${TRIAGE}' limit 1);`);
  assert.ok((await send("desktop", "the last of the hour")).ok);
  const often = await send("desktop", "hour over");
  assert.equal(!often.ok && often.error.code, "limit");
  clock.now = new Date(clock.now.getTime() + 61 * 60_000);
  assert.ok((await send("desktop", "next hour")).ok);
});

test("a main session starts a chat that works at once, on its own place and rights, and writes there later; only a main session may", async (t) => {
  const { call, page, sent, replies, desktopChat, machineChat, hubStorage } = await stand(t);
  const refusedCall = await call(desktopChat, TOPIC, taylor, APP_CHAT_CREATE_TOOL, { title: "New", message: "Do it" });
  assert.equal(refusedCall.error?.code, "not_allowed");

  const made = await call(machineChat, TOPIC, topicMain, APP_CHAT_CREATE_TOOL, { title: "Refund for Anna", message: "Anna wants a refund.", requestId: "topic-7" });
  assert.equal(made.ok, true, JSON.stringify(made));
  const id = made.chatId!;
  const conversation = (await page(id)).conversation;
  const [member] = conversation.metadata.participants as ChatParticipant[];
  assert.deepEqual([conversation.title, conversation.repoPath, member?.roleConfigId, member?.homeMachineId, conversation.metadata.mainSessionParticipantId, conversation.metadata.chatView],
    ["Refund for Anna", PROJECT, MAIN_SESSION_ROLE_ID, "box", member?.id, "sessions"]);
  assert.equal(crossChatOfMessage((await sent(id))[0]!)?.newChatDepth, 1);
  await until(() => replies(id), (found) => found.some((reply) => reply.participantId === member!.id));
  assert.equal((await call(machineChat, TOPIC, topicMain, APP_CHAT_CREATE_TOOL, { title: "Refund for Anna", message: "Anna wants a refund.", requestId: "topic-7" })).chatId, id, "asked again, the same chat");
  assert.equal((await call(machineChat, TOPIC, topicMain, APP_CHAT_MESSAGE_MEMBER_TOOL, { chatId: id, text: "She added a detail." })).ok, true);
  assert.equal((await sent(id)).length, 2);

  // Around the app: a machine asks for a main session elsewhere, or with more rights.
  const forged = async (mainSession: ChatParticipant) => hubStorage && (await (machineChat.crossChat as unknown as { ask(request: unknown): Promise<{ ok: boolean; error?: { message: string } }> }).ask({
    action: "create", conversationId: TOPIC, participantId: topicMain.id, requestId: `forged-${mainSession.id}`, title: "Forged", text: "x", mainSession
  }));
  const forgedMembers: Array<Partial<ChatParticipant>> = [{ homeMachineId: undefined }, { permissions: { ...permissions, cliApprovals: true, manageRolesParticipants: "allow" as const, workspaceWrite: true, shell: { enabled: true } as never } }];
  for (const [index, over] of forgedMembers.entries()) {
    const result = await forged(mainOf(`70000000-0000-4000-8000-00000000001${index}`, { homeMachineId: "box", ...over }));
    assert.match(result.error?.message ?? "", /needs User's approval/, JSON.stringify(over));
  }
});

test("under Manage members \"ask\" a new chat waits on her card: declined, nothing starts; approved, it starts and the main session learns its id", async (t) => {
  const { call, page, sent, desktopChat, desktopLink } = await stand(t, mainOf(triage.id, { permissions: { ...permissions, cliApprovals: true, manageRolesParticipants: "ask" } }));
  const ask = (title: string, requestId: string) => call(desktopChat, TRIAGE, triage, APP_CHAT_CREATE_TOOL, { title, message: `About ${title}`, requestId });
  const local = async () => (await chatParts(desktopChat).store.requireChat(TRIAGE));
  const waiting = await ask("Declined one", "c-1") as Answer & { approvalId: string };
  assert.equal(waiting.status, "pending_user_approval", JSON.stringify(waiting));
  assert.equal((await ask("Declined one", "c-1") as Answer & { approvalId: string }).approvalId, waiting.approvalId, "asked again, the same card");
  await desktopChat.respondToAppToolApproval({ conversationId: TRIAGE, approvalId: waiting.approvalId, approve: false });
  assert.ok((await local()).messages.some((message: ChatMessage) => /User declined: Start the chat “Declined one”.*No chat was started/.test(message.content)));

  // Approved while the server is away: it starts once the server is back, after a restart too.
  const second = await ask("Approved one", "c-2") as Answer & { approvalId: string };
  const started = desktopChat.crossChat as unknown as { approvedRetryMs: number[]; queuedIn?: unknown; starting: Set<string> };
  started.approvedRetryMs = [];
  desktopChat.crossChat.setAccess(() => undefined);
  await desktopChat.respondToAppToolApproval({ conversationId: TRIAGE, approvalId: second.approvalId, approve: true });
  const queued = async () => (await local()).metadata.pendingAppToolApprovals!.find((approval: ChatAppToolApproval) => approval.id === second.approvalId)!.newChatQueued;
  await until(async () => started.starting.size, (size) => size === 0);
  assert.ok(await queued());
  started.queuedIn = undefined;
  desktopChat.crossChat.setAccess(() => desktopLink);
  await desktopChat.resumeServerTurns();
  const told = await until(local, (conversation) => conversation.messages.some((message: ChatMessage) => /it is started \(chatId /.test(message.content)));
  const id = /chatId ([0-9a-f-]{36})/.exec(told.messages.find((message: ChatMessage) => /it is started/.test(message.content))!.content)![1]!;
  assert.equal((await page(id)).conversation.title, "Approved one");
  assert.equal((await sent(id))[0]?.metadata?.crossChat?.text, "About Approved one");
  assert.equal(await queued(), undefined);
});

test("a cloud machine's main session starts a chat in another place only by her approval of that very chat", async (t) => {
  const { call, page, desktopChat, machineChat, machineStorage, owner } = await stand(t);
  machineChat.setCardAppliers(async () => appliers(machineStorage, machineChat, owner.deviceId, "machine"));
  chatParts(machineChat).host.publishedPlaces = [{ name: "computer", ready: ["claude-code"] }, { id: "box", name: "Box", ready: ["claude-code"] }];
  const asked = await call(machineChat, TOPIC, topicMain, APP_CHAT_CREATE_TOOL, { title: "On the computer", message: "Use the browser there.", place: "computer" });
  assert.equal(asked.status, "pending_user_approval", JSON.stringify(asked));
  const local = async () => chatParts(desktopChat).store.requireChat(TOPIC);
  const card = await until(local, (conversation) => Boolean(conversation.metadata.pendingAppToolApprovals?.length)).then((conversation) => conversation.metadata.pendingAppToolApprovals![0]!);
  await desktopChat.answerAppToolApprovalCard({ conversationId: TOPIC, approvalId: card.id, approve: true });
  const told = await until(local, (conversation) => conversation.messages.some((message: ChatMessage) => /User approved the chat/.test(message.content)));
  const line = told.messages.find((message: ChatMessage) => /User approved the chat/.test(message.content))!.content;
  const id = /it is started \(chatId ([0-9a-f-]{36})/.exec(line)?.[1];
  assert.ok(id, line);
  const [member] = (await page(id)).conversation.metadata.participants as ChatParticipant[];
  assert.equal(member?.homeMachineId, undefined);
});

test("the message goes into the running turn of every CLI that can take one, and its member reads who wrote it and how to answer", () => {
  const notice = { participantId: topicMain.id, by: "@main", fromParticipantId: triage.id, fromChatId: TRIAGE, fromChatTitle: "Slack triage", text: "/deploy now?", chain: 1 };
  const message: ChatMessage = { id: "m", role: "system", content: "", createdAt: "2026-12-23T10:00:00.000Z", status: "done", metadata: { crossChat: notice, serverWriter: "server" } };
  const joins = (over: Partial<ChatParticipant>) => postJoinsRunningTurn({ ...topicMain, ...over }, message);
  assert.deepEqual([joins({}), joins({ kind: "codex-cli" }), joins({ kind: "grok-cli" }), joins({ kind: "gemini-cli" }), joins({ kind: "gemini-cli", hostId: "key" })], [true, true, true, true, false]);
  assert.equal(participantTurnMode(topicMain, message), "shared");
  const prompt = withoutSentTimes(triggerPromptText(topicMain, message, "abcd1234"));
  assert.match(prompt, /^<<<APP abcd1234>>>\n@main of another chat of this project \(chatId e1e1e1e1/);
  assert.match(prompt, /<<<MESSAGE abcd1234 from @main>>>\nWritten in chat "Slack triage":\n\n\/deploy now\?\n<<<END MESSAGE abcd1234>>>$/);
  assert.deepEqual([isPromptContextMessage(message), messageAuthor(message)], [true, "@main of another chat"], "a session begun anew reads it with the rest of the chat");
  assert.match(triggerPromptText(topicMain, { ...message, metadata: { ...message.metadata, crossChat: { ...notice, newChatDepth: 1 } } }, "abcd1234"), /started this chat, and you are its main session/);
});
