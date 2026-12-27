import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, request as httpRequest, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { hubTurnOfRun, hubTurnRunId, type HubChatPage, type HubOp, type HubOpsResponse } from "../../shared/hubOps";
import type { ChatMessage, ChatParticipant, Conversation } from "../../shared/types";
import { defaultChatAgentPermissions, normalizeChatAgentPermissions } from "../../shared/agentPermissions";
import { waitingRequests } from "../../shared/waitingMessages";
import { HubOps } from "../../hub/hubOps";
import { HubServer } from "../../hub/hubServer";
import { ChatService, REPLIES_REPAIRED_KEY } from "./chat";
import { PARTICIPANT_REQUEST_TAKEN_BACK } from "./chat/constants";
import { endAbortedServerTurn } from "./chat/runs/runOwnerRecords";
import { takenBackMessageIds } from "./chat/turns/takenBackMessages";
import { chatParts } from "./chat/test/chatParts";
import { MAIN_ROLE } from "./chat/test/forkFixtures";
import { DeviceIdentityService, createDeviceIdentity } from "./deviceIdentity";
import { ChatSearchService } from "./chatSearch";
import { signHubRequest, type HubSigningIdentity } from "./hubAuth";
import { HUB_OP_TAKEN_BACK } from "./hubOpsClient";
import { ServerChatLink } from "./serverChatLink";
import { StorageService } from "./storage";

const desk: ChatParticipant = { id: "11111111-1111-4111-8111-111111111111", handle: "taylor", roleConfigId: "software-engineer", kind: "claude-code" };

/** A pass-through to the hub that can refuse everything (the server is
 *  unreachable) and let it through again. */
async function gate(target: string): Promise<{ url: string; block(): void; open(): void; close(): Promise<void> }> {
  let blocked = false;
  const server: Server = createServer((incoming, outgoing) => {
    if (blocked) {
      outgoing.writeHead(503).end();
      incoming.resume();
      return;
    }
    const url = new URL(incoming.url ?? "/", target);
    const forward = httpRequest(url, { method: incoming.method, headers: incoming.headers }, (answer) => {
      outgoing.writeHead(answer.statusCode ?? 502, answer.headers);
      answer.pipe(outgoing);
    });
    forward.on("error", () => outgoing.writeHead(502).end());
    incoming.pipe(forward);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    block: () => { blocked = true; },
    open: () => { blocked = false; },
    close: () => new Promise((resolve) => { server.closeAllConnections?.(); server.close(() => resolve()); })
  };
}

interface Turn { participantId: string; triggerId: string; runId: string; signal?: AbortSignal; options?: Record<string, unknown>; finish?: () => void }

async function setup(t: test.TestContext) {
  const dir = await mkdtemp(path.join(tmpdir(), "accord-server-turns-"));
  // The computer: its identity owns the server.
  const storage = new StorageService({ dbPath: path.join(dir, "desktop.sqlite3") });
  const events = new DeviceIdentityService(storage);
  const identity = await events.getOrCreateDeviceIdentity();
  // The server.
  const hubStorage = new StorageService({ dbPath: path.join(dir, "hub.sqlite3") });
  await hubStorage.init();
  await hubStorage.hub().setOwner({ deviceId: identity.originId, publicKeyDerBase64: identity.publicKeyDerBase64, name: "Desktop", addedAt: new Date().toISOString() });
  const phone = createDeviceIdentity(new Date().toISOString());
  await hubStorage.hub().replaceRoster([{ deviceId: phone.originId, publicKeyDerBase64: phone.publicKeyDerBase64, role: "phone", name: "Phone", addedAt: "", scope: { scope: "device" } }], new Date().toISOString());
  const ops = new HubOps(hubStorage);
  const hubServer = new HubServer({ hubId: "hub-test", version: "test", storage: hubStorage, search: new ChatSearchService(hubStorage), vapidPublicKey: "BPUB", ops });
  const http = await hubServer.listenHttp(0, "127.0.0.1");
  const hubUrl = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;
  const front = await gate(hubUrl);
  // The chat service, with the member's turn played by the test.
  const turns: Turn[] = [];
  let release: (() => void) | undefined;
  let holdTurns = false;
  const settings = {
    async getPublicSettings() { return { chatRoleConfigs: [MAIN_ROLE], chatParticipantConfigs: [], providers: [{ kind: "claude-code", enabled: true }] }; },
    async listMachines() { return []; }
  };
  const cliRunner = { async detectAgents() { return []; }, async contextUsageForSession() { return undefined; }, async closeConversationSessions() { return undefined; } };
  const playTurn = async (_conversation: unknown, participant: unknown, trigger: unknown, runId: unknown, signal: unknown, _progress: unknown, options: unknown): Promise<ChatMessage[]> => {
    const turn: Turn = { participantId: (participant as ChatParticipant).id, triggerId: (trigger as ChatMessage).id, runId: runId as string, signal: signal as AbortSignal,
      options: options as Record<string, unknown> };
    turns.push(turn);
    // Its prompt is in the member's CLI now (ParticipantTurn's onPromptSent).
    (options as { writeGate?: { markWritten(): void } }).writeGate?.markWritten();
    if (holdTurns) {
      await new Promise<void>((resolve) => {
        release = resolve;
        turn.finish = resolve;
        (signal as AbortSignal | undefined)?.addEventListener("abort", () => resolve(), { once: true });
      });
    }
    if ((signal as AbortSignal | undefined)?.aborted) throw new Error("Chat run cancelled.");
    const pending = (options as { existingPendingMessage?: ChatMessage }).existingPendingMessage ?? { id: `reply-${runId}`, role: "participant", createdAt: new Date().toISOString() } as ChatMessage;
    pending.content = `reply to ${(trigger as ChatMessage).content}`;
    pending.status = "done";
    return [pending];
  };
  // The computer's app: its chat service and its link to the server. A
  // restart builds both again on the same database.
  const links: ServerChatLink[] = [];
  const boot = (): { chat: ChatService; link: ServerChatLink } => {
    const chat = new ChatService(storage as never, settings as never, cliRunner as never, { async write() { return undefined; } } as never);
    (chatParts(chat).participantTurn as unknown as { runParticipantTurn: typeof playTurn }).runParticipantTurn = playTurn;
    const link = new ServerChatLink({
      storage, chat,
      identity: () => events.getOrCreateDeviceIdentity(),
      hubConfig: async () => ({ url: front.url }),
      machineNames: async () => [],
      movesChats: true,
      log: () => undefined
    });
    links.push(link);
    return { chat, link };
  };
  const { chat, link } = boot();
  t.after(async () => {
    for (const each of links) await each.stop();
    await front.close();
    await hubServer.close();
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  const call = async <T>(who: HubSigningIdentity, method: string, pathWithQuery: string, body?: unknown): Promise<T> => {
    const text = body === undefined ? "" : JSON.stringify(body);
    const response = await fetch(`${hubUrl}${pathWithQuery}`, { method, headers: { authorization: signHubRequest(who, { method, pathWithQuery, body: text }),
      ...(body === undefined ? {} : { "content-type": "application/json" }) }, ...(body === undefined ? {} : { body: text }) });
    return await response.json() as T;
  };
  const page = (conversationId: string) => call<HubChatPage>(phone, "GET", `/v3/chat?conversationId=${conversationId}`);
  const phoneWrite = (op: HubOp) => call<HubOpsResponse>(phone, "POST", "/v3/ops", { ops: [op] });
  return {
    storage, chat, link, front, phone, identity, turns, page, phoneWrite,
    /** A turn as the server holds it (a page lists only the turns of the messages on it). */
    hubTurn: (runId: string) => hubStorage.hubOps().turn(runId),
    hold: () => { holdTurns = true; },
    release: () => { holdTurns = false; release?.(); },
    /** The app starts again: a new chat service and link on the same database. */
    restart: async () => {
      const device = boot();
      await device.link.start();
      return device;
    }
  };
}

async function until<T>(read: () => Promise<T>, done: (value: T) => boolean, ms = 10_000): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await read();
    if (done(value)) return value;
    if (Date.now() > deadline) throw new Error(`Timed out; last: ${JSON.stringify(value).slice(0, 2_000)}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

function localChat(id: string, messages: ChatMessage[] = []): Conversation {
  const at = "2026-10-28T08:00:00.000Z";
  return {
    id, title: "Plans", kind: "chat", createdAt: at, updatedAt: at, findings: [],
    messages: [{ id: `${id}-start`, role: "system", content: "Chat started.", createdAt: at, status: "done" }, ...messages],
    metadata: { participants: [desk], participantSessions: [], running: false, warnings: [] }
  } as Conversation;
}

const save = (chat: ChatService, conversation: Conversation) => (chatParts(chat).store as unknown as { saveConversation(c: Conversation): Promise<void> }).saveConversation(conversation);

test("the computer moves its chats to the server once, then a message it sends is accepted before its member starts and the reply is the server's", async (t) => {
  const h = await setup(t);
  await save(h.chat, localChat("chat-a"));
  await h.link.start();
  // Moved: the server has the chat as this computer held it.
  const moved = await until(() => h.page("chat-a"), (page) => Boolean((page as { messages?: unknown[] }).messages?.length));
  assert.equal(moved.conversation.title, "Plans");
  await h.chat.sendMessage({ conversationId: "chat-a", content: "@taylor hello" } as never);
  const done = await until(() => h.page("chat-a"), (page) => page.messages.some((message) => message.role === "participant" && message.status === "done"));
  const user = done.messages.find((message) => message.role === "user")!;
  const reply = done.messages.find((message) => message.role === "participant")!;
  assert.equal(reply.content, "reply to @taylor hello");
  assert.equal(reply.metadata?.serverWriter, h.identity.originId, "the member's reply is written by the device it runs on");
  assert.ok((user.metadata?.serverSeq ?? 0) < (reply.metadata?.serverSeq ?? 0), "the reply comes after the message in the server's order");
  assert.deepEqual(h.turns.map((turn) => turn.runId), [hubTurnRunId(user.id, desk.id)], "the turn the message asked, once");
  const turn = await until(() => h.page("chat-a"), (page) => page.turns.some((item) => item.state === "finished"));
  assert.equal(turn.turns[0].executorDeviceId, h.identity.originId);
  assert.equal(turn.turns[0].outcome, "done");
});

test("while the server is unreachable a message stays unsent and its member does not start; it goes once the server is back (Д13)", async (t) => {
  const h = await setup(t);
  await save(h.chat, localChat("chat-b"));
  await h.link.start();
  await until(() => h.page("chat-b"), (page) => Boolean((page as { messages?: unknown[] }).messages?.length));
  // The one-time move ends (every chat read back) before the server goes away.
  await until(async () => (await h.link.status())?.ready ?? false, (ready) => ready);
  h.front.block();
  await h.chat.sendMessage({ conversationId: "chat-b", content: "@taylor are you there" } as never);
  // Every failed attempt is recorded with its reason (Д12); meanwhile the
  // message waits, unsent, and its member does not start (Д13).
  const failures = await until(() => h.storage.hubClientOps().failures(), (list) => list.length > 0, 15_000);
  assert.match(failures[0].reason, /503/);
  assert.equal(h.turns.length, 0, "the member waits for the server");
  assert.ok(await h.storage.hubClientOps().count("queued") > 0, "the message waits, unsent");
  h.front.open();
  const done = await until(() => h.page("chat-b"), (page) => page.messages.some((message) => message.role === "participant" && message.status === "done"), 40_000);
  assert.equal(done.messages.filter((message) => message.role === "user").length, 1, "sent once");
  assert.equal(h.turns.length, 1);
});

test("a message written on the phone starts the computer's member through the server, and a Stop from the phone stops it", async (t) => {
  const h = await setup(t);
  await save(h.chat, localChat("chat-c"));
  await h.link.start();
  await until(() => h.page("chat-c"), (page) => Boolean((page as { messages?: unknown[] }).messages?.length));
  const at = new Date().toISOString();
  const sent = await h.phoneWrite({ opId: "op-phone-1", kind: "message.create", conversationId: "chat-c",
    message: { id: "phone-m1", role: "user", content: "@taylor from the phone", createdAt: at, metadata: { deliveryTargets: [desk.id] } } as ChatMessage });
  assert.equal(sent.results[0].status, "accepted");
  const done = await until(() => h.page("chat-c"), (page) => page.messages.some((message) => message.role === "participant" && message.status === "done"));
  assert.equal(done.messages.find((message) => message.role === "participant")?.content, "reply to @taylor from the phone");
  // The turn's end reaches the server right after the reply it wrote.
  const ended = await until(() => h.page("chat-c"), (page) => page.turns.some((turn) => turn.runId === hubTurnRunId("phone-m1", desk.id) && turn.state === "finished"));
  assert.equal(ended.messages.filter((message) => message.role === "participant").length, 1, "the turn ran once");
  // A second message whose turn the phone stops while it runs.
  h.hold();
  await h.phoneWrite({ opId: "op-phone-2", kind: "message.create", conversationId: "chat-c",
    message: { id: "phone-m2", role: "user", content: "@taylor long job", createdAt: new Date().toISOString(), metadata: { deliveryTargets: [desk.id] } } as ChatMessage });
  await until(async () => h.turns.length, (count) => count === 2);
  const runId = hubTurnRunId("phone-m2", desk.id);
  await h.phoneWrite({ opId: "op-phone-stop", kind: "turn.stop", conversationId: "chat-c", runId, messageId: "phone-m2", participantId: desk.id });
  await until(async () => h.turns[1].signal?.aborted ?? false, (aborted) => aborted, 10_000);
  const stopped = await until(() => h.page("chat-c"), (page) => page.turns.some((turn) => turn.runId === runId && turn.state === "finished"));
  assert.equal(stopped.turns.find((turn) => turn.runId === runId)?.outcome, "stopped");
  h.release();
});

test("a turn taken on the server and stopped while it waits behind the member's previous turn is ended there as stopped, never left taken", async (t) => {
  const h = await setup(t);
  // A Codex member: a second message waits for its running turn (a Claude
  // member takes it into the running session instead).
  const chat = localChat("chat-d");
  chat.metadata = { ...chat.metadata, participants: [{ ...desk, kind: "codex-cli" }] } as Conversation["metadata"];
  await save(h.chat, chat);
  await h.link.start();
  await until(async () => (await h.link.status())?.ready ?? false, (ready) => ready);
  h.hold();
  await h.chat.sendMessage({ conversationId: "chat-d", content: "@taylor first" } as never);
  await until(async () => h.turns.length, (count) => count === 1);
  await h.chat.sendMessage({ conversationId: "chat-d", content: "@taylor second" } as never);
  // The second is taken here at once and waits for the first to end.
  const second = await until(() => h.page("chat-d"), (page) => page.messages.some((message) => message.content === "@taylor second") &&
    page.turns.some((turn) => turn.messageId === page.messages.find((message) => message.content === "@taylor second")?.id && turn.state === "claimed"));
  const secondId = second.messages.find((message) => message.content === "@taylor second")!.id;
  const runId = hubTurnRunId(secondId, desk.id);
  await h.phoneWrite({ opId: "op-phone-stop-d", kind: "turn.stop", conversationId: "chat-d", runId, messageId: secondId, participantId: desk.id });
  const ended = await until(() => h.hubTurn(runId), (turn) => turn?.state === "finished");
  assert.equal(ended?.outcome, "stopped");
  assert.equal(h.turns.length, 1, "the stopped turn never ran");
  // Taken back before its member took it, her message left the chat (Remove from queue).
  assert.equal((await h.page("chat-d")).messages.some((message) => message.id === secondId), false);
  // The first one ends as usual.
  h.release();
  const firstId = second.messages.find((message) => message.content === "@taylor first")!.id;
  await until(() => h.page("chat-d"), (page) => page.turns.some((turn) => turn.runId === hubTurnRunId(firstId, desk.id) && turn.state === "finished"));
});

test("a member Stop from another device (turn.stop memberStop: true) cancels a waiting claimed turn without marking its message taken back", async (t) => {
  const h = await setup(t);
  const chat = localChat("chat-ms");
  chat.metadata = { ...chat.metadata, participants: [{ ...desk, kind: "codex-cli" }] } as Conversation["metadata"];
  await save(h.chat, chat);
  await h.link.start();
  await until(async () => (await h.link.status())?.ready ?? false, (ready) => ready);
  h.hold();
  await h.chat.sendMessage({ conversationId: "chat-ms", content: "@taylor first" } as never);
  await until(async () => h.turns.length, (count) => count === 1);
  await h.chat.sendMessage({ conversationId: "chat-ms", content: "@taylor waiting message" } as never);
  const second = await until(() => h.page("chat-ms"), (page) => page.messages.some((message) => message.content === "@taylor waiting message") &&
    page.turns.some((turn) => turn.messageId === page.messages.find((message) => message.content === "@taylor waiting message")?.id && turn.state === "claimed"));
  const firstId = second.messages.find((message) => message.content === "@taylor first")!.id;
  const secondId = second.messages.find((message) => message.content === "@taylor waiting message")!.id;
  const firstRunId = hubTurnRunId(firstId, desk.id);
  const secondRunId = hubTurnRunId(secondId, desk.id);
  await h.phoneWrite({ opId: "op-ms-stop-1", kind: "turn.stop", conversationId: "chat-ms", runId: firstRunId, messageId: firstId, participantId: desk.id, memberStop: true });
  await h.phoneWrite({ opId: "op-ms-stop-2", kind: "turn.stop", conversationId: "chat-ms", runId: secondRunId, messageId: secondId, participantId: desk.id, memberStop: true });
  h.release();
  await until(() => h.page("chat-ms"), (page) =>
    page.turns.some((turn) => turn.runId === firstRunId && turn.state === "finished") &&
    page.turns.some((turn) => turn.runId === secondRunId && turn.state === "finished"));
  const afterStop = await h.page("chat-ms");
  assert.equal(afterStop.turns.find((turn) => turn.runId === secondRunId)?.memberStop, true, "memberStop is stored on hub_turns and returned on page reads");
  assert.equal(afterStop.messages.some((message) => Boolean(message.metadata?.takenBack)), false, "memberStop does not write takenBack");
  assert.deepEqual([...takenBackMessageIds(afterStop.messages, desk.id)], [], "waiting message is not excluded from later turns after remote memberStop");
});

test("a turn withdrawn while it waits here behind the member's previous turn ends withdrawn, never ran and is not a Stop; one that runs goes on", async (t) => {
  const h = await setup(t);
  const chat = localChat("chat-w");
  chat.metadata = { ...chat.metadata, participants: [{ ...desk, kind: "codex-cli" }] } as Conversation["metadata"];
  await save(h.chat, chat);
  await h.link.start();
  await until(async () => (await h.link.status())?.ready ?? false, (ready) => ready);
  h.hold();
  await h.chat.sendMessage({ conversationId: "chat-w", content: "@taylor first" } as never);
  await until(async () => h.turns.length, (count) => count === 1);
  await h.chat.sendMessage({ conversationId: "chat-w", content: "@taylor second" } as never);
  const second = await until(() => h.page("chat-w"), (page) => page.messages.some((message) => message.content === "@taylor second") &&
    page.turns.some((turn) => turn.messageId === page.messages.find((message) => message.content === "@taylor second")?.id && turn.state === "claimed"));
  const secondId = second.messages.find((message) => message.content === "@taylor second")!.id;
  const firstId = second.messages.find((message) => message.content === "@taylor first")!.id;
  const runId = hubTurnRunId(secondId, desk.id);
  // Withdrawn on the server by the device that asked: this device takes it
  // back while it still waits here.
  await h.phoneWrite({ opId: "op-phone-withdraw-w", kind: "turn.withdraw", conversationId: "chat-w", runId, messageId: secondId, participantId: desk.id });
  const ended = await until(() => h.page("chat-w"), (page) => page.turns.some((turn) => turn.runId === runId && turn.state === "finished"));
  assert.equal(ended.turns.find((turn) => turn.runId === runId)?.outcome, "withdrawn");
  assert.equal(h.turns.length, 1, "the withdrawn turn never ran");
  const local = await h.storage.getConversation("chat-w");
  assert.equal(local?.messages.some((message) => message.role === "system" && /stopped/i.test(message.content)), false, "no \"stopped\" line: nobody was stopped");
  assert.equal(local?.messages.some((message) => message.role === "participant" && message.metadata?.runId === runId), false, "its waiting bubble went");
  // The running one is not withdrawn: it goes on and ends as usual.
  const firstRun = hubTurnRunId(firstId, desk.id);
  await h.phoneWrite({ opId: "op-phone-withdraw-w1", kind: "turn.withdraw", conversationId: "chat-w", runId: firstRun, messageId: firstId, participantId: desk.id });
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal(h.turns[0].signal?.aborted ?? false, false, "the running turn goes on");
  h.release();
  const done = await until(() => h.page("chat-w"), (page) => page.turns.some((turn) => turn.runId === firstRun && turn.state === "finished"));
  assert.equal(done.turns.find((turn) => turn.runId === firstRun)?.outcome, "done");
});

test("Send now from the phone takes a message waiting for the computer's member into its running turn: one command through the server, nothing is stopped", async (t) => {
  const h = await setup(t);
  const chat = localChat("chat-s");
  chat.metadata = { ...chat.metadata, participants: [{ ...desk, kind: "codex-cli" }] } as Conversation["metadata"];
  await save(h.chat, chat);
  await h.link.start();
  await until(async () => (await h.link.status())?.ready ?? false, (ready) => ready);
  h.hold();
  await h.chat.sendMessage({ conversationId: "chat-s", content: "@taylor first" } as never);
  await until(async () => h.turns.length, (count) => count === 1);
  await h.chat.sendMessage({ conversationId: "chat-s", content: "@taylor second" } as never);
  const waiting = await until(() => h.page("chat-s"), (page) => page.messages.some((message) => message.content === "@taylor second") &&
    page.turns.some((turn) => turn.messageId === page.messages.find((message) => message.content === "@taylor second")?.id && turn.state === "claimed"));
  const firstId = waiting.messages.find((message) => message.content === "@taylor first")!.id;
  const secondId = waiting.messages.find((message) => message.content === "@taylor second")!.id;
  assert.equal(h.turns.length, 1, "the second waits for the end of the turn");
  const sent = await h.phoneWrite({ opId: "op-phone-send-now", kind: "turn.sendNow", conversationId: "chat-s", runId: hubTurnRunId(firstId, desk.id), messageId: firstId,
    participantId: desk.id, waitingRunId: hubTurnRunId(secondId, desk.id) });
  assert.equal(sent.results[0].status, "accepted");
  await until(async () => h.turns.length, (count) => count === 2);
  assert.equal(h.turns[0].signal?.aborted, false, "the running turn is not stopped");
  assert.equal(typeof h.turns[1].options?.steerIntoRunningTurn, "function", "the message goes into the member's running turn");
  for (const turn of h.turns) turn.finish?.();
  h.release();
  const ended = await until(() => h.page("chat-s"), (page) => page.turns.filter((turn) => turn.state === "finished").length === 2);
  assert.equal(ended.turns.find((turn) => turn.runId === hubTurnRunId(firstId, desk.id))?.outcome, "done");
});

test("a request that waits here for its member's turn, not on the server yet, is taken back and sent now from the phone by the run it waits as", async (t) => {
  const h = await setup(t);
  const chat = localChat("chat-r", [{ id: "ask", role: "user", content: "ask taylor", createdAt: "2026-10-28T08:01:00.000Z", status: "done" }]);
  const asker = { ...desk, id: "22222222-2222-4222-8222-222222222222", handle: "drew", permissions: normalizeChatAgentPermissions({ ...defaultChatAgentPermissions(), requestParticipants: "allow" }) };
  chat.metadata = { ...chat.metadata, participants: [{ ...desk, kind: "codex-cli" }, asker] } as Conversation["metadata"];
  await save(h.chat, chat);
  await h.link.start();
  await until(async () => (await h.link.status())?.ready ?? false, (ready) => ready);
  h.hold();
  await h.chat.sendMessage({ conversationId: "chat-r", content: "@taylor first" } as never);
  await until(async () => h.turns.length, (count) => count === 1);
  const asked: Promise<unknown>[] = [];
  const ask = (prompt: string, wants: number) => {
    asked.push(h.chat.requestParticipantsFromTool({ conversationId: "chat-r", participantId: asker.id, roleConfigId: asker.roleConfigId, roleConfigVersion: 1, capabilities: ["participants.request"],
      triggerMessageId: "ask", triggerThreadId: "ask", snapshotMaxSequence: 0, continuation: false, participantRequestDepth: 0
    } as never, { requests: [{ target: desk.handle, prompt }], timeoutMs: 20_000, resumeRequester: false }));
    return until(async () => [...waitingRequests((await h.page("chat-r")).messages, desk.id)], (waiting) => waiting.length === wants);
  };
  const itemOf = async (messageId: string) => (await h.page("chat-r")).messages.find((message) => message.id === messageId)!.metadata!.participantRequest!.items[0]!;
  const phoneAsks = async (kind: "turn.stop" | "turn.sendNow", messageId: string, runId: string, more: object = {}) =>
    assert.equal((await h.phoneWrite({ opId: `op-${kind}-${messageId}`, kind, conversationId: "chat-r", runId: hubTurnOfRun(runId), messageId, participantId: desk.id, ...more } as HubOp)).results[0].status, "accepted");

  const [[gone, waiting]] = await ask("Not needed", 1);
  await phoneAsks("turn.stop", gone, waiting.runId);
  await until(() => itemOf(gone), (item) => item.error === PARTICIPANT_REQUEST_TAKEN_BACK);
  await until(async () => waitingRequests((await h.page("chat-r")).messages, desk.id).size, (count) => count === 0);
  assert.equal(h.turns[0].signal?.aborted, false, "the running turn is not stopped");

  const [[now, second]] = await ask("Use blue", 1);
  await phoneAsks("turn.sendNow", second.behind!.messageId!, second.behind!.runId, { waitingRunId: hubTurnOfRun(second.runId) });
  await until(async () => h.turns.length, (count) => count === 2);
  assert.deepEqual([h.turns[1].triggerId, typeof h.turns[1].options?.steerIntoRunningTurn, h.turns[0].signal?.aborted], [now, "function", false]);
  h.release();
  for (const turn of h.turns) turn.finish?.();
  await until(() => itemOf(now), (item) => item.status === "answered");
  await Promise.all(asked);
  assert.equal(await h.chat.waitForRunsToEnd(10_000), true);
});

test("a claim stopped before it ran is never left taken: taken back if unsent, finished as stopped if the server gave it", async () => {
  const chat = new ChatService({} as never, {} as never, {} as never, { async write() { return undefined; } } as never);
  const turn = { conversationId: "chat-e", runId: "turn-m-p", messageId: "m", participantId: "p" };
  const run = async (withdrawal: unknown, answer?: unknown): Promise<string[]> => {
    const sent: HubOp[] = [];
    const link = {
      withdraw: async () => withdrawal,
      opAnswered: async () => answer,
      enqueue: async (ops: HubOp[]) => { sent.push(...ops); }
    };
    await endAbortedServerTurn(link as never, turn as never, "op-claim");
    return sent.map((op) => op.kind === "turn.finish" ? `finish:${op.outcome}` : op.kind);
  };
  assert.deepEqual(await run({ status: "withdrawn", attempted: false }), ["turn.stop"], "never sent: the turn is only stopped");
  assert.deepEqual(await run({ status: "missing" }), ["turn.stop"]);
  assert.deepEqual(await run({ status: "withdrawn", attempted: true }), ["turn.stop", "finish:stopped"], "a failed request may have carried it");
  assert.deepEqual(await run({ status: "in-flight" }, { status: "accepted", seq: 5, claim: "claimed" }), ["turn.stop", "finish:stopped"]);
  assert.deepEqual(await run({ status: "in-flight" }, { status: "rejected", reason: HUB_OP_TAKEN_BACK }), ["turn.stop", "finish:stopped"],
    "its request failed after it was taken back: it may have reached the server");
  assert.deepEqual(await run({ status: "answered", outcome: { status: "accepted", seq: 5, claim: "already-yours" } }), ["turn.stop", "finish:stopped"]);
  assert.deepEqual(await run({ status: "answered", outcome: { status: "accepted", seq: 5, claim: "stopped" } }), ["turn.stop"], "stopped there already");
  assert.deepEqual(await run({ status: "answered", outcome: { status: "rejected", reason: "no" } }), ["turn.stop"]);
});

/** A member's turn running here when the link to the server stops (the app
 *  quitting: main.ts stops it in before-quit while the members still end; or
 *  a new server paired: restartServerChatLink). Its reply ends a moment later,
 *  then a link starts again: the app's next start, or the same link. */
async function endsWhileTheLinkIsStopped(t: test.TestContext, chatId: string, how: { then: "restart" | "same link" }) {
  const h = await setup(t);
  await save(h.chat, localChat(chatId));
  await h.link.start();
  await until(async () => (await h.link.status())?.ready ?? false, (ready) => ready);
  h.hold();
  await h.chat.sendMessage({ conversationId: chatId, content: "@taylor long essay" } as never);
  await until(async () => h.turns.length, (count) => count === 1);
  const running = await until(() => h.page(chatId), (page) => page.messages.some((message) => message.role === "participant" && message.status === "pending"));
  const replyId = running.messages.find((message) => message.role === "participant")!.id;
  await h.link.stop();
  h.release();
  const local = await until(async () => (await h.storage.getConversation(chatId))?.messages.find((message) => message.id === replyId),
    (message) => message !== undefined && message.status !== "pending");
  // The app that quit is gone: nothing of it writes any more.
  await h.chat.settleChatSaves();
  if (how.then === "restart") await h.restart();
  else await h.link.start();
  // The phone reads the server: the reply as the computer shows it, never
  // a member left running there.
  const settled = await until(() => h.page(chatId), (page) => page.messages.find((message) => message.id === replyId)?.status !== "pending" &&
    page.turns.every((turn) => turn.state === "finished"), 15_000).catch(async () => {
    const last = await h.page(chatId);
    return assert.fail(`the server never got the end: reply ${last.messages.find((message) => message.id === replyId)?.status}, ` +
      `turns ${last.turns.map((turn) => `${turn.state}/${turn.outcome ?? "-"}`).join(", ")}`);
  });
  return { h, local: local!, reply: settled.messages.find((message) => message.id === replyId)!, turns: settled.turns };
}

test("a member's reply that ends while the computer quits, its link to the server already stopped, reaches the server at the next start with its turn's end", async (t) => {
  const { reply, turns } = await endsWhileTheLinkIsStopped(t, "chat-q", { then: "restart" });
  assert.equal(reply.status, "done");
  assert.equal(reply.content, "reply to @taylor long essay");
  assert.equal(turns[0].outcome, "done", "the turn ended there as it did here");
});

test("a member's reply that ends between two links (a new server being linked) goes with the next link, and the member ran once", async (t) => {
  const { h, reply, turns } = await endsWhileTheLinkIsStopped(t, "chat-l", { then: "same link" });
  assert.equal(reply.status, "done");
  assert.equal(reply.content, "reply to @taylor long essay");
  assert.equal(turns[0].outcome, "done");
  assert.equal(h.turns.length, 1, "the member ran once");
});

test("a member's turn stopped while the computer quits ends on the server as stopped at the next start, as it did here", async (t) => {
  const h = await setup(t);
  await save(h.chat, localChat("chat-s"));
  await h.link.start();
  await until(async () => (await h.link.status())?.ready ?? false, (ready) => ready);
  h.hold();
  await h.chat.sendMessage({ conversationId: "chat-s", content: "@taylor long essay" } as never);
  await until(async () => h.turns.length, (count) => count === 1);
  const running = await until(() => h.page("chat-s"), (page) => page.messages.some((message) => message.role === "participant" && message.status === "pending"));
  const replyId = running.messages.find((message) => message.role === "participant")!.id;
  await h.link.stop();
  h.chat.cancelRun(h.turns[0].runId);
  await h.chat.settleChatSaves();
  await h.restart();
  const settled = await until(() => h.page("chat-s"), (page) => page.messages.find((message) => message.id === replyId)?.status !== "pending" &&
    page.turns.every((turn) => turn.state === "finished"), 15_000);
  // A turn stopped before it wrote anything leaves no reply: gone here and
  // on the server alike, its turn ended there as stopped.
  const reply = settled.messages.find((message) => message.id === replyId);
  const local = (await h.storage.getConversation("chat-s"))!.messages.find((message) => message.id === replyId);
  assert.equal(local, undefined);
  assert.equal(reply, undefined, "the phone shows the reply as the computer does");
  assert.equal(settled.turns[0].outcome, "stopped");
});

test("a save that began before the link stopped still commits, and what it wrote reaches the server at the next start", async (t) => {
  const h = await setup(t);
  await save(h.chat, localChat("chat-r"));
  await h.link.start();
  await until(async () => (await h.link.status())?.ready ?? false, (ready) => ready);
  h.hold();
  // The save of the User's message waits until the link has stopped: it
  // queues what it wrote only at its end (storage.saveConversation's onlyIfSql).
  const storage = h.storage as unknown as { saveConversation: (conversation: Conversation, options?: { alsoCommit?: unknown }) => Promise<unknown> };
  const original = storage.saveConversation.bind(h.storage);
  let open!: () => void;
  let held = false;
  const gate = new Promise<void>((resolve) => { open = resolve; });
  storage.saveConversation = async (conversation, options) => {
    if (conversation.id === "chat-r" && options?.alsoCommit && !held && conversation.messages.some((message) => message.content === "hello there")) {
      held = true;
      await gate;
    }
    return original(conversation, options);
  };
  const sending = h.chat.sendMessage({ conversationId: "chat-r", content: "hello there" } as never);
  await until(async () => held, (value) => value);
  await h.link.stop();
  open();
  await sending;
  assert.ok((await h.storage.getConversation("chat-r"))?.messages.some((message) => message.content === "hello there"), "saved here");
  storage.saveConversation = original;
  await h.chat.settleChatSaves();
  await h.restart();
  await until(() => h.page("chat-r"), (page) => page.messages.some((message) => message.content === "hello there"));
  h.release();
});

test("a reply an older build left running on the server (its end saved here only) is ended there once at the next start", async (t) => {
  const h = await setup(t);
  await save(h.chat, localChat("chat-o"));
  await h.link.start();
  await until(async () => (await h.link.status())?.ready ?? false, (ready) => ready);
  h.hold();
  await h.chat.sendMessage({ conversationId: "chat-o", content: "@taylor long essay" } as never);
  await until(async () => h.turns.length, (count) => count === 1);
  const running = await until(() => h.page("chat-o"), (page) => page.messages.some((message) => message.role === "participant" && message.status === "pending"));
  const replyId = running.messages.find((message) => message.role === "participant")!.id;
  await h.link.stop();
  h.release();
  await until(async () => (await h.storage.getConversation("chat-o"))?.messages.find((message) => message.id === replyId)?.status, (status) => status === "done");
  await h.chat.settleChatSaves();
  // As a build from before 2026-11-22 left it: the end saved here, never
  // queued; the next start is the first of this build (its repair not run).
  const outbox = h.storage.hubClientOps();
  for (const row of await outbox.forConversation("chat-o")) await outbox.withdraw(row.opId);
  await h.storage.hub().setClientState(REPLIES_REPAIRED_KEY, "");
  const again = await h.restart();
  const settled = await until(() => h.page("chat-o"), (page) => page.messages.find((message) => message.id === replyId)?.status === "done", 15_000);
  assert.equal(settled.messages.find((message) => message.id === replyId)?.content, "reply to @taylor long essay");
  // Once: the next resume (a reconnect, a later start) does not look again.
  const original = outbox.repliesLeftRunning.bind(outbox);
  let looked = 0;
  outbox.repliesLeftRunning = async () => { looked += 1; return original(); };
  await again.chat.resumeServerTurns();
  outbox.repliesLeftRunning = original;
  assert.equal(looked, 0);
});

test("after a restart a message that waits for the server is started by it alone, and one the member had not been given goes again in a turn of its own", async (t) => {
  const h = await setup(t);
  const chat = localChat("chat-cut");
  chat.metadata = { ...chat.metadata, participants: [{ ...desk, kind: "codex-cli" }] } as Conversation["metadata"];
  await save(h.chat, chat);
  await h.link.start();
  await until(async () => (await h.link.status())?.ready ?? false, (ready) => ready);
  const turnOf = (page: HubChatPage, content: string) => page.turns.find((turn) => turn.messageId === page.messages.find((message) => message.content === content)?.id);
  h.hold();
  await h.chat.sendMessage({ conversationId: "chat-cut", content: "@taylor first" } as never);
  await until(async () => h.turns.length, (count) => count === 1);
  await h.chat.sendMessage({ conversationId: "chat-cut", content: "@taylor second" } as never);
  await until(() => h.page("chat-cut"), (page) => turnOf(page, "@taylor second")?.state === "claimed");
  h.front.block();
  await h.chat.sendMessage({ conversationId: "chat-cut", content: "@taylor unsent" } as never);
  await until(() => h.storage.hubClientOps().count("queued"), (count) => count > 0);
  h.chat.beginQuit();
  await h.link.stop();
  h.front.open();

  const again = await h.restart();
  await again.chat.cutMembers.appRuns();
  await until(async () => h.turns.length, (count) => count === 2);
  await until(async () => (await h.storage.getConversation("chat-cut"))?.messages.filter((message) => message.status === "pending").length, (count) => count === 1);
  assert.deepEqual((await again.chat.cutMembers.offered()).map((cut) => cut.participantId), [desk.id]);
  void again.chat.cutMembers.answer(true);
  h.release();
  const contents = async () => {
    const messages = (await h.storage.getConversation("chat-cut"))!.messages;
    return h.turns.slice(1).map((turn) => messages.find((message) => message.id === turn.triggerId)?.content);
  };
  assert.deepEqual((await until(contents, (list) => list.length >= 3)).sort(), ["@taylor first", "@taylor second", "@taylor unsent"]);
  await new Promise((resolve) => setTimeout(resolve, 500));
  assert.equal(h.turns.length, 4, "each once");
});

test("quitting ends the turns it stops on the server while the link stands, starts nothing new, and keeps a reply that ends after all", async (t) => {
  const h = await setup(t);
  await save(h.chat, localChat("chat-x"));
  await h.link.start();
  await until(async () => (await h.link.status())?.ready ?? false, (ready) => ready);
  h.hold();
  await h.chat.sendMessage({ conversationId: "chat-x", content: "@taylor long essay" } as never);
  await until(async () => h.turns.length, (count) => count === 1);
  const running = await until(() => h.page("chat-x"), (page) => page.messages.some((message) => message.role === "participant" && message.status === "pending"));
  const replyId = running.messages.find((message) => message.role === "participant")!.id;
  // main.ts, before-quit (stopMembersThenServerLink).
  h.chat.beginQuit();
  // A message from the phone meanwhile waits on the server for the next start.
  await h.phoneWrite({ opId: "op-phone-quit", kind: "message.create", conversationId: "chat-x",
    message: { id: "phone-quit", role: "user", content: "@taylor one more", createdAt: new Date().toISOString(), metadata: { deliveryTargets: [desk.id] } } as ChatMessage });
  await until(async () => (await h.storage.getConversation("chat-x"))?.messages.some((message) => message.id === "phone-quit") ?? false, (seen) => seen);
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.equal(h.turns.length, 1, "nothing the server asks starts while the app quits");
  assert.equal(await h.chat.waitForRunsToEnd(200), false, "the member's turn has not ended by itself");
  assert.equal(await h.chat.endTurnsForQuit(), 1);
  assert.equal(await h.link.waitUntilSent(1_500), 0, "sent within the quit's wait");
  await h.link.stop();
  const ended = await h.page("chat-x");
  const reply = ended.messages.find((message) => message.id === replyId)!;
  assert.equal(reply.status, "error");
  assert.equal(reply.content, "Interrupted before completion.");
  assert.equal(reply.metadata?.terminalReason, "user-stopped", "stopped by the quit on the server too, not an error");
  const turn = ended.turns.find((item) => item.messageId !== "phone-quit")!;
  assert.equal(turn.state, "finished");
  assert.equal(turn.outcome, "interrupted");
  assert.equal(ended.turns.find((item) => item.runId === hubTurnRunId("phone-quit", desk.id))?.state, "requested");
  // The member's own reply does come before the app is gone: it replaces the
  // interrupted bubble here, and the server has it at the next start.
  h.release();
  assert.equal(await h.chat.waitForRunsToEnd(10_000), true);
  assert.equal((await h.storage.getConversation("chat-x"))?.messages.find((message) => message.id === replyId)?.status, "done");
  await h.restart();
  await until(() => h.page("chat-x"), (page) => page.messages.find((message) => message.id === replyId)?.status === "done", 15_000);
});

test("quitting the computer leaves a member on a machine running there", async (t) => {
  const h = await setup(t);
  const onMachine: ChatParticipant = { ...desk, id: "22222222-2222-4222-8222-222222222222", handle: "cloudy", homeMachineId: "machine-1" } as ChatParticipant;
  const at = new Date().toISOString();
  const chat = localChat("chat-m", [{ id: "m-reply", role: "participant", participantId: onMachine.id, participantLabel: "@cloudy", content: "", createdAt: at, status: "pending",
    metadata: { runId: "run-on-machine" } } as ChatMessage]);
  chat.metadata = { ...chat.metadata, participants: [desk, onMachine] } as Conversation["metadata"];
  await save(h.chat, chat);
  // The computer follows that member's turn as a run of its own.
  (chatParts(h.chat).activeRuns as unknown as { chatRunMeta: Map<string, unknown> }).chatRunMeta.set("run-on-machine", { conversationId: "chat-m", participantId: onMachine.id, participantHandle: "cloudy" });
  h.chat.beginQuit();
  assert.equal(await h.chat.endTurnsForQuit(), 0);
  assert.equal((await h.storage.getConversation("chat-m"))?.messages.find((message) => message.id === "m-reply")?.status, "pending");
});

test("quitting ends the requests whose tasks it ended, as the next start would", async (t) => {
  const h = await setup(t);
  const at = new Date().toISOString();
  const main: ChatParticipant = { ...desk, id: "33333333-3333-4333-8333-333333333333", handle: "main" } as ChatParticipant;
  const request: ChatMessage = { id: "task-1", role: "participant", participantId: main.id, participantLabel: "@main", content: "", createdAt: at, status: "done",
    metadata: { participantRequest: { id: "batch-1", requesterParticipantId: main.id, requesterHandle: "main", source: "explicit", resumeRequester: true, status: "running",
      depth: 1, createdAt: at, updatedAt: at, delegation: { start: "clean" },
      items: [{ targetParticipantId: desk.id, targetHandle: "taylor", prompt: "Write it", title: "Essay", status: "running", replyMessageId: "task-reply", createdAt: at, updatedAt: at }] } } } as unknown as ChatMessage;
  const reply: ChatMessage = { id: "task-reply", role: "participant", participantId: desk.id, participantLabel: "@taylor", content: "", createdAt: at, status: "pending",
    metadata: { runId: "run-task", sourceMessageId: "task-1" } } as ChatMessage;
  const chat = localChat("chat-t", [request, reply]);
  chat.metadata = { ...chat.metadata, participants: [main, desk] } as Conversation["metadata"];
  await save(h.chat, chat);
  (chatParts(h.chat).activeRuns as unknown as { chatRunMeta: Map<string, unknown> }).chatRunMeta.set("run-task", { conversationId: "chat-t", participantId: desk.id, participantHandle: "taylor" });
  h.chat.beginQuit();
  assert.equal(await h.chat.endTurnsForQuit(), 1);
  const stored = (await h.storage.getConversation("chat-t"))!;
  assert.equal(stored.messages.find((message) => message.id === "task-reply")?.status, "error");
  const batch = stored.messages.find((message) => message.id === "task-1")?.metadata?.participantRequest;
  assert.equal(batch?.items[0].status, "interrupted", "no phone shows it waiting on that task");
});

test("quitting closes the cards of the turns it ends, so no phone keeps them open", async (t) => {
  const h = await setup(t);
  const at = new Date().toISOString();
  const chat = localChat("chat-cards", [{ id: "card-reply", role: "participant", participantId: desk.id, participantLabel: "@taylor", content: "", createdAt: at,
    status: "pending", metadata: { runId: "run-card" } } as ChatMessage]);
  chat.metadata = { ...chat.metadata, pendingAppToolApprovals: [{ id: "approval-1", conversationId: "chat-cards", requesterParticipantId: desk.id, requesterHandle: "taylor",
    requesterRoleConfigId: "software-engineer", toolName: "codex_auto_review_approval", capability: "permissions.request", status: "pending",
    request: { kind: "codexApproval", method: "item/commandExecution/requestApproval", requestId: 9, threadId: "thread-1", turnId: "turn-1", itemId: "item-1",
      action: "command", command: "git push origin main", options: [{ id: "accept", label: "Allow once", outcome: "approve" }, { id: "decline", label: "Deny", outcome: "deny" }] },
    summary: "Run git push", createdAt: at, updatedAt: at, resumeContext: { runId: "run-card", triggerMessageId: "chat-cards-start" } }] } as unknown as Conversation["metadata"];
  await save(h.chat, chat);
  (chatParts(h.chat).activeRuns as unknown as { chatRunMeta: Map<string, unknown> }).chatRunMeta.set("run-card", { conversationId: "chat-cards", participantId: desk.id, participantHandle: "taylor" });
  h.chat.beginQuit();
  assert.equal(await h.chat.endTurnsForQuit(), 1);
  const approval = ((await h.storage.getConversation("chat-cards"))!.metadata.pendingAppToolApprovals as Array<{ id: string; status: string }>).find((item) => item.id === "approval-1");
  assert.notEqual(approval?.status, "pending");
});

test("a quit that did not happen lets the server's asks start the member again", async (t) => {
  const h = await setup(t);
  await save(h.chat, localChat("chat-back"));
  await h.link.start();
  await until(async () => (await h.link.status())?.ready ?? false, (ready) => ready);
  h.chat.beginQuit();
  h.chat.endQuit();
  await h.phoneWrite({ opId: "op-phone-back", kind: "message.create", conversationId: "chat-back",
    message: { id: "phone-back", role: "user", content: "@taylor still there?", createdAt: new Date().toISOString(), metadata: { deliveryTargets: [desk.id] } } as ChatMessage });
  await until(() => h.page("chat-back"), (page) => page.messages.some((message) => message.role === "participant" && message.status === "done"));
  assert.equal(h.turns.length, 1);
});

test("a chat imported from a CLI thread reaches the server whole, as chat.import writes, in order, and asks no turn", async (t) => {
  const h = await setup(t);
  await h.link.start();
  const folder = await mkdtemp(path.join(tmpdir(), "accord-import-folder-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const created = await h.chat.importCliThread({
    kind: "claude-code", sessionId: "cli-thread", folder, title: "Imported thread",
    entries: [
      { role: "user", text: "First question", at: "2026-11-20T10:00:00.000Z" },
      { role: "assistant", text: "First answer", at: "2026-11-20T10:01:00.000Z", cut: "uuid-1" },
      { role: "user", text: "Second question", at: "2026-11-20T10:02:00.000Z" },
      { role: "assistant", text: "Second answer", at: "2026-11-20T10:03:00.000Z", cut: "uuid-2" }
    ]
  });
  const queued = await h.storage.hubClientOps().forConversation(created.id);
  assert.deepEqual([...new Set(queued.map((row) => row.kind))], ["chat.import"], "one write for the whole chat, not one per message (each would ring the phone)");
  const onServer = await until(() => h.page(created.id), (page) => (page as { messages?: unknown[] }).messages?.length === 6);
  assert.equal(onServer.conversation.title, "Imported thread");
  assert.deepEqual(onServer.messages.filter((message) => message.role !== "system").map((message) => message.content),
    ["First question", "First answer", "Second question", "Second answer"]);
  assert.equal(onServer.turns.length, 0, "a historical message asks no turn of anyone");
  // A new message goes after the history here too: this computer took the
  // server's order of the imported messages once the last page was in.
  const mainId = String(created.metadata.mainSessionParticipantId);
  await until(() => h.storage.getConversation(created.id), (chat) => Boolean(chat?.messages.every((message) => typeof message.metadata?.serverSeq === "number")));
  await h.chat.sendMessage({ conversationId: created.id, content: "Third question", targetParticipantIds: [mainId] } as never);
  await until(() => h.page(created.id), (page) => page.messages.some((message) => message.content === "Third question"));
  const local = await until(() => h.storage.getConversation(created.id), (chat) => Boolean(chat?.messages.some((message) => message.content === "Third question" && typeof message.metadata?.serverSeq === "number")));
  assert.deepEqual(local!.messages.filter((message) => message.role === "user").map((message) => message.content),
    ["First question", "Second question", "Third question"], "her new message after the imported history");
  // The turn it asked ends, and its reply is back here, before the test does:
  // nothing of it writes to the database after its folder is gone.
  await until(() => h.page(created.id), (page) => page.turns.some((turn) => turn.state === "finished"));
  await until(() => h.storage.getConversation(created.id), (chat) => Boolean(chat?.messages.some((message) =>
    message.content === "reply to Third question" && message.status === "done" && typeof message.metadata?.serverSeq === "number")));
});
