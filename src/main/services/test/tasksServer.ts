import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import type test from "node:test";
import { defaultChatAgentPermissions, normalizeChatAgentPermissions } from "../../../shared/agentPermissions";
import type { HubChatPage } from "../../../shared/hubOps";
import { DEFAULT_CHAT_PROMPT_CONTEXT } from "../../../shared/chatPromptContext";
import { taskCardNoticeOf, type TaskCardNotice } from "../../../shared/taskCards";
import type { TaskNotice, TaskResult } from "../../../shared/tasks";
import type { ChatMessage, ChatMessageMetadata, ChatParticipant, Conversation, ParticipantConfig } from "../../../shared/types";
import { HubCrossChat } from "../../../hub/hubCrossChat";
import { HubOps } from "../../../hub/hubOps";
import { HubServer } from "../../../hub/hubServer";
import { HubTasks } from "../../../hub/hubTasks";
import { ChatService } from "../chat";
import { chatParts } from "../chat/test/chatParts";
import { GENERIC_ROLE } from "../chat/test/mainSessionFixtures";
import { MAIN_SESSION_ROLE } from "../chat/test/permissionFixtures";
import { ChatSearchService } from "../chatSearch";
import { DeviceIdentityService } from "../deviceIdentity";
import { signHubRequest } from "../hubAuth";
import { ServerChatLink } from "../serverChatLink";
import { StorageService } from "../storage";
import { callTaskTool } from "../taskTools";


/**
 * Tasks on the User's server: a real server, the computer and a cloud
 * machine each with its own database and link. Members' tool calls go
 * through the same function the App MCP tools use; the User's requests
 * through the computer's link, as her windows send them.
 */

export const permissions = normalizeChatAgentPermissions(defaultChatAgentPermissions());
export const main: ChatParticipant = { id: "00000000-0000-4000-8000-000000000001", handle: "main", roleConfigId: "generic-participant", kind: "claude-code", permissions };
export const taylor: ChatParticipant = { id: "11111111-1111-4111-8111-111111111111", handle: "taylor", roleConfigId: "software-engineer", kind: "claude-code", permissions };
export const drew: ChatParticipant = { id: "22222222-2222-4222-8222-222222222222", handle: "drew", roleConfigId: "software-engineer", kind: "codex-cli", homeMachineId: "box", permissions };

export const CHAT_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
export const CHAT_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
export const CHAT_C = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
export const CHAT_D = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
export const PROJECT = "/work/accord";

export function trace(device: string, event: string, payload: Record<string, unknown>): void {
  if (process.env.ACCORD_TEST_TRACE) process.stderr.write(`${device} ${event} ${JSON.stringify(payload).slice(0, 300)}\n`);
}

/** What a member's CLI does in its turn, given its prompt; without one, no turn of the test runs. */
export type MemberRun = (participant: ParticipantConfig, prompt: string, signal: AbortSignal | undefined) => Promise<string>;

export function chatService(storage: StorageService, device: string, run?: MemberRun): ChatService {
  const publicSettings = () => ({
    chatRoleConfigs: [MAIN_SESSION_ROLE, ...(run ? [GENERIC_ROLE] : [])], chatParticipantConfigs: [], providers: [{ kind: "claude-code", enabled: true }, { kind: "codex-cli", enabled: true }],
    ...(run ? { chatPromptContext: DEFAULT_CHAT_PROMPT_CONTEXT, cliAgentRunTimeoutMs: 60_000 } : {})
  });
  const settings = {
    async getPublicSettings() { return publicSettings(); },
    ...(run ? {
      async ensureAssistantProviderDefault() { return publicSettings(); }, async ensureGenericChatParticipantSeeds() { return publicSettings(); },
      async recordSuccessfulChatProvider() {}, async listMachines() { return []; }, async getChatParticipantRequestMaxDepth() { return 8; },
      async getChatParticipantRequestPromptMaxChars() { return 100_000; }
    } : {})
  };
  const cliRunner = { async detectAgents() { return []; }, async contextUsageForSession() { return undefined; }, async closeConversationSessions() { return undefined; },
    ...(run ? { async run(participant: ParticipantConfig, prompt: string, _path: unknown, _diff: unknown, _kind: unknown, signal: AbortSignal | undefined, options: { onPromptSent?: () => void }) {
      // As the CLIs' runner: it says when the CLI has the prompt, and a turn that fails is a result that says so, never a throw.
      options.onPromptSent?.();
      return run(participant, prompt, signal).then(
        (content) => ({ participant, ok: true, content, durationMs: 1 }),
        (error: Error) => ({ participant, ok: false, content: "", error: error.message, durationMs: 1 }));
    } } : {}) };
  const chat = new ChatService(storage as never, settings as never, cliRunner as never, { async write(event: string, payload: Record<string, unknown>) { trace(device, event, payload); } } as never);
  (chatParts(chat).chatHistory as unknown as { ensureHistoryFiles: () => Promise<string> }).ensureHistoryFiles = async () => tmpdir();
  return chat;
}

export function chat(id: string, repoPath: string | undefined, participants: ChatParticipant[], title: string): Conversation {
  const at = "2026-12-02T08:00:00.000Z";
  return {
    id, title, kind: "chat", createdAt: at, updatedAt: at, findings: [], ...(repoPath ? { repoPath } : {}),
    messages: [{ id: `${id}-start`, role: "system", content: "Chat started.", createdAt: at, status: "done" }],
    metadata: { participants, participantSessions: [], running: false, warnings: [] }
  } as Conversation;
}

export const save = (service: ChatService, conversation: Conversation) => (chatParts(service).store as unknown as { saveConversation(c: Conversation): Promise<void> }).saveConversation(conversation);

export async function until<T>(read: () => Promise<T>, done: (value: T) => boolean, ms = 15_000): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await read();
    if (done(value)) return value;
    if (Date.now() > deadline) throw new Error(`Timed out; last: ${String(JSON.stringify(value)).slice(0, 3_000)}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

export function ok<T>(result: unknown): T {
  const answer = result as TaskResult<T>;
  assert.ok(answer.ok, `expected success: ${JSON.stringify(answer)}`);
  return answer.value;
}

export function refused(result: unknown, code: string): { message: string; current?: unknown } {
  const answer = result as TaskResult<unknown>;
  assert.equal(answer.ok, false, `expected refusal ${code}: ${JSON.stringify(answer)}`);
  assert.equal((answer as { error: { code: string } }).error.code, code, JSON.stringify(answer));
  return (answer as { error: { message: string; current?: unknown } }).error;
}

export async function setup(t: test.TestContext, run?: MemberRun) {
  const dir = await mkdtemp(path.join(tmpdir(), "accord-tasks-"));
  const desktopStorage = new StorageService({ dbPath: path.join(dir, "desktop.sqlite3") });
  const desktopEvents = new DeviceIdentityService(desktopStorage);
  const desktopIdentity = await desktopEvents.getOrCreateDeviceIdentity();
  const machineStorage = new StorageService({ dbPath: path.join(dir, "machine.sqlite3") });
  const machineEvents = new DeviceIdentityService(machineStorage);
  const machineIdentity = await machineEvents.getOrCreateDeviceIdentity();
  const hubStorage = new StorageService({ dbPath: path.join(dir, "hub.sqlite3") });
  await hubStorage.init();
  await hubStorage.hub().setOwner({ deviceId: desktopIdentity.originId, publicKeyDerBase64: desktopIdentity.publicKeyDerBase64, name: "Desktop", addedAt: new Date().toISOString() });
  await hubStorage.hub().replaceRoster([{ deviceId: machineIdentity.originId, publicKeyDerBase64: machineIdentity.publicKeyDerBase64, role: "machine", name: "Box",
    machineId: "box", addedAt: "" }], new Date().toISOString());
  const clock = { now: new Date("2026-12-02T09:00:00.000Z") };
  const ops = new HubOps(hubStorage, (event, payload) => trace("hub", event, payload));
  const tasks = new HubTasks(hubStorage, (event, payload) => trace("hub", event, payload), () => clock.now);
  tasks.followChats(ops);
  tasks.useNotices(ops);
  tasks.useCards(ops);
  const crossChat = new HubCrossChat(hubStorage, ops, (event, payload) => trace("hub", event, payload), () => clock.now);
  const server = new HubServer({ hubId: "hub-test", version: "test", storage: hubStorage, search: new ChatSearchService(hubStorage), vapidPublicKey: "BPUB", ops, tasks, crossChat });
  // The live links are the programs' own (hub/main.ts, machine/main.ts), not these.
  const connected = new Set([desktopIdentity.originId, machineIdentity.originId]);
  crossChat.useConnected(() => connected);
  const http = await server.listenHttp(0, "127.0.0.1");
  const hubUrl = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;

  const desktopChat = chatService(desktopStorage, "desktop", run);
  const machineChat = chatService(machineStorage, "machine", run);
  machineChat.setHostMachineId("box");
  const chats = [
    chat(CHAT_A, PROJECT, [main, taylor, drew], "Tasks and board"),
    chat(CHAT_B, PROJECT, [main, taylor], "Other chat, same project"),
    chat(CHAT_C, "/work/other", [taylor], "Another project"),
    chat(CHAT_D, undefined, [taylor], "No project")
  ];
  for (const conversation of chats) await save(desktopChat, conversation);

  const desktopLink = new ServerChatLink({
    storage: desktopStorage, chat: desktopChat, identity: () => desktopEvents.getOrCreateDeviceIdentity(),
    hubConfig: async () => ({ url: hubUrl }), machineNames: async () => [{ id: "box", name: "Box" }],
    movesChats: true, log: (event, payload) => trace("desktop", event, payload)
  });
  const machineLink = new ServerChatLink({
    storage: machineStorage, chat: machineChat, identity: () => machineEvents.getOrCreateDeviceIdentity(),
    hubConfig: async () => ({ url: hubUrl }), machineNames: async () => [],
    movesChats: false, log: (event, payload) => trace("machine", event, payload)
  });
  t.after(async () => {
    await machineLink.stop();
    await desktopLink.stop();
    await server.close();
    await Promise.all([desktopChat.settleChatSaves(), machineChat.settleChatSaves()]);
    await new Promise((resolve) => setTimeout(resolve, 200));
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  const page = async (conversationId: string): Promise<HubChatPage> => {
    const pathWithQuery = `/v3/chat?conversationId=${conversationId}`;
    const response = await fetch(`${hubUrl}${pathWithQuery}`, { headers: { authorization: signHubRequest(desktopIdentity, { method: "GET", pathWithQuery, body: "" }) } });
    return await response.json() as HubChatPage;
  };
  await desktopLink.start();
  for (const conversation of chats) await until(() => page(conversation.id), (current) => Boolean(current.messages?.length));
  await machineLink.start();
  desktopChat.crossChat.setAccess(() => desktopLink);
  desktopChat.tasks.setAccess(() => desktopLink);
  machineChat.crossChat.setAccess(() => machineLink);
  await until(async () => (await machineLink.status())?.ready, (ready) => ready === true);

  /** One member's tool call, from the device it runs on (or another, to test refusals). */
  const tool = (device: "desktop" | "machine", conversationId: string, member: ChatParticipant, name: string, args: Record<string, unknown> = {}) =>
    callTaskTool(device === "desktop" ? desktopLink : machineLink, { conversationId, participantId: member.id }, name, args);
  /** The same call from a program from before cards that block a task. */
  const oldTool: typeof tool = (device, conversationId, member, name, args = {}) => callTaskTool(
    { tasks: ({ blocksWithCards: _new, ...request }: Record<string, unknown>) => (device === "desktop" ? desktopLink : machineLink).tasks(request as never) } as never,
    { conversationId, participantId: member.id }, name, args);
  /** The User's computer as the server knows it (a request of hers made
   *  without the link, to a HubTasks of its own: the server after a restart). */
  const owner = { deviceId: desktopIdentity.originId, publicKeyDerBase64: desktopIdentity.publicKeyDerBase64, role: "owner" as const, name: "Desktop", addedAt: "" };
  /** The server's database, for a row stored by an earlier version. */
  const hubDb = path.join(dir, "hub.sqlite3");
  return { clock, tasks, desktopLink, machineLink, connected, machineDeviceId: machineIdentity.originId, tool, oldTool, hubUrl, desktopChat, machineChat, machineStorage, page, hubStorage, hubDb, ops, owner };
}

type NoticeOf<T> = ChatMessage & { metadata: ChatMessageMetadata & { taskNotice: T } };

/** The notices of comments and moves a chat holds on the server, for one member. */
export async function notices(page: (conversationId: string) => Promise<HubChatPage>, conversationId: string, participantId: string) {
  const messages = (await page(conversationId)).messages ?? [];
  return messages.filter((message): message is NoticeOf<TaskNotice> => message.metadata?.taskNotice?.participantId === participantId && !taskCardNoticeOf(message));
}

/** The notices about cards that block tasks, likewise. */
export async function cardNotices(page: (conversationId: string) => Promise<HubChatPage>, conversationId: string, participantId: string) {
  const messages = (await page(conversationId)).messages ?? [];
  return messages.filter((message): message is NoticeOf<TaskCardNotice> => taskCardNoticeOf(message)?.participantId === participantId);
}
