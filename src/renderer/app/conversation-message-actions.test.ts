import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import type { ChatMessage, Conversation, ConversationMessagePageInfo, ConversationMessagePageRequest } from "../../shared/types";
import { ConversationReads } from "../../main/services/storage/conversations/conversationReads";
import { Sqlite } from "../../main/services/storage/database/sqlite";
import { sqlString } from "../../main/services/storage/database/sqlText";
import { resolveSqliteExecutable } from "../../main/services/sqliteCli";
import { CONVERSATION_MESSAGE_PAGE_SIZE } from "../lib/conversation-message-pages";
import type { AppState } from "./app-state";
import { createMessageActions } from "./conversation-message-actions";

// The storage's own history read over a SQLite file holding a chat's messages
// (the storage service itself also brings the server's client, which this
// bundle cannot load).
async function historyStore(directory: string, chatId: string, messages: ChatMessage[]): Promise<ConversationReads> {
  const schema = { init: async () => undefined };
  const sqlite = new Sqlite({ schema } as never, {
    dbPath: path.join(directory, "accordagents.sqlite3"),
    sqliteExecutable: resolveSqliteExecutable({ appPath: process.cwd() })
  });
  await sqlite.runSql(`
    create table conversation_messages (
      conversation_id text not null, sequence integer not null, message_id text not null,
      created_at text not null, payload_json text not null,
      primary key (conversation_id, sequence), unique (conversation_id, message_id)
    );
    ${messages.map((message, sequence) => `insert into conversation_messages values (${sqlString(chatId)}, ${sequence}, ${sqlString(message.id)}, ${sqlString(message.createdAt)}, ${sqlString(JSON.stringify(message))});`).join("\n")}
  `);
  return new ConversationReads({ schema, sqlite } as never);
}

test("a jump to a far message reads whole pages of heavy history, as many requests as before pages were capped by bytes", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "accordagents-far-jump-"));
  // Replies with long tool output: a page capped by bytes holds about ten.
  const heavy = "tool output line\n".repeat(1_500);
  const messages = Array.from({ length: 250 }, (_, index) => ({
    id: `m${index}`,
    role: "participant",
    participantId: "participant-codex",
    participantLabel: "@codex",
    status: "done",
    content: heavy,
    createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, index)).toISOString(),
    metadata: {}
  })) as ChatMessage[];
  try {
    const store = await historyStore(directory, "chat", messages);
    // The chat opened with its newest page.
    const opened = messages.length - CONVERSATION_MESSAGE_PAGE_SIZE;
    let conversation = { id: "chat", kind: "chat", title: "chat", messages: messages.slice(opened), findings: [], metadata: {} } as unknown as Conversation;
    let messagePage: ConversationMessagePageInfo | undefined = {
      oldestSequence: opened, newestSequence: messages.length - 1, hasMoreBefore: true, totalMessages: messages.length
    };
    let error: string | undefined;
    const requests: ConversationMessagePageRequest[] = [];
    const acknowledged: string[][] = [];
    window.consensus = {
      listConversationMessages: (request: ConversationMessagePageRequest) => {
        requests.push(request);
        return store.listConversationMessages({ ...request, includeNextMessageId: true });
      },
      acknowledgeConversationPage: (_id: string, ids: string[], next: string | null) => {
        assert.equal(next, messages[opened].id);
        assert.ok(ids.every(id => conversation.messages.some(row => row.id === id)));
        acknowledged.push(ids);
      }
    } as unknown as typeof window.consensus;
    const state = {
      get conversation() { return conversation; },
      get messagePage() { return messagePage; },
      olderMessagesLoading: false,
      openConversationRequestRef: { current: 1 },
      openConversationTargetRef: { current: "chat" },
      setOlderMessagesLoading: () => undefined,
      setError: (next: string | undefined) => { error = next; },
      setConversation: (update: (current: Conversation) => Conversation) => { conversation = update(conversation); },
      setMessagePage: (update: (current: typeof messagePage) => typeof messagePage) => { messagePage = update(messagePage); }
    } as unknown as AppState;
    const actions = createMessageActions(state, { openConversationForSelection: async () => undefined });

    assert.equal(await actions.loadConversationMessagePageForMessage("m5"), true);
    assert.equal(error, undefined);
    // One request finds the target; the 170 messages between it and the page
    // the chat opened with come in pages of 80, not of ten.
    assert.equal(requests.length, 1 + Math.ceil(opened / CONVERSATION_MESSAGE_PAGE_SIZE));
    assert.deepEqual(conversation.messages.map((message) => message.id), messages.map((message) => message.id), "every message once, in order");
    assert.equal(messagePage?.hasMoreBefore, false);
    assert.deepEqual(acknowledged, [messages.slice(0, opened).map(row => row.id)]);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
