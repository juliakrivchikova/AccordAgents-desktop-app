// The User's server, the computer and a cloud machine for chat.machineServer.test.ts.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { type HubChatPage } from "../../../../shared/hubOps";
import { deriveMachineChannelKey } from "../../../../shared/machineChannelKey";
import { isMachineSettingsDocument, type MachineSettingsDocument, type MachineSettingsSnapshot } from "../../../../shared/machineLink";
import { defaultChatAgentPermissions, normalizeChatAgentPermissions } from "../../../../shared/agentPermissions";
import type { ChatMessage, ChatParticipant, Conversation } from "../../../../shared/types";
import { HubOps } from "../../../../hub/hubOps";
import { HubServer } from "../../../../hub/hubServer";
import { ChatService } from "../../chat";
import { messagesOfOwnTurns } from "../turns/promptContextRecords";
import { readingOrder } from "../turns/sentTogether";
import { chatParts } from "./chatParts";
import { DeviceIdentityService } from "../../deviceIdentity";
import { ChatSearchService } from "../../chatSearch";
import { HubClient } from "../../hubClient";
import { signHubRequest, type HubSigningIdentity } from "../../hubAuth";
import { openChannelPayload } from "../../machineChannelSealing";
import { MachineLinkService } from "../../machineLink";
import { MachineServerSettings } from "../../machineServerSettings";
import { ServerChatLink } from "../../serverChatLink";
import { StorageService } from "../../storage";

/**
 * A cloud machine as a plain client of the User's server: a real server, the
 * computer's ChatService and the machine's ChatService, each with its own
 * storage and its own link to the server, and no other way between them.
 * Members' CLIs are played by the test.
 */

export const desk: ChatParticipant = {
  id: "11111111-1111-4111-8111-111111111111", handle: "taylor", roleConfigId: "software-engineer", kind: "claude-code",
  permissions: normalizeChatAgentPermissions(defaultChatAgentPermissions())
};
export const remote: ChatParticipant = {
  id: "22222222-2222-4222-8222-222222222222", handle: "drew", roleConfigId: "software-engineer", kind: "codex-cli", homeMachineId: "box",
  permissions: normalizeChatAgentPermissions({ ...defaultChatAgentPermissions(), requestParticipants: "allow" })
};

/** ACCORD_TEST_TRACE=1 prints what the links do, with times. */
const started = Date.now();
export function trace(device: string, event: string, payload: Record<string, unknown>): void {
  if (process.env.ACCORD_TEST_TRACE) process.stderr.write(`${Date.now() - started}ms ${device} ${event} ${JSON.stringify(payload).slice(0, 300)}\n`);
}

export interface Turn { device: "desktop" | "machine"; participantId: string; triggerId: string; runId: string; signal?: AbortSignal; settingsAtStart?: number;
  /** Its messages as the member reads them, and what the member's other turns give it. */
  given: string[]; ownTurns: ReadonlySet<string> }

export function chatService(storage: StorageService, turns: Turn[], device: Turn["device"], control: { hold: boolean; releases: Array<() => void>; settingsApplied?: () => number; closed?: string[];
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
  (chatParts(chat).participantTurn as unknown as { runParticipantTurn: (...args: unknown[]) => Promise<ChatMessage[]> }).runParticipantTurn = async (conversation, participant, trigger, runId, signal, _progress, options) => {
    const combined = (options as { combinedTriggers?: ChatMessage[] }).combinedTriggers ?? [];
    const turn: Turn = { device, participantId: (participant as ChatParticipant).id, triggerId: (trigger as ChatMessage).id, runId: runId as string,
      signal: signal as AbortSignal, settingsAtStart: control.settingsApplied?.(), given: readingOrder(trigger as ChatMessage, combined, (participant as ChatParticipant).id).map((message) => message.content),
      ownTurns: messagesOfOwnTurns((conversation as Conversation).messages, (participant as ChatParticipant).id) };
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
    if (combined.length > 0) pending.metadata = { ...pending.metadata, combinedRequestMessageIds: combined.map((message) => message.id) };
    control.reply?.(pending);
    return [pending];
  };
  return chat;
}

export async function setup(t: test.TestContext) {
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
    async updateMachine() { return true; },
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
      machineChat.setMachineDocument(document);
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

export async function until<T>(read: () => Promise<T>, done: (value: T) => boolean, ms = 15_000): Promise<T> {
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

export function localChat(id: string, extra: Partial<Conversation> = {}): Conversation {
  const at = "2026-10-28T08:00:00.000Z";
  return {
    id, title: "Plans", kind: "chat", createdAt: at, updatedAt: at, findings: [],
    messages: [{ id: `${id}-start`, role: "system", content: "Chat started.", createdAt: at, status: "done" }],
    metadata: { participants: [desk, remote], participantSessions: [], running: false, warnings: [] },
    ...extra
  } as Conversation;
}

export const save = (chat: ChatService, conversation: Conversation) => (chatParts(chat).store as unknown as { saveConversation(c: Conversation): Promise<void> }).saveConversation(conversation);

export async function linked(t: test.TestContext, conversation: Conversation) {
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
