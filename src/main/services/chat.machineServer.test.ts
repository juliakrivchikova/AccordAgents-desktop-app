import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { hubTurnRunId, type HubChatPage, type HubMachineSettings } from "../../shared/hubOps";
import { deriveMachineChannelKey } from "../../shared/machineChannelKey";
import { isMachineSettingsDocument, type MachineSettingsDocument, type MachineSettingsSnapshot } from "../../shared/machineLink";
import { defaultChatAgentPermissions, normalizeChatAgentPermissions } from "../../shared/agentPermissions";
import type { ChatImageAttachment, ChatMessage, ChatParticipant, Conversation } from "../../shared/types";
import { isDeviceEventBlobReference } from "../../shared/deviceEventBlobs";
import { TURN_FINISHED_NOTE_SOURCE } from "../../shared/turnFinishedNoteSource";
import { participantRequestVisibleRootId } from "../../shared/chatParticipantRequestThreads";
import { ACCORD_CLOSED_SOURCE, accordClosedLaunchId, accordRefusedLines } from "../../shared/accordProgress";
import { HubOps } from "../../hub/hubOps";
import { HubServer } from "../../hub/hubServer";
import { ChatService } from "./chat";
import { chatParts } from "./chat/test/chatParts";
import { buildChatParticipantStatusMap } from "../../shared/chatRosterStatus";
import { DeviceIdentityService } from "./deviceIdentity";
import { ChatSearchService } from "./chatSearch";
import { HubClient, HubHttpError } from "./hubClient";
import { signHubRequest, type HubSigningIdentity } from "./hubAuth";
import { openChannelPayload } from "./machineChannelSealing";
import { MachineLinkService } from "./machineLink";
import { MachineServerSettings } from "./machineServerSettings";
import { ServerChatLink } from "./serverChatLink";
import { StorageService } from "./storage";

/**
 * A cloud machine as a plain client of the User's server: a real server, the
 * computer's ChatService and the machine's ChatService, each with its own
 * storage and its own link to the server, and no other way between them.
 * Members' CLIs are played by the test.
 */

const desk: ChatParticipant = {
  id: "11111111-1111-4111-8111-111111111111", handle: "taylor", roleConfigId: "software-engineer", kind: "claude-code",
  permissions: normalizeChatAgentPermissions(defaultChatAgentPermissions())
};
const remote: ChatParticipant = {
  id: "22222222-2222-4222-8222-222222222222", handle: "drew", roleConfigId: "software-engineer", kind: "codex-cli", homeMachineId: "box",
  permissions: normalizeChatAgentPermissions({ ...defaultChatAgentPermissions(), requestParticipants: "allow" })
};

/** ACCORD_TEST_TRACE=1 prints what the links do, with times. */
const started = Date.now();
function trace(device: string, event: string, payload: Record<string, unknown>): void {
  if (process.env.ACCORD_TEST_TRACE) process.stderr.write(`${Date.now() - started}ms ${device} ${event} ${JSON.stringify(payload).slice(0, 300)}\n`);
}

interface Turn { device: "desktop" | "machine"; participantId: string; triggerId: string; runId: string; signal?: AbortSignal; settingsAtStart?: number }

function chatService(storage: StorageService, turns: Turn[], device: Turn["device"], control: { hold: boolean; releases: Array<() => void>; settingsApplied?: () => number; closed?: string[];
  reply?: (pending: ChatMessage) => void }): ChatService {
  const settings = {
    async getPublicSettings() {
      return { chatRoleConfigs: [], chatParticipantConfigs: [], providers: [{ kind: "claude-code", enabled: true }, { kind: "codex-cli", enabled: true }] };
    }
  };
  const cliRunner = { async detectAgents() { return []; }, async contextUsageForSession() { return undefined; },
    async closeConversationSessions(conversationId: string) { control.closed?.push(conversationId); } };
  const chat = new ChatService(storage as never, settings as never, cliRunner as never, { async write(event: string, payload: Record<string, unknown>) { trace(device, event, payload); } } as never);
  (chatParts(chat).chatHistory as unknown as { ensureHistoryFiles: () => Promise<string> }).ensureHistoryFiles = async () => tmpdir();
  (chatParts(chat).participantTurn as unknown as { runParticipantTurn: (...args: unknown[]) => Promise<ChatMessage[]> }).runParticipantTurn = async (_conversation, participant, trigger, runId, signal, _progress, options) => {
    const turn: Turn = { device, participantId: (participant as ChatParticipant).id, triggerId: (trigger as ChatMessage).id, runId: runId as string,
      signal: signal as AbortSignal, settingsAtStart: control.settingsApplied?.() };
    turns.push(turn);
    if (control.hold) {
      await new Promise<void>((resolve) => {
        control.releases.push(resolve);
        (signal as AbortSignal | undefined)?.addEventListener("abort", () => resolve(), { once: true });
      });
    }
    if ((signal as AbortSignal | undefined)?.aborted) throw new Error("Chat run cancelled.");
    const pending = (options as { existingPendingMessage?: ChatMessage }).existingPendingMessage as ChatMessage;
    pending.content = `${device} reply to ${(trigger as ChatMessage).content}`;
    pending.status = "done";
    control.reply?.(pending);
    return [pending];
  };
  return chat;
}

async function setup(t: test.TestContext) {
  const dir = await mkdtemp(path.join(tmpdir(), "accord-machine-server-"));
  // The computer: its identity owns the server.
  const desktopStorage = new StorageService({ dbPath: path.join(dir, "desktop.sqlite3") });
  const desktopEvents = new DeviceIdentityService(desktopStorage);
  const desktopIdentity = await desktopEvents.getOrCreateDeviceIdentity();
  // The machine: its own storage and identity.
  const machineStorage = new StorageService({ dbPath: path.join(dir, "machine.sqlite3") });
  const machineEvents = new DeviceIdentityService(machineStorage);
  const machineIdentity = await machineEvents.getOrCreateDeviceIdentity();
  // The server, with the machine on its roster as the desktop's machine "box".
  const hubStorage = new StorageService({ dbPath: path.join(dir, "hub.sqlite3") });
  await hubStorage.init();
  await hubStorage.hub().setOwner({ deviceId: desktopIdentity.originId, publicKeyDerBase64: desktopIdentity.publicKeyDerBase64, name: "Desktop", addedAt: new Date().toISOString() });
  await hubStorage.hub().replaceRoster([{ deviceId: machineIdentity.originId, publicKeyDerBase64: machineIdentity.publicKeyDerBase64, role: "machine", name: "Box",
    machineId: "box", addedAt: "" }], new Date().toISOString());
  const ops = new HubOps(hubStorage, (event, payload) => trace("hub", event, payload));
  const hubServer = new HubServer({ hubId: "hub-test", version: "test", storage: hubStorage, search: new ChatSearchService(hubStorage), vapidPublicKey: "BPUB", ops });
  const http = await hubServer.listenHttp(0, "127.0.0.1");
  const hubUrl = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;

  const turns: Turn[] = [];
  const desktopControl = { hold: false, releases: [] as Array<() => void> };
  const applied: MachineSettingsDocument[] = [];
  const machineControl = { hold: false, releases: [] as Array<() => void>, settingsApplied: () => applied.length, takes: true, closed: [] as string[],
    reply: undefined as ((pending: ChatMessage) => void) | undefined, prepareDelayMs: 0 };
  const desktopChat = chatService(desktopStorage, turns, "desktop", desktopControl);
  const machineChat = chatService(machineStorage, turns, "machine", machineControl);

  const desktopLink = new ServerChatLink({
    storage: desktopStorage, chat: desktopChat,
    identity: () => desktopEvents.getOrCreateDeviceIdentity(),
    hubConfig: async () => ({ url: hubUrl }),
    machineNames: async () => [{ id: "box", name: "Box" }],
    movesChats: true,
    log: (event, payload) => trace("desktop", event, payload)
  });
  const machineHub = new HubClient({ url: hubUrl, identity: () => machineEvents.getOrCreateDeviceIdentity() });
  const desktopHub = new HubClient({ url: hubUrl, identity: () => desktopEvents.getOrCreateDeviceIdentity() });
  const machineLink = new ServerChatLink({
    storage: machineStorage, chat: machineChat,
    identity: () => machineEvents.getOrCreateDeviceIdentity(),
    hubConfig: async () => ({ url: hubUrl }),
    machineNames: async () => [],
    movesChats: false,
    log: (event, payload) => trace("machine", event, payload)
  });

  // The computer publishes the machine's settings on the server, sealed for
  // it alone, as MachineLinkService does after every settings save.
  const pairing = {
    version: 1, purpose: "machine-host", rendezvousId: "room-1", stableRoutingId: "room-1", relaySealKeyBase64: "unused", hubUrl,
    issuer: { originId: desktopIdentity.originId, publicKeyDerBase64: desktopIdentity.publicKeyDerBase64 }, capabilities: [], fingerprint: "f",
    createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 3_600_000).toISOString()
  };
  let snapshot: MachineSettingsSnapshot = { version: 1, exportedAt: new Date().toISOString(), settingsJson: JSON.stringify({ marker: "first" }), agentEnvironment: [{ key: "TOKEN", value: "one" }] };
  const machineRecord = { id: "box", name: "Box", deviceId: machineIdentity.originId, devicePublicKeyDerBase64: machineIdentity.publicKeyDerBase64, pairingKey: "room-1", createdAt: new Date().toISOString() };
  const settingsLink = new MachineLinkService({
    async listMachines() { return [machineRecord]; },
    async saveMachine() { return undefined; },
    async removeMachine() { return undefined; },
    async getMachinePairing() { return pairing as never; },
    async exportMachineSettingsSnapshot() { return snapshot; }
  } as never, { async write() { return undefined; } }, {
    appVersion: "test", desktopDeviceId: desktopIdentity.originId, deviceIdentity: desktopEvents,
    publishSettings: async (machineId, sealed) => { await desktopHub.putMachineSettings({ machineId, sealed }); },
    machineProjects: async () => ({ "/Users/me/project": "/home/box/project" })
  });
  const machineSettings = new MachineServerSettings({
    read: (since) => machineHub.machineSettings(since),
    open: async (sealed) => {
      const document = await openChannelPayload<unknown>(sealed, deriveMachineChannelKey(await machineEvents.getOrCreateDeviceIdentity(), desktopIdentity.publicKeyDerBase64, "room-1"));
      if (!isMachineSettingsDocument(document)) throw new Error("unreadable");
      return document;
    },
    apply: async (document) => {
      applied.push(document);
      machineChat.setMachineProjects(document.projects);
    },
    log: () => undefined
  });
  // As the machine runtime does: nothing new while it stops (`takes` false
  // plays a held or idle-fenced runtime), then its settings and project folder.
  machineChat.setServerTurnPreparation(async (turn) => {
    if (!machineControl.takes) return false;
    // A real machine reaches the server over the internet and syncs the
    // project here: that takes it a second or more, not a few milliseconds.
    if (machineControl.prepareDelayMs > 0) await new Promise((resolve) => setTimeout(resolve, machineControl.prepareDelayMs));
    await machineSettings.refresh("turn");
    await machineChat.refreshMachineRepository(turn.conversationId);
    return true;
  });
  // The computer asks a machine member's turn once its settings are there.
  desktopChat.setRemoteTurnPreparation({ beforeRemoteTurn: () => settingsLink.syncSettings() });

  t.after(async () => {
    settingsLink.close();
    await machineLink.stop();
    await desktopLink.stop();
    await hubServer.close();
    // Saves already queued finish before the folders go.
    await Promise.all([desktopChat.settleChatSaves(), machineChat.settleChatSaves()]);
    await new Promise((resolve) => setTimeout(resolve, 200));
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  const call = async <T>(who: HubSigningIdentity, method: string, pathWithQuery: string): Promise<T> => {
    const response = await fetch(`${hubUrl}${pathWithQuery}`, { method, headers: { authorization: signHubRequest(who, { method, pathWithQuery, body: "" }) } });
    return await response.json() as T;
  };
  const page = (conversationId: string) => call<HubChatPage>(desktopIdentity, "GET", `/v3/chat?conversationId=${conversationId}`);

  /** The machine as its runtime starts: which machine it is (the server's
   *  roster), its settings, then its chats and turns. */
  const startMachine = async () => {
    const me = await machineHub.me();
    assert.equal(me.role, "machine");
    machineChat.setHostMachineId(me.machineId);
    await machineSettings.refresh("start");
    await machineLink.start();
  };

  return {
    hubStorage, hubServer, desktopStorage, machineStorage, desktopChat, machineChat, desktopLink, machineLink, desktopIdentity, machineIdentity,
    turns, desktopControl, machineControl, applied, settingsLink, machineSettings, machineHub, desktopHub, page, startMachine,
    setSnapshot: (next: MachineSettingsSnapshot) => { snapshot = next; }
  };
}

async function until<T>(read: () => Promise<T>, done: (value: T) => boolean, ms = 15_000): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await read();
    if (done(value)) return value;
    if (Date.now() > deadline) {
      const pending = (value as { messages?: ChatMessage[] } | undefined)?.messages?.filter((message) => message.status === "pending");
      throw new Error(`Timed out; last: ${JSON.stringify(pending?.length ? { pending } : value).slice(0, 4_000)}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

function localChat(id: string, extra: Partial<Conversation> = {}): Conversation {
  const at = "2026-10-28T08:00:00.000Z";
  return {
    id, title: "Plans", kind: "chat", createdAt: at, updatedAt: at, findings: [],
    messages: [{ id: `${id}-start`, role: "system", content: "Chat started.", createdAt: at, status: "done" }],
    metadata: { participants: [desk, remote], participantSessions: [], running: false, warnings: [] },
    ...extra
  } as Conversation;
}

const save = (chat: ChatService, conversation: Conversation) => (chatParts(chat).store as unknown as { saveConversation(c: Conversation): Promise<void> }).saveConversation(conversation);

async function linked(t: test.TestContext, conversation: Conversation) {
  const h = await setup(t);
  await save(h.desktopChat, conversation);
  await h.desktopLink.start();
  await until(() => h.page(conversation.id), (page) => Boolean((page as { messages?: unknown[] }).messages?.length));
  await h.settingsLink.syncSettings();
  await h.startMachine();
  // The machine reads the chat from the server.
  await until(() => h.machineStorage.getConversation(conversation.id), (chat) => Boolean(chat));
  return h;
}

test("a message on the computer to a machine member is taken and answered by the machine; the computer shows its reply and drops its placeholder", async (t) => {
  const h = await linked(t, localChat("chat-a"));
  await h.desktopChat.sendMessage({ conversationId: "chat-a", content: "@drew hello" } as never);
  const done = await until(() => h.page("chat-a"), (page) => page.messages.some((message) => message.role === "participant" && message.status === "done"));
  const user = done.messages.find((message) => message.role === "user")!;
  const reply = done.messages.find((message) => message.role === "participant")!;
  assert.equal(reply.content, "machine reply to @drew hello");
  assert.equal(reply.metadata?.serverWriter, h.machineIdentity.originId, "the machine writes its member's reply");
  assert.deepEqual(h.turns.map((turn) => [turn.device, turn.runId]), [["machine", hubTurnRunId(user.id, remote.id)]], "run once, on the machine");
  const finished = await until(() => h.page("chat-a"), (page) => page.turns.some((turn) => turn.state === "finished"));
  assert.equal(finished.turns[0].executorDeviceId, h.machineIdentity.originId, "taken by the machine (the second mark)");
  assert.equal(finished.turns[0].outcome, "done");
  // The computer shows the machine's bubble, and its own placeholder is gone.
  const shown = await until(() => h.desktopStorage.getConversation("chat-a"), (chat) =>
    Boolean(chat?.messages.some((message) => message.id === reply.id && message.status === "done")) &&
    !chat!.messages.some((message) => message.metadata?.serverPlaceholder));
  assert.equal(shown!.messages.filter((message) => message.role === "participant").length, 1, "one bubble for the member");
  await until(async () => h.desktopChat.liveRunIds().length, (count) => count === 0);
});

test("a message on the computer to a machine member that watches the chat runs it once: its watch does not wake it again for the same message", async (t) => {
  // The machine reads the User's message from the server before it takes the
  // member's turn (it makes its settings and project current first); its
  // watch must not answer that message a second time meanwhile.
  const watcher: ChatParticipant = { ...remote, autoWatch: true };
  const h = await linked(t, localChat("chat-watch", { metadata: { participants: [desk, watcher], participantSessions: [], running: false, warnings: [] } as never }));
  // The User's machine took 1-2 s to start the turn (her logs, 2026-11-18).
  h.machineControl.prepareDelayMs = 1_000;
  await h.desktopChat.sendMessage({ conversationId: "chat-watch", content: "@drew hello" } as never);
  const done = await until(() => h.page("chat-watch"), (page) => page.turns.some((turn) => turn.state === "finished"));
  const user = done.messages.find((message) => message.role === "user")!;
  // Long enough for a second wake to start, as it did 1 s after the message on
  // the User's machine.
  await new Promise((resolve) => setTimeout(resolve, 1_500));
  await until(async () => h.desktopChat.liveRunIds().length + h.machineChat.liveRunIds().length, (count) => count === 0);
  assert.deepEqual(h.turns.map((turn) => [turn.device, turn.runId]), [["machine", hubTurnRunId(user.id, remote.id)]], "run once, on the machine");
  const machine = await h.machineStorage.getConversation("chat-watch");
  assert.equal(machine!.messages.some((message) => message.metadata?.autoWatchTrigger), false, "no watch wake for a message asked of the member");
  const page = await h.page("chat-watch");
  assert.equal(page.messages.filter((message) => message.role === "participant").length, 1, "one reply on the server");
});

test("Stop on the computer stops the machine's turn, shown as waiting until the machine confirms", async (t) => {
  const h = await linked(t, localChat("chat-b"));
  h.machineControl.hold = true;
  await h.desktopChat.sendMessage({ conversationId: "chat-b", content: "@drew long job" } as never);
  const started = await until(async () => h.turns, (turns) => turns.length === 1);
  assert.equal(started[0].device, "machine");
  const runId = started[0].runId;
  assert.equal(h.desktopChat.cancelRun(runId), true, "the computer's own run of the member stops");
  await until(async () => h.turns[0].signal?.aborted ?? false, (aborted) => aborted, 15_000);
  const stopped = await until(() => h.page("chat-b"), (page) => page.turns.some((turn) => turn.runId === runId && turn.state === "finished"));
  assert.equal(stopped.turns.find((turn) => turn.runId === runId)?.outcome, "stopped");
  assert.equal(stopped.turns.find((turn) => turn.runId === runId)?.executorDeviceId, h.machineIdentity.originId);
  await until(async () => h.desktopChat.liveRunIds().length + h.machineChat.liveRunIds().length, (count) => count === 0);
  const desktop = await h.desktopStorage.getConversation("chat-b");
  assert.equal(desktop!.messages.some((message) => message.metadata?.stopPending), false, "no Stop left waiting once the machine confirmed");
  assert.equal(desktop!.messages.some((message) => message.status === "pending"), false);
});

test("a machine member's request to a computer member runs on the computer, and its answer reaches the machine", async (t) => {
  const conversation = localChat("chat-c");
  conversation.messages.push({ id: "user-message", role: "user", content: "@drew ask taylor", createdAt: "2026-10-28T08:01:00.000Z", status: "done" } as ChatMessage);
  const h = await linked(t, conversation);
  await until(() => h.machineStorage.getConversation("chat-c"), (chat) => Boolean(chat?.messages.some((message) => message.id === "user-message")));
  const result = await h.machineChat.requestParticipantsFromTool({
    conversationId: "chat-c", participantId: remote.id, roleConfigId: remote.roleConfigId, roleConfigVersion: 1,
    capabilities: ["participants.request"], triggerMessageId: "user-message", triggerThreadId: "user-message",
    snapshotMaxSequence: 0, continuation: false, participantRequestDepth: 0
  } as never, { requests: [{ target: desk.handle, prompt: "Please review." }], timeoutMs: 20_000, resumeRequester: false });
  assert.equal(result.ok, true, JSON.stringify(result));
  const items = (result as { batch: { items: Array<{ status: string; reply?: string }> } }).batch.items;
  assert.equal(items[0].status, "answered", JSON.stringify(items));
  assert.match(items[0].reply ?? "", /^desktop reply to /, "the computer's member answered");
  assert.deepEqual(h.turns.map((turn) => [turn.device, turn.participantId]), [["desktop", desk.id]], "run once, where the member lives");
  const page = await h.page("chat-c");
  const answer = page.messages.find((message) => message.role === "participant" && message.participantId === desk.id)!;
  assert.equal(answer.metadata?.serverWriter, h.desktopIdentity.originId, "written by the computer");
  const asked = page.turns.find((turn) => turn.participantId === desk.id)!;
  assert.equal(asked.requestedBy, h.machineIdentity.originId, "asked by the machine");
  assert.equal(asked.executorDeviceId, h.desktopIdentity.originId, "taken by the computer");
  await until(async () => h.desktopChat.liveRunIds().length + h.machineChat.liveRunIds().length, (count) => count === 0);
});

test("a computer member's request to a machine member is answered in the request's thread, as a computer member answers one, so the requester reads the reply", async (t) => {
  const asker: ChatParticipant = { ...desk, permissions: normalizeChatAgentPermissions({ ...defaultChatAgentPermissions(), requestParticipants: "allow" }) };
  const conversation = localChat("chat-d", { metadata: { participants: [asker, remote], participantSessions: [], running: false, warnings: [] } as never });
  conversation.messages.push({ id: "user-message", role: "user", content: "@taylor ask drew", createdAt: "2026-10-28T08:01:00.000Z", status: "done" } as ChatMessage);
  const h = await linked(t, conversation);
  const result = await h.desktopChat.requestParticipantsFromTool({
    conversationId: "chat-d", participantId: asker.id, roleConfigId: asker.roleConfigId, roleConfigVersion: 1,
    capabilities: ["participants.request"], triggerMessageId: "user-message", triggerThreadId: "user-message",
    snapshotMaxSequence: 1, continuation: false, participantRequestDepth: 0
  } as never, { requests: [{ target: remote.handle, prompt: "Please check." }], timeoutMs: 20_000, resumeRequester: false });
  assert.equal(result.ok, true, JSON.stringify(result));
  const items = (result as { batch: { items: Array<{ status: string; reply?: string }> } }).batch.items;
  assert.equal(items[0].status, "answered", JSON.stringify(items));
  assert.match(items[0].reply ?? "", /^machine reply to /, "the machine's member answered");
  await until(async () => h.desktopChat.liveRunIds().length + h.machineChat.liveRunIds().length, (count) => count === 0);
  const desktop = (await h.desktopStorage.getConversation("chat-d"))!;
  const request = desktop.messages.find((message) => message.metadata?.participantRequest)!;
  const answer = desktop.messages.find((message) => message.role === "participant" && message.participantId === remote.id && message.status === "done")!;
  assert.equal(answer.metadata?.serverWriter, h.machineIdentity.originId, "written by the machine");
  const root = participantRequestVisibleRootId(desktop.messages, request);
  assert.ok(root);
  assert.equal(answer.metadata?.chatThreadRootId, root, "in the request's thread, where its requester's resume reads it");
});

test("the machine applies the settings the computer published before it runs a member's turn, including where the chat's project is", async (t) => {
  const h = await linked(t, localChat("chat-d", { repoPath: "/Users/me/project" }));
  assert.equal(h.applied.length, 1, "read at start");
  assert.equal(JSON.parse(h.applied[0].settings.settingsJson).marker, "first");
  // The server never holds them in the clear.
  const stored = await (h.machineHub.machineSettings() as Promise<HubMachineSettings>);
  assert.ok(stored.sealed && !stored.sealed.includes("first") && !stored.sealed.includes("TOKEN"), "sealed for the machine");
  // A setting saved on the computer: told to the machine live, and in any
  // case read before its member's next turn.
  const frames: string[] = [];
  const stopLive = h.machineHub.live(undefined, (frame) => frames.push(frame.type));
  t.after(() => stopLive());
  await new Promise((resolve) => setTimeout(resolve, 300));
  h.setSnapshot({ version: 1, exportedAt: new Date().toISOString(), settingsJson: JSON.stringify({ marker: "second" }), agentEnvironment: [{ key: "TOKEN", value: "two" }] });
  await h.settingsLink.syncSettings();
  await until(async () => frames, (seen) => seen.includes("settings"), 5_000);
  await h.desktopChat.sendMessage({ conversationId: "chat-d", content: "@drew go" } as never);
  await until(() => h.page("chat-d"), (page) => page.messages.some((message) => message.role === "participant" && message.status === "done"));
  const turn = h.turns.find((item) => item.device === "machine")!;
  assert.ok((turn.settingsAtStart ?? 0) >= 2, "the newer settings were applied before the member started");
  assert.equal(JSON.parse(h.applied.at(-1)!.settings.settingsJson).marker, "second");
  assert.equal(h.applied.at(-1)!.settings.agentEnvironment[0].value, "two");
  const machineCopy = await h.machineStorage.getConversation("chat-d");
  assert.equal(machineCopy!.repoPath, "/home/box/project", "the member works in the machine's copy of the project");
  const desktopCopy = await h.desktopStorage.getConversation("chat-d");
  assert.equal(desktopCopy!.repoPath, "/Users/me/project", "the computer's chat keeps its own path");
  const serverCopy = await h.page("chat-d");
  assert.equal(serverCopy.conversation.repoPath, "/Users/me/project", "the machine's folder never reaches the server's copy");
  await until(async () => h.desktopChat.liveRunIds().length + h.machineChat.liveRunIds().length, (count) => count === 0);
});

test("a machine the server's roster does not name is told so, and a removed machine reads nothing more", async (t) => {
  const h = await linked(t, localChat("chat-e"));
  const stranger = new DeviceIdentityService(new StorageService({ dbPath: path.join(tmpdir(), `stranger-${process.pid}-${Date.now()}.sqlite3`) }));
  const strangerHub = new HubClient({ url: (h.machineHub as unknown as { base: string }).base, identity: () => stranger.getOrCreateDeviceIdentity() });
  await assert.rejects(strangerHub.me(), /not on the hub's roster/);
  await assert.rejects(strangerHub.machineSettings(), /not on the hub's roster/);
  // The computer cannot read a machine's settings, and a machine cannot put any.
  await assert.rejects(h.desktopHub.machineSettings(), /Only a machine reads its settings/);
  await assert.rejects(h.machineHub.putMachineSettings({ machineId: "box", sealed: "x" }), /Only the desktop that set up this hub/);
  // The computer takes the machine off the server's roster (it was removed).
  await h.hubStorage.hub().replaceRoster([], new Date().toISOString());
  h.hubServer.invalidateRoster();
  await assert.rejects(h.machineHub.me(), /not on the hub's roster/, "it is no machine of the User's any more");
  await assert.rejects(h.machineHub.machineSettings(), /not on the hub's roster/, "and reads none of its settings");
  await assert.rejects(h.machineHub.feed(0, 0), /not on the hub's roster/, "nor any chat");
});

test("a turn the machine has not taken is stopped on the server and never starts there; a waiting turn is taken once when the machine takes work again", async (t) => {
  const h = await linked(t, localChat("chat-f"));
  // The machine takes nothing new (its runtime is being replaced, or it stops
  // after being idle): the turn waits on the server.
  h.machineControl.takes = false;
  await h.desktopChat.sendMessage({ conversationId: "chat-f", content: "@drew first" } as never);
  const waiting = await until(() => h.page("chat-f"), (page) => page.turns.length === 1 && page.turns[0].state === "requested");
  const first = waiting.turns[0].runId;
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal(h.turns.length, 0, "the machine did not take it");
  assert.equal(h.desktopChat.cancelRun(first), true);
  const stopped = await until(() => h.page("chat-f"), (page) => page.turns.find((turn) => turn.runId === first)?.state === "stopped");
  assert.equal(stopped.turns.find((turn) => turn.runId === first)?.executorDeviceId, undefined, "nobody took it");
  await h.desktopChat.sendMessage({ conversationId: "chat-f", content: "@drew second" } as never);
  const both = await until(() => h.page("chat-f"), (page) => page.turns.length === 2);
  const second = both.turns.find((turn) => turn.runId !== first)!.runId;
  // The machine takes work again: the feed and a resume reach the same turn
  // together, as when its idle fence lifts while the feed reads.
  h.machineControl.takes = true;
  await Promise.all([h.machineChat.resumeServerTurns(), h.machineChat.resumeServerTurns()]);
  await until(() => h.page("chat-f"), (page) => page.turns.find((turn) => turn.runId === second)?.state === "finished");
  assert.deepEqual(h.turns.map((turn) => [turn.device, turn.runId]), [["machine", second]], "the stopped turn never ran; the waiting one ran once");
  await until(async () => h.desktopChat.liveRunIds().length + h.machineChat.liveRunIds().length, (count) => count === 0);
  const desktop = await until(() => h.desktopStorage.getConversation("chat-f"), (chat) => !chat!.messages.some((message) => message.status === "pending"));
  assert.ok(desktop!.messages.some((message) => message.role === "participant" && message.content === "machine reply to @drew second"));
});

test("a chat pinned on the computer is pinned on every device through the server, and keeps its time everywhere", async (t) => {
  const h = await linked(t, localChat("chat-pin"));
  const before = (await h.desktopStorage.getConversation("chat-pin"))!.updatedAt;
  const machineBefore = (await until(() => h.machineStorage.getConversation("chat-pin"), (chat) => Boolean(chat)))!.updatedAt;
  await h.desktopChat.setPinned({ conversationId: "chat-pin", pinned: true });
  const server = await until(() => h.page("chat-pin"), (page) => page.conversation?.metadata?.pinned === true);
  assert.equal(server.conversation.updatedAt, before, "the server keeps the chat's time");
  const machine = await until(() => h.machineStorage.getConversation("chat-pin"), (chat) => chat?.metadata.pinned === true);
  assert.equal(typeof machine!.metadata.pinnedAt, "string");
  assert.equal(machine!.updatedAt, machineBefore, "a device that receives the pin keeps the chat's time");
  const desktop = (await h.desktopStorage.listConversations()).find((summary) => summary.id === "chat-pin");
  assert.deepEqual([desktop?.pinned, desktop?.updatedAt], [true, before], "the computer's own list keeps its time too");
  await h.desktopChat.setPinned({ conversationId: "chat-pin", pinned: false });
  const unpinned = await until(() => h.machineStorage.getConversation("chat-pin"), (chat) => chat?.metadata.pinned === undefined && chat?.metadata.pinnedAt === undefined);
  assert.equal(unpinned!.updatedAt, machineBefore);
});

test("a chat's view switched on the computer reaches the server and every device as a change of the chat, and keeps its time everywhere", async (t) => {
  const base = localChat("chat-view");
  // The server names as a chat's main session only a member with its role.
  const main = { ...desk, roleConfigId: "main-session" };
  const h = await linked(t, { ...base, metadata: { ...base.metadata, participants: [main, remote], mainSessionParticipantId: desk.id, chatView: "sessions" } });
  const server0 = await until(() => h.page("chat-view"), (page) => page.conversation?.metadata?.chatView === "sessions");
  assert.equal(server0.conversation.metadata.mainSessionParticipantId, desk.id, "the main session is the chat's own, shared");
  const before = (await h.desktopStorage.getConversation("chat-view"))!.updatedAt;
  const machineBefore = (await until(() => h.machineStorage.getConversation("chat-view"), (chat) => chat?.metadata.chatView === "sessions"))!.updatedAt;
  await h.desktopChat.setChatView({ conversationId: "chat-view", view: "classic" });
  const server = await until(() => h.page("chat-view"), (page) => page.conversation?.metadata?.chatView === "classic");
  assert.equal(server.conversation.updatedAt, before, "the server keeps the chat's time");
  const machine = await until(() => h.machineStorage.getConversation("chat-view"), (chat) => chat?.metadata.chatView === "classic");
  assert.equal(machine!.updatedAt, machineBefore, "a device that receives the view keeps the chat's time");
  assert.equal(machine!.metadata.mainSessionParticipantId, desk.id);
  const listed = (await h.desktopStorage.listConversations()).find((summary) => summary.id === "chat-view");
  assert.equal(listed?.updatedAt, before, "the computer's own list keeps its time too");
});

test("a sessions-view chat opened on the computer moves its classic-rights members into their CLI's own mode once: the server and the machine's copy have it, marked", async (t) => {
  const base = localChat("chat-own-modes");
  const main = { ...desk, roleConfigId: "main-session", permissions: { ...normalizeChatAgentPermissions(desk.permissions), cliApprovals: true as const } };
  const h = await linked(t, { ...base, metadata: { ...base.metadata, participants: [main, remote], mainSessionParticipantId: desk.id, chatView: "sessions" } });
  const opened = (await h.desktopStorage.getConversation("chat-own-modes"))!;
  await h.desktopChat.hydrateContextUsage(opened);
  const ownMode = (participants: unknown): boolean => normalizeChatAgentPermissions((participants as ChatParticipant[] | undefined)?.find((member) => member.id === remote.id)?.permissions).cliApprovals === true;
  const server = await until(() => h.page("chat-own-modes"), (page) => ownMode(page.conversation?.metadata?.participants));
  assert.equal(typeof server.conversation.metadata.cliModesConvertedAt, "string", "the chat is marked, on the server");
  const machine = await until(() => h.machineStorage.getConversation("chat-own-modes"), (chat) => ownMode(chat?.metadata.participants));
  assert.equal(machine!.metadata.cliModesConvertedAt, server.conversation.metadata.cliModesConvertedAt, "and on the machine's copy");
});

test("an unpin made while a member's turn holds an older copy of the chat stays unpinned, here and on the server", async (t) => {
  const h = await linked(t, localChat("chat-pin-run"));
  await h.desktopChat.setPinned({ conversationId: "chat-pin-run", pinned: true });
  await until(() => h.page("chat-pin-run"), (page) => page.conversation?.metadata?.pinned === true);
  // A long-running flow read the chat while it was pinned...
  const stale = (await h.desktopStorage.getConversation("chat-pin-run"))!;
  assert.equal(stale.metadata.pinned, true);
  // ...the User unpins meanwhile...
  await h.desktopChat.setPinned({ conversationId: "chat-pin-run", pinned: false });
  await until(() => h.page("chat-pin-run"), (page) => page.conversation?.metadata?.pinned === undefined);
  // ...and the flow saves its copy.
  const internals = chatParts(h.desktopChat).store as unknown as { withChatMutation(conversation: unknown, mutate: () => Promise<void>): Promise<void>; saveConversation(conversation: unknown): Promise<void> };
  await internals.withChatMutation(stale, async () => {
    stale.updatedAt = new Date().toISOString();
    await internals.saveConversation(stale);
  });
  assert.equal((await h.desktopStorage.getConversation("chat-pin-run"))!.metadata.pinned, undefined, "not pinned again here");
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal((await h.page("chat-pin-run")).conversation.metadata.pinned, undefined, "nor on the server");
});

test("a chat renamed while members run here and on a machine keeps its new name here, on the server and on the machine, after their turns end", async (t) => {
  // Named by its first member earlier: the turns' older copies hold that name's record.
  const base = localChat("chat-rename-run");
  const h = await linked(t, { ...base, metadata: { ...base.metadata, autoTitle: { source: "first-agent", title: "Plans", appliedAt: base.createdAt, participantId: desk.id } } });
  h.desktopControl.hold = true;
  h.machineControl.hold = true;
  // Replies that mention nobody, so no further turn starts.
  const plainReply = (pending: ChatMessage) => { pending.content = "Done."; };
  (h.desktopControl as { reply?: (pending: ChatMessage) => void }).reply = plainReply;
  h.machineControl.reply = plainReply;
  await h.desktopChat.sendMessage({ conversationId: "chat-rename-run", content: "@taylor @drew long job" } as never);
  await until(async () => h.desktopControl.releases.length + h.machineControl.releases.length, (count) => count === 2);
  const renamed = await h.desktopChat.renameConversation({ conversationId: "chat-rename-run", title: "Renamed mid-run" });
  assert.equal(renamed?.title, "Renamed mid-run", "renamed while both members run");
  await until(() => h.page("chat-rename-run"), (page) => page.conversation?.title === "Renamed mid-run");
  await until(() => h.machineStorage.getConversation("chat-rename-run"), (chat) => chat?.title === "Renamed mid-run");
  // Both turns end, each saving the copy of the chat it read before the rename.
  for (const release of [...h.desktopControl.releases, ...h.machineControl.releases]) release();
  await until(() => h.page("chat-rename-run"), (page) => page.messages.filter((message) => message.role === "participant" && message.status === "done").length === 2);
  await until(async () => h.desktopChat.liveRunIds().length + h.machineChat.liveRunIds().length, (count) => count === 0);
  await new Promise((resolve) => setTimeout(resolve, 300));
  const manual = (chat: Conversation | undefined) => (chat?.metadata.autoTitle as { source?: string } | undefined)?.source;
  const desktop = await h.desktopStorage.getConversation("chat-rename-run");
  assert.equal(desktop?.title, "Renamed mid-run", "here");
  assert.equal(manual(desktop), "manual");
  const server = (await h.page("chat-rename-run")).conversation as Conversation;
  assert.equal(server.title, "Renamed mid-run", "on the server");
  assert.equal(manual(server), "manual");
  const machine = await h.machineStorage.getConversation("chat-rename-run");
  assert.equal(machine?.title, "Renamed mid-run", "on the machine");
  assert.equal(manual(machine), "manual");
});

test("a chat archived on the computer while a machine member runs is archived at once, and the machine stops that turn and closes its sessions", async (t) => {
  const h = await linked(t, localChat("chat-archive-run"));
  h.machineControl.hold = true;
  await h.desktopChat.sendMessage({ conversationId: "chat-archive-run", content: "@drew long job" } as never);
  const started = await until(async () => h.turns, (turns) => turns.length === 1);
  assert.equal(started[0].device, "machine");
  const saved = await h.desktopChat.setArchived({ conversationId: "chat-archive-run", archived: true } as never);
  assert.equal(saved?.metadata.archived, true, "nothing blocks archiving (the User, 2026-11-28)");
  await until(async () => h.turns[0].signal?.aborted ?? false, (aborted) => aborted, 15_000);
  await until(() => h.machineStorage.getConversation("chat-archive-run"), (chat) => chat?.metadata.archived === true);
  await until(async () => h.machineControl.closed, (closed) => closed.includes("chat-archive-run"));
  await until(async () => h.desktopChat.liveRunIds().length + h.machineChat.liveRunIds().length, (count) => count === 0);
});

test("a chat deleted on the computer is deleted on the machine too, through the server, with its members' sessions there closed", async (t) => {
  const h = await linked(t, localChat("chat-g"));
  await h.desktopChat.setArchived({ conversationId: "chat-g", archived: true } as never);
  assert.equal(await h.desktopChat.deleteConversation({ conversationId: "chat-g" }), true);
  await until(() => h.machineStorage.getConversation("chat-g"), (chat) => !chat);
  assert.equal(await h.machineStorage.conversationTombstones().isDeleted("chat-g"), true, "kept deleted on the machine");
  assert.ok(h.machineControl.closed.includes("chat-g"), "its members' sessions on the machine are closed");
  const server = await h.page("chat-g") as unknown as { error?: string; messages?: unknown[] };
  assert.equal(server.messages, undefined, "the server holds it no more");
  // Read again from the server (a resync), it does not come back.
  await h.machineChat.resumeServerTurns();
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal(await h.machineStorage.getConversation("chat-g"), undefined);
});

test("a machine member whose copy of the project is missing makes the computer forget that copy, so the next message copies it again", async (t) => {
  const h = await linked(t, localChat("chat-gone", { repoPath: "/Users/me/project" }));
  const forgotten: Array<[string, string]> = [];
  h.desktopChat.setMachineProjectMissingHandler(async (machineId, localPath) => { forgotten.push([machineId, localPath]); });
  // What the machine writes when its copy is gone (chat.ts sets this mark).
  h.machineControl.reply = (pending) => {
    pending.status = "error";
    pending.content = "@drew could not start: the copy of project on this cloud machine is missing.";
    pending.metadata = { ...pending.metadata, missingProjectCopy: { machineId: "box", sourcePath: "/Users/me/project" } };
  };
  await h.desktopChat.sendMessage({ conversationId: "chat-gone", content: "@drew hello" } as never);
  await until(async () => forgotten, (calls) => calls.length > 0);
  assert.deepEqual(forgotten[0], ["box", "/Users/me/project"]);
  // The machine keeps the mark it wrote; only the computer acts on it.
  const machineChat = await h.machineStorage.getConversation("chat-gone");
  assert.ok(machineChat?.messages.some((message) => message.metadata?.missingProjectCopy), "the mark travels with the reply");
});

/** A PNG of `size` bytes: a real header (the app reads its dimensions), then
 *  filler, so a picture spans several fragments on the server. */
function pictureBytes(size: number): Buffer {
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII=", "base64");
  return Buffer.concat([png, randomBytes(Math.max(0, size - png.length))]);
}

/** Each device keeps its pictures on its own disk, as the computer and a
 *  cloud machine do (one test process would otherwise share one folder). */
async function ownPictureFolders(t: test.TestContext, h: Awaited<ReturnType<typeof setup>>): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), "accord-pictures-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const [chat, device] of [[h.desktopChat, "desktop"], [h.machineChat, "machine"]] as const) {
    (chatParts(chat).attachments as unknown as { attachmentPath(conversationId: string, storageKey: string): string }).attachmentPath =
      (conversationId, storageKey) => path.join(root, device, conversationId, storageKey);
  }
  return root;
}

/** Every message written to the server is checked, as it is written, for
 *  whether the server already holds each picture it names. */
function watchPictureOrder(t: test.TestContext, h: Awaited<ReturnType<typeof setup>>): Array<{ messageId: string; held: boolean }> {
  const seen: Array<{ messageId: string; held: boolean }> = [];
  const original = HubClient.prototype.writeOps;
  HubClient.prototype.writeOps = async function (this: HubClient, ops: Parameters<HubClient["writeOps"]>[0]) {
    for (const op of ops) {
      const messages = op.kind === "message.create" ? [op.message] : op.kind === "chat.import" ? op.messages : [];
      for (const message of messages) {
        for (const attachment of message.metadata?.imageAttachments ?? []) {
          if (!attachment.hubBlob) continue;
          seen.push({ messageId: message.id, held: await h.hubStorage.deviceEventBlobs().verify(attachment.hubBlob).catch(() => false) });
        }
      }
    }
    return original.call(this, ops);
  };
  t.after(() => { HubClient.prototype.writeOps = original; });
  return seen;
}

const persistPicture = (chat: ChatService, conversationId: string, bytes: Buffer) =>
  (chatParts(chat).attachments as unknown as { persistChatImageAttachment(id: string, input: { bytes: Buffer; filename?: string }, index: number): Promise<{ attachment: ChatImageAttachment }> })
    .persistChatImageAttachment(conversationId, { bytes, filename: "mockup.png" }, 0);

test("a picture a machine member sends goes up to the User's server before its message, and the computer opens it from there", async (t) => {
  // The defect: a cloud member's picture stayed on the machine's disk. The
  // computer found it neither on its own disk nor on the server and showed
  // "Unavailable" (chat.attachments.missing in the User's log, 2026-10-31).
  const project = await mkdtemp(path.join(tmpdir(), "accord-picture-project-"));
  t.after(() => rm(project, { recursive: true, force: true }));
  const bytes = pictureBytes(900_000);
  await writeFile(path.join(project, "mockup.png"), bytes);
  const h = await linked(t, localChat("chat-pic", { repoPath: project }));
  await ownPictureFolders(t, h);
  const order = watchPictureOrder(t, h);
  h.desktopChat.setHubBlobReader((reference) => h.desktopHub.downloadBytes(reference));
  await until(() => h.machineStorage.getConversation("chat-pic"), (chat) => chat?.repoPath === project);
  // The member, on the machine, sends it with app_chat_send_message.
  const sent = await h.machineChat.sendChatMessageFromTool({
    conversationId: "chat-pic", participantId: remote.id, roleConfigId: remote.roleConfigId, roleConfigVersion: 1, capabilities: [], snapshotMaxSequence: 0,
    runPermissions: normalizeChatAgentPermissions({ ...defaultChatAgentPermissions(), repoRead: true })
  } as never, { content: "Three options.", attachments: [{ kind: "image", sourcePath: "mockup.png" }] });
  const page = await until(() => h.page("chat-pic"), (current) => current.messages.some((message) => message.id === sent.messageId));
  const named = page.messages.find((message) => message.id === sent.messageId)!.metadata?.imageAttachments?.[0];
  assert.ok(named && isDeviceEventBlobReference(named.hubBlob), "the server's copy names the picture's bytes");
  assert.deepEqual(order, [{ messageId: sent.messageId, held: true }], "the server held the picture when its message was written");
  assert.ok((await h.desktopHub.downloadBytes(named.hubBlob)).equals(bytes));
  await until(() => h.desktopStorage.getConversation("chat-pic"), (chat) => Boolean(chat?.messages.some((message) => message.id === sent.messageId)));
  const read = await h.desktopChat.readChatAttachment({ conversationId: "chat-pic", attachmentId: named.id });
  assert.ok(Buffer.from(read.dataBase64, "base64").equals(bytes), "the computer opens the machine's picture");
});

test("a picture the User attaches on the computer goes up to her server before its message, and another device reads it there", async (t) => {
  // The phone reads a picture only from the server; one attached on the
  // computer used to stay on the computer's disk, so the phone could not
  // open it. A machine stands in for the phone here: no way to the computer
  // but the server.
  const h = await linked(t, localChat("chat-up"));
  await ownPictureFolders(t, h);
  const order = watchPictureOrder(t, h);
  h.machineChat.setHubBlobReader((reference) => h.machineHub.downloadBytes(reference));
  const bytes = pictureBytes(120_000);
  await h.desktopChat.sendMessage({ conversationId: "chat-up", content: "look",
    imageAttachments: [{ dataBase64: bytes.toString("base64"), mimeType: "image/png", filename: "shot.png" }] } as never);
  const page = await until(() => h.page("chat-up"), (current) => current.messages.some((message) => message.role === "user" && message.metadata?.imageAttachments?.length));
  const user = page.messages.find((message) => message.role === "user")!;
  const named = user.metadata!.imageAttachments![0];
  assert.ok(isDeviceEventBlobReference(named.hubBlob), "the server's copy names the picture's bytes");
  assert.deepEqual(order, [{ messageId: user.id, held: true }], "the server held the picture when its message was written");
  await until(() => h.machineStorage.getConversation("chat-up"), (chat) => Boolean(chat?.messages.some((message) => message.metadata?.imageAttachments?.length)));
  const read = await h.machineChat.readChatAttachment({ conversationId: "chat-up", attachmentId: named.id });
  assert.ok(Buffer.from(read.dataBase64, "base64").equals(bytes), "read from the server, not from the computer");
});

test("a chat moving to a server takes its pictures there with it", async (t) => {
  // Pictures made while the computer had only the server inside the app (or
  // before the User set up a new one) move with their chat.
  const h = await setup(t);
  await ownPictureFolders(t, h);
  const order = watchPictureOrder(t, h);
  const bytes = pictureBytes(400_000);
  const made = await persistPicture(h.desktopChat, "chat-move", bytes);
  const chat = localChat("chat-move");
  chat.messages.push({ id: "chat-move-picture", role: "user", content: "before the move", createdAt: "2026-10-28T08:01:00.000Z", status: "done",
    metadata: { imageAttachments: [made.attachment] } } as ChatMessage);
  await save(h.desktopChat, chat);
  await h.desktopLink.start();
  await until(() => h.page("chat-move"), (page) => Boolean((page as { messages?: ChatMessage[] }).messages?.some((message) => message.id === "chat-move-picture")));
  assert.deepEqual(order, [{ messageId: "chat-move-picture", held: true }], "the picture was on the server before the page that names it");
  assert.ok((await h.desktopHub.downloadBytes(made.attachment.hubBlob!)).equals(bytes));
});

test("a message whose picture cannot be put on the server yet waits for it, and goes with it once it is there", async (t) => {
  const h = await linked(t, localChat("chat-wait"));
  await ownPictureFolders(t, h);
  const order = watchPictureOrder(t, h);
  const original = HubClient.prototype.uploadBytes;
  let failures = 2;
  HubClient.prototype.uploadBytes = async function (this: HubClient, bytes: Buffer, reference?: Parameters<HubClient["uploadBytes"]>[1]) {
    if (failures > 0) {
      failures -= 1;
      // As the server answers when it cannot keep a body (its disk, its database).
      throw new HubHttpError(400, "Device event blob storage failed.");
    }
    return original.call(this, bytes, reference);
  };
  t.after(() => { HubClient.prototype.uploadBytes = original; });
  const bytes = pictureBytes(50_000);
  await h.desktopChat.sendMessage({ conversationId: "chat-wait", content: "with a picture",
    imageAttachments: [{ dataBase64: bytes.toString("base64"), mimeType: "image/png", filename: "shot.png" }] } as never);
  const page = await until(() => h.page("chat-wait"), (current) => current.messages.some((message) => message.role === "user"));
  const user = page.messages.find((message) => message.role === "user")!;
  assert.equal(failures, 0, "both failures were met before it went");
  assert.deepEqual(order, [{ messageId: user.id, held: true }], "never written ahead of its picture");
  assert.ok((await h.desktopHub.downloadBytes(user.metadata!.imageAttachments![0].hubBlob!)).equals(bytes));
  const row = await h.desktopStorage.hubClientOps().forMessage("chat-wait", user.id);
  assert.equal(row?.attempts ?? 0, 0, "a batch held for its picture was never sent, so it counts no attempt");
});

/** A member's post during its turn (app_chat_send_message), from the device
 *  the member runs on. */
async function postDuringTurn(chat: ChatService, conversationId: string, member: ChatParticipant, content: string): Promise<string> {
  const sent = await chat.sendChatMessageFromTool({
    conversationId, participantId: member.id, roleConfigId: member.roleConfigId, roleConfigVersion: 1, capabilities: [],
    runPermissions: normalizeChatAgentPermissions(defaultChatAgentPermissions())
  } as never, { content });
  return sent.messageId as string;
}

const isFinishedNote = (message: ChatMessage) => message.metadata?.appMessageSource === TURN_FINISHED_NOTE_SOURCE;

for (const where of ["machine", "desktop"] as const) {
  test(`a ${where} member whose posts came below its reply during the turn leaves a note at the end of the chat that leads back to the reply`, async (t) => {
    // The User, 2026-11-04: the member's posts during its turn stood below its
    // reply, and the reply, written last, was lost above them.
    const h = await linked(t, localChat(`chat-note-${where}`));
    const id = `chat-note-${where}`;
    const member = where === "machine" ? remote : desk;
    const control = where === "machine" ? h.machineControl : h.desktopControl;
    const chat = where === "machine" ? h.machineChat : h.desktopChat;
    const writer = where === "machine" ? h.machineIdentity.originId : undefined;
    control.hold = true;
    await h.desktopChat.sendMessage({ conversationId: id, content: `@${member.handle} fix the button` } as never);
    await until(async () => control.releases.length, (count) => count === 1);
    const postId = await postDuringTurn(chat, id, member, "Found the cause.");
    await until(() => h.page(id), (page) => page.messages.some((message) => message.id === postId));
    control.releases.splice(0).forEach((release) => release());
    const page = await until(() => h.page(id), (current) => current.messages.some(isFinishedNote));
    const reply = page.messages.find((message) => message.role === "participant" && message.status === "done" && message.id !== postId)!;
    const note = page.messages.find(isFinishedNote)!;
    assert.deepEqual(note.metadata?.turnFinishedNote, { messageId: reply.id, participantId: member.id, participantLabel: `@${member.handle}` });
    assert.equal(note.id, `turn-finished-${reply.id}`, "one id per reply");
    assert.equal(note.content, `${where} reply to @${member.handle} fix the button`);
    assert.equal(page.messages.at(-1)?.id, note.id, "the note is the last message");
    assert.ok(page.messages.findIndex((message) => message.id === reply.id) < page.messages.findIndex((message) => message.id === postId), "the reply keeps its place");
    if (writer) assert.equal(note.metadata?.serverWriter, writer, "written by the device the member runs on");
    assert.equal(page.messages.filter(isFinishedNote).length, 1);
    // The computer holds it as the server does.
    await until(() => h.desktopStorage.getConversation(id), (current) => current?.messages.at(-1)?.id === note.id);
    // Members do not read it: it only points back at a reply they read in full.
    await until(() => chat.readChatMessagesForTool({ conversationId: id, participantId: member.id } as never, { limit: 50 }),
      (read) => (read.messages as Array<{ id: string }>).some((message) => message.id === reply.id));
    const read = await chat.readChatMessagesForTool({ conversationId: id, participantId: member.id } as never, { limit: 50 });
    assert.ok(!(read.messages as Array<{ id: string }>).some((message) => message.id === note.id), "members' read tool leaves the note out");
    // The cross takes away only a note: a reply's id or an unknown one does nothing.
    await h.desktopChat.dismissTurnFinishedNote({ conversationId: id, messageId: reply.id });
    await h.desktopChat.dismissTurnFinishedNote({ conversationId: id, messageId: "no-such-message" });
    assert.ok((await h.desktopStorage.getConversation(id))!.messages.some((message) => message.id === reply.id), "the reply stays here");
    // The User's cross takes it away on the server, and so on every device.
    await h.desktopChat.dismissTurnFinishedNote({ conversationId: id, messageId: note.id });
    await until(() => h.page(id), (current) => !current.messages.some(isFinishedNote));
    await until(() => (where === "machine" ? h.machineStorage : h.desktopStorage).getConversation(id),
      (current) => Boolean(current) && !current!.messages.some(isFinishedNote));
    const after = await h.page(id);
    assert.ok(after.messages.some((message) => message.id === reply.id), "the reply is still on the server");
  });
}

for (const where of ["machine", "desktop"] as const) {
  test(`a ${where} member's posts during its turn go into its running reply on the server and the computer, in order, and need no note`, async (t) => {
    // The User, 2026-11-20: what a member writes during its turn belongs in
    // its reply, as in the CLI, so the reply stays the last thing it wrote.
    const id = `chat-posts-${where}`;
    const h = await linked(t, localChat(id));
    const member = where === "machine" ? remote : desk;
    const control = where === "machine" ? h.machineControl : h.desktopControl;
    const chat = where === "machine" ? h.machineChat : h.desktopChat;
    const storage = where === "machine" ? h.machineStorage : h.desktopStorage;
    control.hold = true;
    await h.desktopChat.sendMessage({ conversationId: id, content: `@${member.handle} fix the button` } as never);
    await until(async () => control.releases.length, (count) => count === 1);
    const running = await until(() => storage.getConversation(id), (current) => Boolean(current?.messages.some((message) =>
      message.participantId === member.id && message.status === "pending" && !message.metadata?.serverPlaceholder)));
    const pending = running!.messages.find((message) => message.participantId === member.id && message.status === "pending" && !message.metadata?.serverPlaceholder)!;
    const actor = {
      conversationId: id, participantId: member.id, roleConfigId: member.roleConfigId, roleConfigVersion: 1, capabilities: [],
      runId: pending.metadata?.runId, runPermissions: normalizeChatAgentPermissions(defaultChatAgentPermissions())
    } as never;
    const first = await chat.sendChatMessageFromTool(actor, { content: "Found the cause." });
    const second = await chat.sendChatMessageFromTool(actor, { content: "Fixing it now." });
    assert.deepEqual([first.messageId, second.messageId], [pending.id, pending.id]);
    // The server holds them in the reply while the turn runs.
    const live = await until(() => h.page(id), (page) => (page.messages.find((message) => message.id === pending.id)?.metadata?.interimPosts?.length ?? 0) === 2);
    assert.equal(live.messages.find((message) => message.id === pending.id)!.status, "pending");
    assert.equal(live.messages.filter((message) => message.role === "participant").length, 1, "no message of their own");
    // And so does the computer.
    await until(() => h.desktopStorage.getConversation(id), (current) =>
      current?.messages.find((message) => message.id === pending.id)?.metadata?.interimPosts?.length === 2);
    control.releases.splice(0).forEach((release) => release());
    const page = await until(() => h.page(id), (current) => current.messages.some((message) => message.id === pending.id && message.status === "done"));
    const reply = page.messages.find((message) => message.id === pending.id)!;
    assert.equal(reply.content, `${where} reply to @${member.handle} fix the button`);
    assert.deepEqual(reply.metadata?.interimPosts?.map((post) => post.content), ["Found the cause.", "Fixing it now."], "kept, in order, by the turn's end");
    assert.equal(page.messages.at(-1)?.id, reply.id, "the reply is the last message");
    assert.equal(page.messages.some(isFinishedNote), false, "nothing came below it: no note");
    const shown = await until(() => h.desktopStorage.getConversation(id), (current) =>
      current?.messages.find((message) => message.id === pending.id)?.status === "done");
    assert.deepEqual(shown!.messages.find((message) => message.id === pending.id)!.metadata?.interimPosts?.map((post) => post.content),
      ["Found the cause.", "Fixing it now."], "the computer shows them in the finished reply");
  });
}

test("a picture a machine member posts during its turn goes into its running reply, up to the server before the reply's update, and the computer opens it", async (t) => {
  const project = await mkdtemp(path.join(tmpdir(), "accord-post-picture-"));
  t.after(() => rm(project, { recursive: true, force: true }));
  const bytes = pictureBytes(300_000);
  await writeFile(path.join(project, "shot.png"), bytes);
  const id = "chat-post-picture";
  const h = await linked(t, localChat(id, { repoPath: project }));
  await ownPictureFolders(t, h);
  h.desktopChat.setHubBlobReader((reference) => h.desktopHub.downloadBytes(reference));
  await until(() => h.machineStorage.getConversation(id), (chat) => chat?.repoPath === project);
  // Each reply update is checked, as it is written, for whether the server holds its posts' pictures.
  const seen: boolean[] = [];
  const original = HubClient.prototype.writeOps;
  HubClient.prototype.writeOps = async function (this: HubClient, ops: Parameters<HubClient["writeOps"]>[0]) {
    for (const op of ops) {
      if (op.kind !== "message.update") continue;
      for (const attachment of op.message.metadata?.imageAttachments ?? []) {
        if (attachment.hubBlob) seen.push(await h.hubStorage.deviceEventBlobs().verify(attachment.hubBlob).catch(() => false));
      }
    }
    return original.call(this, ops);
  };
  t.after(() => { HubClient.prototype.writeOps = original; });
  h.machineControl.hold = true;
  await h.desktopChat.sendMessage({ conversationId: id, content: "@drew show me" } as never);
  await until(async () => h.machineControl.releases.length, (count) => count === 1);
  const running = await until(() => h.machineStorage.getConversation(id), (current) => Boolean(current?.messages.some((message) => message.participantId === remote.id && message.status === "pending")));
  const pending = running!.messages.find((message) => message.participantId === remote.id && message.status === "pending")!;
  const sent = await h.machineChat.sendChatMessageFromTool({
    conversationId: id, participantId: remote.id, roleConfigId: remote.roleConfigId, roleConfigVersion: 1, capabilities: [], runId: pending.metadata?.runId,
    runPermissions: normalizeChatAgentPermissions({ ...defaultChatAgentPermissions(), repoRead: true })
  } as never, { content: "Here it is.", attachments: [{ kind: "image", sourcePath: "shot.png" }] });
  assert.equal(sent.messageId, pending.id, "in the running reply");
  const page = await until(() => h.page(id), (current) => Boolean(current.messages.find((message) => message.id === pending.id)?.metadata?.imageAttachments?.length));
  const reply = page.messages.find((message) => message.id === pending.id)!;
  const named = reply.metadata!.imageAttachments![0];
  assert.deepEqual(reply.metadata?.interimPosts?.[0].attachmentIds, [named.id], "the post names its picture");
  assert.ok(isDeviceEventBlobReference(named.hubBlob));
  assert.ok(seen.length > 0 && seen.every(Boolean), `the server held the picture whenever the reply named it: ${JSON.stringify(seen)}`);
  await until(() => h.desktopStorage.getConversation(id), (chat) => Boolean(chat?.messages.find((message) => message.id === pending.id)?.metadata?.imageAttachments?.length));
  const read = await h.desktopChat.readChatAttachment({ conversationId: id, attachmentId: named.id });
  assert.ok(Buffer.from(read.dataBase64, "base64").equals(bytes), "the computer opens the post's picture");
  h.machineControl.releases.splice(0).forEach((release) => release());
  await until(() => h.page(id), (current) => current.messages.some((message) => message.id === pending.id && message.status === "done"));
});

test("the cross on the pinned Accord leaves one line at the end of the chat on the server; the chat keeps its time and members never read it", async (t) => {
  // The User, 2026-11-16: closing the Accord folds it into a line, placed last
  // in the chat as it stood then, the same on every device.
  const id = "chat-accord-line";
  const h = await linked(t, localChat(id));
  await h.desktopChat.sendMessage({ conversationId: id, content: "@taylor hello" } as never);
  const before = await until(() => h.page(id), (page) =>
    page.messages.some((message) => message.role === "participant" && message.status === "done") &&
    page.turns.some((turn) => turn.state === "finished"));
  const lastBefore = before.messages.at(-1)!.id;
  const chatTime = before.conversation.updatedAt;
  // The computer's own time for the chat, once it holds what the server has.
  const settled = await until(() => h.desktopStorage.getConversation(id), (current) =>
    current?.messages.at(-1)?.id === lastBefore && typeof current.messages.at(-1)?.metadata?.serverSeq === "number");
  const deskTime = settled!.updatedAt;
  // The chat's message stands in for an Accord's launch: the server takes a
  // line only for an Accord of the chat.
  const launchId = before.messages.find((message) => message.role === "user")!.id;
  const isLine = (message: ChatMessage) => accordClosedLaunchId(message) === launchId;
  await h.desktopChat.closeAccordCard({ conversationId: id, launchMessageId: launchId, title: "  Ship\nor wait " });
  assert.deepEqual((await h.desktopStorage.getConversation(id))!.metadata.accordClosedLaunchIds, [launchId],
    "recorded by the computer's own save, before the server answers");
  // Closed again (a second press, another window): still one line.
  await h.desktopChat.closeAccordCard({ conversationId: id, launchMessageId: launchId, title: "Ship or wait" });
  await h.desktopChat.closeAccordCard({ conversationId: id, launchMessageId: "  " });
  const page = await until(() => h.page(id), (current) => current.messages.some(isLine));
  const line = page.messages.find(isLine)!;
  assert.equal(page.messages.at(-1)?.id, line.id, "the line is the last message");
  assert.equal(page.messages.at(-2)?.id, lastBefore, "right after what was last when she pressed the cross");
  assert.equal(page.messages.filter((message) => accordClosedLaunchId(message)).length, 1, "one line per Accord");
  assert.equal(line.role, "system");
  assert.equal(line.content, "Accord folded: Ship or wait");
  assert.equal(line.metadata?.appMessageSource, ACCORD_CLOSED_SOURCE);
  assert.equal(page.conversation.updatedAt, chatTime, "the server keeps the chat's place in her list");
  const held = await until(() => h.desktopStorage.getConversation(id), (current) =>
    Boolean(current?.messages.some((message) => isLine(message) && typeof message.metadata?.serverSeq === "number")));
  assert.equal(held!.updatedAt, deskTime, "and so does the computer, also after the server's copy came back");
  assert.equal(held!.messages.filter((message) => accordClosedLaunchId(message)).length, 1);
  assert.deepEqual(held!.metadata.accordClosedLaunchIds, [launchId], "the computer's record over the whole chat");
  // A line for an Accord the chat does not have: the server refuses it, and
  // the computer marks it so (it draws nothing; the card stays pinned).
  await h.desktopChat.closeAccordCard({ conversationId: id, launchMessageId: "no-such-launch", title: "Other" });
  const refused = await until(() => h.desktopStorage.getConversation(id), (current) =>
    Boolean(current?.messages.some((message) => accordClosedLaunchId(message) === "no-such-launch" && message.metadata?.serverRejected)));
  assert.match(String(refused!.messages.find((message) => accordClosedLaunchId(message) === "no-such-launch")!.metadata?.serverRejected), /no such Accord/);
  assert.deepEqual(accordRefusedLines(refused!.messages), ["no-such-launch"]);
  assert.deepEqual(refused!.metadata.accordClosedLaunchIds, [launchId], "a refused line is not recorded");
  assert.ok(!(await h.page(id)).messages.some((message) => accordClosedLaunchId(message) === "no-such-launch"), "not on the server");
  // The machine keeps the server's copy too; its members do not read it.
  await until(() => h.machineStorage.getConversation(id), (current) => Boolean(current?.messages.some(isLine)));
  for (const [chat, member] of [[h.desktopChat, desk], [h.machineChat, remote]] as const) {
    const read = await chat.readChatMessagesForTool({ conversationId: id, participantId: member.id } as never, { limit: 50 });
    assert.ok((read.messages as Array<{ id: string }>).some((message) => message.id === lastBefore), "members read the chat");
    assert.ok(!(read.messages as Array<{ id: string }>).some((message) => message.id === line.id), "but not the line");
  }
});

for (const where of ["machine", "desktop"] as const) {
  test(`a ${where} member's reply that is last when its turn ends leaves no note`, async (t) => {
    const id = `chat-no-note-${where}`;
    const member = where === "machine" ? remote : desk;
    const h = await linked(t, localChat(id));
    await h.desktopChat.sendMessage({ conversationId: id, content: `@${member.handle} hello` } as never);
    const page = await until(() => h.page(id), (current) =>
      current.messages.some((message) => message.role === "participant" && message.status === "done") &&
      current.turns.some((turn) => turn.state === "finished"));
    assert.equal(page.messages.filter(isFinishedNote).length, 0);
    // Where the note would be written first, in the same save as the reply.
    const device = where === "machine" ? h.machineStorage : h.desktopStorage;
    const held = await until(() => device.getConversation(id), (chat) =>
      Boolean(chat?.messages.some((message) => message.role === "participant" && message.status === "done")));
    assert.equal(held!.messages.filter(isFinishedNote).length, 0);
  });
}

test("a cloud member's reply that failed here before its turn started stays where it was written, so its later replies count as its newest", async (t) => {
  // A cloud member whose machine is chosen when it is first asked, as the
  // User's was: the first time, her AWS instance was stopped.
  const cloudy: ChatParticipant = { ...remote, homeMachineId: undefined, cloudRun: {} } as ChatParticipant;
  const h = await linked(t, localChat("chat-failed-start", { metadata: { participants: [desk, cloudy], participantSessions: [], running: false, warnings: [] } as never }));
  let attempts = 0;
  h.desktopChat.setCloudRunPreparation(async () => {
    attempts += 1;
    if (attempts === 1) throw new Error("Start your AWS instance in Settings → AWS, then select Cloud run again.");
    return "box";
  });
  await h.desktopChat.sendMessage({ conversationId: "chat-failed-start", content: "@drew first" } as never);
  const failed = await until(() => h.desktopStorage.getConversation("chat-failed-start"), (chat) =>
    Boolean(chat?.messages.some((message) => message.participantId === cloudy.id && message.status === "error")));
  const failure = failed!.messages.find((message) => message.participantId === cloudy.id && message.status === "error")!;
  assert.match(failure.content, /Start your AWS instance/);
  assert.equal(failure.metadata?.serverSeq, undefined, "only this computer has it");
  // Its machine is ready now: it answers the next messages.
  await new Promise((resolve) => setTimeout(resolve, 20));
  await h.desktopChat.sendMessage({ conversationId: "chat-failed-start", content: "@drew second" } as never);
  const answered = await until(() => h.desktopStorage.getConversation("chat-failed-start"), (chat) =>
    Boolean(chat?.messages.some((message) => message.participantId === cloudy.id && message.status === "done" && message.content === "machine reply to @drew second")) &&
    !chat!.messages.some((message) => message.status === "pending"));
  const ids = answered!.messages.map((message) => message.id);
  const second = answered!.messages.find((message) => message.role === "user" && message.content === "@drew second")!;
  assert.ok(ids.includes(failure.id), "the failed bubble is kept, as a local member's is");
  assert.ok(ids.indexOf(failure.id) < ids.indexOf(second.id), `the failed bubble stays before the later message: ${JSON.stringify(answered!.messages.map((message) => [message.role, message.content.slice(0, 30), message.status]))}`);
  const lastOfMember = [...answered!.messages].reverse().find((message) => message.participantId === cloudy.id && message.status !== "pending")!;
  assert.equal(lastOfMember.status, "done", "its newest reply is the one that went fine");
  assert.notEqual(buildChatParticipantStatusMap(answered!).get(cloudy.id), "error", "so it does not show Error");
});

test("a fork's line a machine writes during its member's turn reaches the server and the computer once, and is not written again when said again on a later turn", async (t) => {
  // Fork to new chat and a delegated fork say what became of the copy as a
  // line in the chat (ChatForks.postForkNotice) as well as a chat warning:
  // a warning stays on the device that raised it, here the machine.
  const notice = "@drew could not start from a copy of @main's session, so it started a clean session from the saved chat context.";
  const h = await linked(t, localChat("chat-fork-line"));
  const { participantTurn, forks } = chatParts(h.machineChat);
  const turn = participantTurn.runParticipantTurn.bind(participantTurn);
  participantTurn.runParticipantTurn = async (conversation: Conversation, participant: ChatParticipant, ...rest: unknown[]): Promise<ChatMessage[]> => {
    // Twice, as a turn handed over again after a restart would say it.
    forks.postForkNotice(conversation, participant, "started-clean", notice);
    forks.postForkNotice(conversation, participant, "started-clean", notice);
    return turn(conversation, participant, ...rest);
  };
  const lines = (messages: ChatMessage[] | undefined) => (messages ?? []).filter((message) => message.role === "system" && message.content === notice);
  await h.desktopChat.sendMessage({ conversationId: "chat-fork-line", content: "@drew hello" } as never);
  await until(() => h.page("chat-fork-line"), (page) => page.turns.some((item) => item.state === "finished") && lines(page.messages).length > 0);
  await h.desktopChat.sendMessage({ conversationId: "chat-fork-line", content: "@drew again" } as never);
  const page = await until(() => h.page("chat-fork-line"), (current) => current.turns.filter((item) => item.state === "finished").length === 2);
  assert.equal(lines(page.messages).length, 1, "once on the server");
  assert.equal(lines(page.messages)[0]!.metadata?.serverWriter, h.machineIdentity.originId, "written by the machine");
  const desktop = await until(() => h.desktopStorage.getConversation("chat-fork-line"), (chat) => lines(chat?.messages).length > 0);
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.equal(lines((await h.desktopStorage.getConversation("chat-fork-line"))?.messages).length, 1, "once on the computer");
  assert.equal(lines((await h.desktopStorage.getConversation("chat-fork-line"))?.messages)[0]!.id, `fork-notice-started-clean-${remote.id}`);
  // The warning stays on the machine that ran the turn, as every warning does.
  assert.deepEqual(((desktop?.metadata.warnings ?? []) as string[]).filter((warning) => warning === notice), [], "no warning on the computer");
  await h.machineChat.settleChatSaves();
  assert.deepEqual(((await h.machineStorage.getConversation("chat-fork-line"))?.metadata.warnings as string[] ?? []).filter((warning) => warning === notice), [notice]);
  await until(async () => h.desktopChat.liveRunIds().length + h.machineChat.liveRunIds().length, (count) => count === 0);
});
