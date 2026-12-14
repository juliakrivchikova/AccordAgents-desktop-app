import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { applyConversationUpdate, messagePageAfterUpdate } from "../../shared/conversationUpdates";
import { tmpdir } from "node:os";
import path from "node:path";
import { registerConversationsIpc } from "../desktopApp/ipc/conversationsIpc";
import { FailedChatSaves } from "./chat/store/failedChatSaves";
import { ChatWindowUpdates } from "../desktopApp/chatWindowUpdates";
import { StorageService } from "./storage";
import { storageParts } from "./storage/test/storageParts";
import { resolveSqliteExecutable } from "./sqliteCli";
import { ChatService } from "./chat";
import { chatParts } from "./chat/test/chatParts";
import type { SnapshotMessageRow } from "./chatSnapshotDelta";
import type {
  AppBridge, AgentContextUsage,
  ChatParticipant,
  ChatRoleConfig,
  Conversation,
  ConversationSummary,
  ConversationOpenResult,
  ConversationUpdate,
  RemoteSessionCleanupTombstone
} from "../../shared/types";

const NOW = "2026-05-19T12:00:00.000Z";
const ROLE: ChatRoleConfig = {
  id: "engineer",
  label: "Engineer",
  instructions: "Answer directly.",
  version: 1,
  appToolCapabilities: [],
  updatedAt: NOW
};

function cloneConversation(conversation: Conversation): Conversation {
  return JSON.parse(JSON.stringify(conversation)) as Conversation;
}

function chatConversation(patch: Partial<Conversation> = {}): Conversation {
  const participant: ChatParticipant = { id: "participant-1", handle: "drew", roleConfigId: ROLE.id, kind: "codex-cli" };
  return {
    id: "conversation-1",
    title: "Test chat",
    kind: "chat",
    createdAt: NOW,
    updatedAt: NOW,
    repoPath: "/repo",
    messages: [
      { id: "message-1", role: "system", content: "Chat started.", createdAt: NOW, status: "done" },
      { id: "message-2", role: "user", content: "Hello", createdAt: NOW, status: "done" }
    ],
    findings: [],
    metadata: { participants: [participant], participantSessions: [] },
    ...patch
  };
}

/** In-memory storage that reports save tokens like the real one, so the
 *  in-memory refresh path is exercised; `owned` simulates a foreign write. */
function testService(conversationList: Conversation[], db?: StorageService): {
  service: ChatService;
  storage: { owned: boolean; reads: string[]; tokens: string[]; ownershipChecks: Array<{ conversationId: string; token: string }> };
  updates: ConversationUpdate[];
} {
  const conversations = new Map(conversationList.map((conversation) => [conversation.id, cloneConversation(conversation)]));
  const updates: ConversationUpdate[] = [];
  const state = { owned: true, reads: [] as string[], tokens: [] as string[], ownershipChecks: [] as Array<{ conversationId: string; token: string }> };
  const storage = {
    async listConversations(): Promise<ConversationSummary[]> {
      return Array.from(conversations.values()).map((conversation) => ({
        id: conversation.id,
        title: conversation.title,
        kind: conversation.kind,
        createdAt: conversation.createdAt,
        updatedAt: conversation.updatedAt,
        repoPath: conversation.repoPath,
        running: Boolean(conversation.metadata.running)
      }));
    },
    async getConversation(id: string): Promise<Conversation | undefined> {
      state.reads.push(id);
      const conversation = conversations.get(id);
      return conversation ? cloneConversation(conversation) : undefined;
    },
    async saveConversation(conversation: Conversation): Promise<string> {
      conversations.set(conversation.id, cloneConversation(conversation));
      const token = `token-${state.tokens.length + 1}`;
      state.tokens.push(token);
      return token;
    },
    async conversationSaveToken(): Promise<string> {
      return state.tokens.at(-1) ?? "";
    },
    async isConversationSaveOwned(conversationId: string, token: string): Promise<boolean> {
      state.ownershipChecks.push({ conversationId, token });
      return state.owned && token === state.tokens[state.tokens.length - 1];
    },
    async deleteConversation(id: string): Promise<boolean> {
      return conversations.delete(id);
    }
  };
  const settings = {
    async getPublicSettings(): Promise<{ chatRoleConfigs: ChatRoleConfig[]; chatParticipantConfigs: [] }> {
      return { chatRoleConfigs: [ROLE], chatParticipantConfigs: [] };
    },
    async removeRemoteSessionCleanupTombstone(): Promise<void> {
      return undefined;
    }
  };
  const cliRunner = {
    async detectAgents(): Promise<[]> {
      return [];
    },
    async contextUsageForSession(): Promise<AgentContextUsage | undefined> {
      return undefined;
    }
  };
  const debugLogs = {
    async write(): Promise<void> {
      return undefined;
    }
  };
  const service = new ChatService(
    db ?? storage as never,
    settings as never,
    cliRunner as never,
    debugLogs as never,
    undefined,
    (_conversation, update) => updates.push(update)
  );
  (chatParts(service).chatHistory as unknown as { ensureHistoryFiles(conversation: Conversation): Promise<string> }).ensureHistoryFiles = async () => "/mock/history";
  return { service, storage: state, updates };
}

test("a mutation after this process's own save merges from memory and only re-reads storage after a foreign write", async () => {
  const conversation = chatConversation();
  const { service, storage, updates } = testService([conversation]);
  // renameConversation saves through the direct path, which remembers the snapshot with its token.
  const renamed = await service.renameConversation({ conversationId: conversation.id, title: "Renamed" });
  assert.ok(renamed);
  assert.equal(storage.tokens.length, 1);
  assert.equal(updates.at(-1)?.title, "Renamed");
  assert.equal(updates.at(-1)?.messageDelta, undefined, "the first emission for a chat is a full update");

  storage.reads.length = 0;
  // hydrateContextUsage runs withChatMutation -> refreshStoredChatState.
  const hydrated = await service.hydrateContextUsage(cloneConversation(renamed));
  assert.deepEqual(storage.reads, [], "the row still carries our token, so nothing is re-read");
  assert.deepEqual(storage.ownershipChecks.at(-1), { conversationId: conversation.id, token: "token-1" });
  assert.equal(hydrated.title, "Renamed");
  assert.deepEqual(hydrated.messages.map((message) => message.id), ["message-1", "message-2"]);

  storage.owned = false;
  await service.hydrateContextUsage(cloneConversation(renamed));
  assert.deepEqual(storage.reads, [conversation.id], "a foreign write falls back to reading storage");
});

test("messages adopted from the shared saved snapshot are copies, and the next update is a delta", async () => {
  const conversation = chatConversation();
  const { service, updates } = testService([conversation]);
  const renamed = await service.renameConversation({ conversationId: conversation.id, title: "Renamed" });
  assert.ok(renamed);
  // A live conversation that lacks message-2 adopts it from the saved snapshot during refresh.
  const live = cloneConversation(renamed);
  live.messages = live.messages.slice(0, 1);
  const refreshed = await service.hydrateContextUsage(live);
  const adopted = refreshed.messages.find((message) => message.id === "message-2");
  assert.ok(adopted);
  const internal = chatParts(service).store as unknown as { lastSavedSnapshots: Map<string, { snapshot: Conversation; token: string }> };
  const saved = internal.lastSavedSnapshots.get(conversation.id)?.snapshot;
  assert.ok(saved);
  assert.notEqual(adopted, saved.messages[1], "the live conversation must not hold the snapshot's object");
  adopted.content = "edited in place";
  assert.equal(saved.messages[1].content, "Hello", "in-place edits of the live conversation stay out of the saved snapshot");

  const renamedAgain = await service.renameConversation({ conversationId: conversation.id, title: "Renamed twice" });
  assert.ok(renamedAgain);
  const latest = updates.at(-1);
  assert.ok(latest?.messageDelta, "a later emission for the same chat is a delta");
  assert.equal(latest.messageDelta.totalMessages, 2);
  assert.equal(latest.title, "Renamed twice");
});

test("the first edit after opening a legacy chat with no save token also emits a delta", async () => {
  const conversation = chatConversation();
  const { service, updates } = testService([conversation]);
  service.noteOpened(conversation.id);
  await service.renameConversation({ conversationId: conversation.id, title: "Renamed" });
  assert.equal(updates.at(-1)?.messageDelta?.totalMessages, conversation.messages.length);
});

test("cache pressure never turns a failed durable acknowledgement into success", () => {
  const failed = new FailedChatSaves(2);
  try {
    for (const id of ["a", "b", "c", "d"]) failed.add(id);
    for (const id of ["a", "b", "c", "d"]) assert.ok(failed.has(id));
    failed.delete("b");
    assert.ok(!failed.has("b"));
    assert.ok(failed.has("a"));
  } finally { for (const id of ["a", "b", "c", "d"]) failed.delete(id); }
});

test("open retries an optimistic save once under its original token and can always read durable history", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "chat-open-failure-"));
  const db = new StorageService({ dbPath: path.join(dir, "test.sqlite3"), sqliteExecutable: resolveSqliteExecutable({ appPath: process.cwd() }) });
  try {
    const { service } = testService([], db);
    const store = chatParts(service).store;
    const chat = chatConversation();
    const images = ["kept", "removed"].map((id) => ({
      id, filename: id + ".png", mimeType: "image/png" as const, sizeBytes: 68, width: 1, height: 1,
      storageKey: "attachments/" + id + ".png", createdAt: NOW
    }));
    chat.messages[0].metadata = { imageAttachments: images };
    await store.saveConversation(chat);
    const handlers = new Map<string, (...args: unknown[]) => Promise<unknown>>();
    registerConversationsIpc({
      storageService: db, chatWindowUpdates: new ChatWindowUpdates(),
      chatService: Object.assign(Object.create(service), { backfillSessionsTaskTitles: async () => {}, maintainOpened: async () => {} })
    } as never, { handle: (name: string, handler: never) => handlers.set(name, handler), on() {} } as never);
    const open = (id = chat.id) => handlers.get("conversations:open")!({}, id, 80, true) as Promise<ConversationOpenResult>;
    const sql = storageParts(db).sqlite;
    const fail = () => sql.runSql("create trigger fail_chat before update on conversations begin select raise(abort, 'write failed'); end;");
    const allow = () => sql.runSql("drop trigger fail_chat;");
    await fail();
    chat.title = "optimistic";
    chat.messages[0].metadata = { imageAttachments: [images[0]] };
    store.queueSnapshot(chat);
    assert.equal(await service.waitForConversationSave(chat.id), false);
    assert.equal((await open()).conversation.title, "Test chat");
    const repaired = await handlers.get("conversations:resync-update")!({}, chat.id) as Conversation;
    assert.equal(repaired.title, "Test chat");
    assert.equal(await service.waitForConversationSave(chat.id), false);
    assert.equal((await service.storedAttachment({ conversationId: chat.id, attachmentId: "kept" })).id, "kept");
    assert.equal((await service.storedAttachment({ conversationId: chat.id, attachmentId: "removed" })).id, "removed", "a failed deletion left this attachment durable");
    await allow();
    assert.equal((await open()).conversation.title, "Test chat", "a failed retry is consumed");

    await fail();
    store.queueSnapshot(chat);
    assert.equal(await service.waitForConversationSave(chat.id), false);
    await allow();
    const reopened = await Promise.all([open(), open()]);
    assert.ok(reopened.every(result => result.conversation.title === "optimistic"));
    await assert.rejects(service.storedAttachment({ conversationId: chat.id, attachmentId: "removed" }));
    assert.equal(await service.waitForConversationSave(chat.id), true);

    await fail();
    chat.title = "superseded";
    store.queueSnapshot(chat);
    assert.equal(await service.waitForConversationSave(chat.id), false);
    await allow();
    await db.saveConversation({ ...chat, title: "remote" });
    assert.equal((await open()).conversation.title, "remote");
    assert.equal(await service.waitForConversationSave(chat.id), false);

    const unopened = { ...chat, id: "another-chat", title: "before" };
    await db.saveConversation(unopened);
    await fail();
    store.queueSnapshot({ ...unopened, title: "first local change" });
    assert.equal(await service.waitForConversationSave(unopened.id), false);
    await allow();
    assert.equal((await open(unopened.id)).conversation.title, "first local change");
    assert.equal(await service.waitForConversationSave(unopened.id), true);
    const history = { ...chat, id: "deep", messages: Array.from({ length: 310 }, (_, i) => ({ ...chat.messages[0], id: String(i), content: "revision " + i })) };
    await db.saveConversation(history);
    const window = await handlers.get("conversations:resync-update")!({}, history.id, [history.messages.slice(-245).map(row => row.id)]) as ConversationUpdate;
    assert.deepEqual(window.messages.map(row => row.id), history.messages.slice(-245).map(row => row.id));
    assert.deepEqual(window.windowReset, { totalMessages: 310, oldestSequence: 65, newestSequence: 309, hasMoreBefore: true });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("the chat store keeps each message's hash and size, not its JSON; saves that rewrite those rows write the same text, and the deltas are unchanged", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "chat-kept-rows-"));
  const dbPath = path.join(dir, "test.sqlite3");
  const sqliteExecutable = resolveSqliteExecutable({ appPath: process.cwd() });
  const db = new StorageService({ dbPath, sqliteExecutable });
  try {
    const { service, updates } = testService([], db);
    const store = chatParts(service).store;
    const sql = storageParts(db).sqlite;
    const chat = chatConversation();
    chat.messages.push(
      { id: "message-3", role: "user", content: "emoji 😀 漢字, line\u2028separator, \"quoted\" back\\slash, lone \ud800", createdAt: NOW, status: "done" },
      { id: "message-4", role: "user", content: "four", createdAt: NOW, status: "done" }
    );
    const sha1 = (text: string) => createHash("sha1").update(text).digest("hex");
    const assertSaved = async (label: string) => {
      assert.equal(await service.waitForConversationSave(chat.id), true, label);
      const kept: SnapshotMessageRow[] = store.snapshotRowStates.get(chat.id) ?? [];
      assert.ok(kept.every((row) => !("json" in row)), `${label}: no JSON kept`);
      const stored = await sql.queryJson(`select message_id as messageId, payload_json as payload from conversation_messages
        where conversation_id = '${chat.id}' order by sequence;`) as Array<{ messageId: string; payload: string }>;
      assert.deepEqual(stored.map((row) => row.messageId), chat.messages.map((item) => item.id), label);
      for (const [index, row] of stored.entries()) {
        assert.equal(row.payload, JSON.stringify(chat.messages[index]), `${label}: ${row.messageId}`);
        assert.equal(sha1(row.payload), kept[index].hash, `${label}: ${row.messageId} hash`);
        assert.equal(Buffer.byteLength(row.payload), kept[index].bytes, `${label}: ${row.messageId} size`);
      }
      return kept;
    };
    await store.saveConversation(chat);
    await assertSaved("first save");

    chat.messages.push({ id: "message-5", role: "user", content: "appended ✓", createdAt: NOW, status: "done" });
    store.queueSnapshot(chat);
    let kept = await assertSaved("append");
    assert.deepEqual(updates.at(-1)?.messageDelta?.changedIds, ["message-5"]);
    assert.deepEqual(updates.at(-1)?.messageDelta?.rowHashes, Object.fromEntries(kept.map((row) => [row.id, row.hash])));

    chat.messages = [chat.messages[0], chat.messages[4], ...chat.messages.slice(1, 4)];
    store.queueSnapshot(chat);
    kept = await assertSaved("reorder");
    assert.deepEqual(updates.at(-1)?.messageDelta?.changedIds, [], "a move changes no message");
    assert.deepEqual(updates.at(-1)?.messages.map((item) => item.id), chat.messages.map((item) => item.id));
    assert.deepEqual(updates.at(-1)?.messageDelta?.rowHashes, Object.fromEntries(kept.map((row) => [row.id, row.hash])));

    chat.messages = chat.messages.filter((item) => item.id !== "message-3");
    store.queueSnapshot(chat);
    await assertSaved("removal");
    assert.deepEqual(updates.at(-1)?.messageDelta?.removedIds, ["message-3"]);

    chat.messages = chat.messages.map((item) => item.id === "message-2" ? { ...item, content: "edited 🚀" } : item);
    store.queueSnapshot(chat);
    await assertSaved("edit");
    assert.deepEqual(updates.at(-1)?.messageDelta?.changedIds, ["message-2"]);

    // A write that failed is retried under its token: this process no longer
    // knows what the rows hold, so every row, none with JSON, is written.
    await sql.runSql("create trigger fail_chat before update on conversations begin select raise(abort, 'write failed'); end;");
    chat.title = "Retried";
    store.queueSnapshot(chat);
    assert.equal(await service.waitForConversationSave(chat.id), false);
    await sql.runSql("drop trigger fail_chat;");
    await store.settleForRead(chat.id);
    await assertSaved("a retried write");
    assert.equal((await db.getConversation(chat.id))?.title, "Retried");

    await sql.runSql(`update conversations set save_token = 'another-instance' where id = '${chat.id}';`);
    chat.title = "After another writer";
    store.queueSnapshot(chat);
    await assertSaved("token changed: a full rewrite of rows kept without JSON");
    assert.deepEqual(updates.at(-1)?.messageDelta?.changedIds, []);

    const restarted = new StorageService({ dbPath, sqliteExecutable });
    const reread = await restarted.getConversation(chat.id);
    assert.equal(reread?.title, "After another writer");
    assert.deepEqual(reread?.messages, cloneConversation(chat).messages, "read back the same after a restart");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

for (const duringRepair of [true, false]) {
  test(duringRepair ? "repair retries a window expanded by concurrent pagination" : "repair reads a sparse search page and excludes a lookup-only probe", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "chat-gap-"));
    const db = new StorageService({ dbPath: path.join(dir, "test.sqlite3"), sqliteExecutable: resolveSqliteExecutable({ appPath: process.cwd() }) });
    try {
      const chat = chatConversation({ messages: Array.from({ length: 3517 }, (_, i) =>
        ({ id: String(i), role: "user", content: "body " + i, createdAt: new Date(i).toISOString() })) });
      await db.saveConversation(chat);
      const { service } = testService([], db);
      const handlers = new Map<string, (...args: unknown[]) => Promise<unknown>>();
      registerConversationsIpc({ storageService: db, chatWindowUpdates: new ChatWindowUpdates(),
        chatService: Object.assign(Object.create(service), { backfillSessionsTaskTitles: async () => {}, maintainOpened: async () => {} })
      } as never, { handle: (name: string, handler: never) => handlers.set(name, handler), on() {} } as never);
      let release!: () => void, started!: () => void;
      const wait = new Promise<void>(resolve => { release = resolve; });
      const held = new Promise<void>(resolve => { started = resolve; });
      const ipc = Object.assign(new EventEmitter(), { send() {}, async invoke(channel: string, ...args: unknown[]) {
        const result = await handlers.get(channel)!({}, ...args);
        if (channel === "conversations:resync-update") { started(); await wait; }
        return result;
      } });
      let bridge!: AppBridge;
      runInNewContext(readFileSync(require.resolve("../../preload/index"), "utf8"), {
        exports: {}, process: { argv: [] }, console, require: () => ({ ipcRenderer: ipc,
          contextBridge: { exposeInMainWorld(_name: string, value: AppBridge) { bridge = value; } } })
      });
      const opened = (await bridge.openConversation(chat.id, 80, true))!;
      const reset = new Promise<ConversationUpdate>(resolve => { bridge.onConversationUpdated(resolve); });
      const gap = () => ipc.emit("conversations:updated", {}, { id: chat.id, windowRevision: opened.revision,
        previousRevision: 10, update: { ...opened.conversation, revision: 11 } });
      if (duringRepair) { gap(); await held; }
      else await bridge.listConversationMessages({ conversationId: chat.id, aroundMessageId: "1234", limit: 1 });
      const page = await bridge.listConversationMessages({ conversationId: chat.id,
        ...(duringRepair ? { beforeSequence: 3437 } : { aroundMessageId: "79" }), limit: 80 });
      const installed = { ...opened.conversation, messages: [...page.messages, ...opened.conversation.messages] };
      bridge.acknowledgeConversationPage?.(chat.id, page.messages.map(row => row.id), page.nextMessageId ?? null);
      if (!duringRepair) gap();
      release();
      const applied = applyConversationUpdate(installed, await reset);
      assert.deepEqual(applied.conversation.messages.map(row => row.id), installed.messages.map(row => row.id));
      assert.equal(messagePageAfterUpdate(opened.messagePage, applied).oldestSequence, duringRepair ? 3357 : 0);
      assert.equal(applied.totalMessages, 3517);

      if (!duringRepair) {
        // The normal delta reducer can also insert a changed row in the
        // unpaged gap between the search result and the tail.
        const single = { ...chat, revision: 12, messages: [chat.messages[1234], ...chat.messages.slice(-80)],
          messageDelta: { totalMessages: 3517, tailCount: 80, removedIds: [] } };
        const inserted = applyConversationUpdate(applied.conversation, single);
        const merged = inserted.conversation;
        ipc.emit("conversations:updated", {}, single);
        bridge.acknowledgeConversationPage?.(chat.id, inserted.insertedHistoryIds!);
        assert.equal(merged.messages.length, 161);
        const afterInsert = new Promise<ConversationUpdate>(resolve => { bridge.onConversationUpdated(resolve); });
        ipc.emit("conversations:updated", {}, { id: chat.id, windowRevision: opened.revision,
          previousRevision: 15, update: { ...opened.conversation, revision: 16 } });
        assert.deepEqual((await afterInsert).messages.map(row => row.id), merged.messages.map(row => row.id));
        // Two adjacent edited rows, then one unviewed row, beyond both SQL
        // batch limits. Pagination ranges and isolated edits still form one union.
        const edited = chat.messages.slice(400, 900).filter((_, i) => i % 3 !== 2);
        const bulk = await db.openConversation(chat.id, 80, {
          repairRanges: [opened.conversation.messages.map(row => row.id), page.messages.map(row => row.id)],
          isolatedIds: [...edited, page.messages[0]].map(row => row.id)
        });
        assert.deepEqual(bulk!.conversation.messages.map(row => row.id), [...page.messages, ...edited, ...opened.conversation.messages].map(row => row.id));

        // After a rewrite none of the original anchors survive. A newly
        // installed page ending at the latest row must extend with the tail.
        const replacement = { ...chat, messages: chat.messages.slice(0, 300).map(row => ({ ...row, id: "new-" + row.id })) };
        await db.saveConversation({ ...replacement, messages: replacement.messages.slice(0, 200) });
        const recent = await bridge.listConversationMessages({ conversationId: chat.id, aroundMessageId: "new-199", limit: 80 });
        assert.equal(recent.nextMessageId, undefined);
        bridge.acknowledgeConversationPage?.(chat.id, recent.messages.map(row => row.id), recent.nextMessageId ?? null);
        await db.saveConversation(replacement);
        const repaired = new Promise<ConversationUpdate>(resolve => { bridge.onConversationUpdated(resolve); });
        ipc.emit("conversations:updated", {}, { id: chat.id, windowRevision: opened.revision,
          previousRevision: 20, update: { ...opened.conversation, revision: 21 } });
        assert.deepEqual((await repaired).messages.map(row => row.id), replacement.messages.slice(120).map(row => row.id));
        // The middle acquired during the reset is visible history too. If the
        // earlier anchors disappear, a later reset must still start there.
        const remaining = { ...replacement, messages: replacement.messages.filter((_, i) => i < 120 || i >= 200) };
        await db.saveConversation(remaining);
        const second = new Promise<ConversationUpdate>(resolve => { bridge.onConversationUpdated(resolve); });
        ipc.emit("conversations:updated", {}, { id: chat.id, windowRevision: opened.revision,
          previousRevision: 30, update: { ...opened.conversation, revision: 31 } });
        assert.deepEqual((await second).messages.map(row => row.id), replacement.messages.slice(200).map(row => row.id));
      }
    } finally { await rm(dir, { recursive: true, force: true }); }
  });
}
