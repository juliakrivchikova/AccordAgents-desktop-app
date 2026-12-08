import assert from "node:assert/strict";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import {
  STORAGE_SCHEMA_VERSION_META_KEY,
  SUPPORTED_STORAGE_SCHEMA_VERSION,
  StorageService,
  UnsupportedStorageSchemaVersionError
} from "./storage";
import { storageDependencies, storageParts, storageWithoutDatabase } from "./storage/test/storageParts";
import { resolveSqliteExecutable } from "./sqliteCli";
import type { ChatMessage, Conversation } from "../../shared/types";
import { CONVERSATION_UPDATE_TAIL_SIZE as CONVERSATION_MESSAGE_PAGE_LIMIT } from "../../shared/conversationUpdates";
import { HISTORY_PAGE_MAX_BYTES } from "./storage/conversations/conversationReads";

function hexJson(value: unknown): string {
  return Buffer.from(JSON.stringify(value), "utf8").toString("hex").toUpperCase();
}

const SQLITE_EXECUTABLE = resolveSqliteExecutable({ appPath: process.cwd() });

function fakeStorage(queryJson: (sql: string) => Promise<unknown[]>): StorageService {
  const storage = storageWithoutDatabase();
  storageParts(storage).schema.init = async () => {};
  storageParts(storage).sqlite.queryJson = queryJson;
  return storage as StorageService;
}

test("openConversation returns a message window consistent with messagePage", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "open-window-"));
  try {
    const db = new StorageService({ dbPath: path.join(dir, "test.sqlite3"), sqliteExecutable: SQLITE_EXECUTABLE });
    const messages = Array.from({ length: 5 }, (_, i) => ({ id: `m-${i}`, role: "user", content: `m${i}`, createdAt: new Date(i).toISOString() })) as ChatMessage[];
    await db.saveConversation({ id: "conversation", title: "Long chat", kind: "chat", createdAt: messages[0].createdAt,
      updatedAt: messages[4].createdAt, messages, metadata: {}, findings: [] } as unknown as Conversation);
    const opened = await db.openConversation("conversation", 2);
    assert.deepEqual(opened?.pendingReplyRunIds, []);
    assert.deepEqual(opened?.conversation.messages.map(m => m.id), ["m-3", "m-4"]);
    assert.deepEqual(opened?.messagePage, { totalMessages: 5, oldestSequence: 3, newestSequence: 4, hasMoreBefore: true });
    assert.equal((await db.openConversation("conversation", 2, { beforeMessageId: "absent" }))?.conversation.messages.length, 0);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("listConversationMessages decodes an escape-heavy message recipe", async () => {
  const [sequence, quoteCount, backslashCount] = [32, 36_182, 66_535];
  const count = (value: string, character: string) => value.length - value.replaceAll(character, "").length;
  const generateData = (): string => {
    const start = "{\"id\":\"x\",\"role\":\"participant\",\"content\":\"";
    const end = "\",\"createdAt\":\"2026-01-01T00:00:00.000Z\"}";
    const contentQuotes = quoteCount - count(start + end, "\"");
    const remainingBackslashes = backslashCount - contentQuotes;
    return start + "\\\"".repeat(contentQuotes)
      + "\\\\".repeat(Math.floor(remainingBackslashes / 2))
      + (remainingBackslashes % 2 ? "\\n" : "") + end;
  };
  const payloadJson = generateData();

  assert.equal(count(payloadJson, "\""), quoteCount);
  assert.equal(count(payloadJson, "\\"), backslashCount);

  const storage = fakeStorage(async (sql) => sql.includes("hex(payload_json) as payloadHex")
    ? [{
        sequence,
        payloadHex: Buffer.from(payloadJson, "utf8").toString("hex")
      }]
    : [{ totalMessages: 1 }]);
  const page = await storage.listConversationMessages({ conversationId: "redacted-conversation", limit: 1 });

  assert.deepEqual(page.messages, [JSON.parse(payloadJson) as ChatMessage]);
});

test("listConversationMessages can page around a target message id", async () => {
  const queries: string[] = [];
  const storage = fakeStorage(async (sql) => {
    queries.push(sql);
    if (sql.includes("select sequence") && sql.includes("message_id")) {
      return [{ sequence: 3 }];
    }
    if (sql.includes("hex(payload_json) as payloadHex")) {
      return [
        { sequence: 3, payloadHex: hexJson({ id: "target", role: "user", content: "target", createdAt: "2026-01-01T00:00:03.000Z" }) },
        { sequence: 2, payloadHex: hexJson({ id: "before", role: "user", content: "before", createdAt: "2026-01-01T00:00:02.000Z" }) },
        { sequence: 1, payloadHex: hexJson({ id: "older", role: "user", content: "older", createdAt: "2026-01-01T00:00:01.000Z" }) }
      ];
    }
    if (sql.includes("count(*) as totalMessages")) {
      return [{ totalMessages: 5 }];
    }
    return [];
  });

  const page = await storage.listConversationMessages({ conversationId: "conversation", aroundMessageId: "target", limit: 2 });

  assert.match(queries[1], /sequence <= 3/);
  assert.deepEqual(page.messages.map((message) => message.id), ["before", "target"]);
  assert.equal(page.oldestSequence, 2);
  assert.equal(page.newestSequence, 3);
  assert.equal(page.hasMoreBefore, true);
  assert.equal(page.totalMessages, 5);
});

test("listConversationMessages round-trips large escape-dense output across adjacent SQLite pages", async () => {
  const { storage, cleanup } = await sqliteMessageStorage();
  const denseContent = `quotes "' slash \\\\ tabs\t lines\n separators \u001e\u001f unicode 🙂 lone \ud800 `
    .repeat(12_000);
  const messages: ChatMessage[] = [0, 1, 2, 3].map((sequence) => ({
    id: `dense-${sequence}`,
    role: sequence % 2 === 0 ? "user" : "participant",
    ...(sequence % 2 === 0 ? {} : {
      participantId: "participant-codex",
      participantLabel: "@codex",
      status: "done" as const
    }),
    content: sequence === 1 ? denseContent : `message-${sequence}`,
    createdAt: `2026-01-01T00:00:0${sequence}.000Z`,
    metadata: sequence === 1 ? { runId: "run-dense", nested: { ordered: ["a", "b"] } } : {}
  }));
  const chat = basicConversation("dense-chat", messages);

  try {
    await storage.saveConversation(chat);

    const pages = await pageToStart(storage, chat.id, 2);
    const newest = pages.at(-1)!;

    assert.deepEqual(pages.flatMap((page) => page.messages), messages);
    // The dense message alone outweighs a page (HISTORY_PAGE_MAX_BYTES): it
    // ends the page it starts, and the message before it comes next.
    assert.deepEqual(pages.map((page) => page.messages.map((message: ChatMessage) => message.id)), [["dense-0"], ["dense-1"], ["dense-2", "dense-3"]]);
    assert.equal(newest.totalMessages, messages.length);
  } finally {
    await cleanup();
  }
});

test("history pages of heavy messages hold what fits the byte cap, and their cursors still reach every message once", async () => {
  const { storage, cleanup } = await sqliteMessageStorage();
  // Replies with long tool output: two fit one page.
  const heavy = "tool output line\n".repeat(6_000);
  const messages: ChatMessage[] = Array.from({ length: 12 }, (_, sequence) => ({
    id: `m${sequence}`,
    role: "participant",
    participantId: "participant-codex",
    participantLabel: "@codex",
    status: "done" as const,
    content: sequence >= 3 && sequence <= 10 ? heavy : `light-${sequence}`,
    createdAt: `2026-01-01T00:00:${String(sequence).padStart(2, "0")}.000Z`,
    metadata: {}
  }));
  const chat = basicConversation("heavy-chat", messages);
  const ids = (page: { messages: ChatMessage[] }): string[] => page.messages.map((message) => message.id);

  try {
    await storage.saveConversation(chat);
    const pages = await pageToStart(storage, chat.id, CONVERSATION_MESSAGE_PAGE_LIMIT);

    assert.deepEqual(pages.map(ids), [["m0", "m1", "m2", "m3", "m4"], ["m5", "m6"], ["m7", "m8"], ["m9", "m10", "m11"]]);
    // Each page was asked for before the oldest message the one after it loaded.
    assert.deepEqual(pages.flatMap((page) => page.messages), messages, "each message once, in order, none skipped");
    assert.deepEqual(pages.map((page) => page.hasMoreBefore), [false, true, true, true], "more is told by what is left, not by a short page");
    for (const page of pages) {
      const bytes = page.messages.reduce((sum, message) => sum + Buffer.byteLength(JSON.stringify(message)), 0);
      assert.ok(bytes <= HISTORY_PAGE_MAX_BYTES);
    }

    // The page a jump opens around a heavy message starts at it.
    const around = await storage.listConversationMessages({ conversationId: chat.id, aroundMessageId: "m6", limit: CONVERSATION_MESSAGE_PAGE_LIMIT });
    assert.deepEqual(ids(around), ["m5", "m6"]);
    assert.equal(around.hasMoreBefore, true);
  } finally {
    await cleanup();
  }
});

test("an oversized older row waits for its own page, while a full jump includes it", async () => {
  const { storage, cleanup } = await sqliteMessageStorage();
  const messages: ChatMessage[] = ["x".repeat(2 * 1024 * 1024), "newest"].map((content, i) => ({
    id: String(i), content, role: "user", createdAt: new Date(i).toISOString()
  }));
  const chat = basicConversation("oversized", messages);
  try {
    await storage.saveConversation(chat);
    const page = await storage.listConversationMessages({ conversationId: chat.id });
    assert.deepEqual(page.messages.map(row => row.id), ["1"]);
    assert.equal(page.hasMoreBefore, true);
    const older = await storage.listConversationMessages({ conversationId: chat.id, beforeSequence: page.oldestSequence });
    assert.deepEqual(older.messages.map(row => row.id), ["0"]);
    assert.equal(older.hasMoreBefore, false);
    const jump = await storage.listConversationMessages({ conversationId: chat.id, fullPage: true });
    assert.deepEqual(jump.messages, messages);
  } finally { await cleanup(); }
});

test("listConversationMessages rejects malformed hexadecimal transport", async (context) => {
  const cases = [
    { name: "non-hexadecimal", payloadHex: "not-hex", error: /Invalid hexadecimal JSON/ },
    { name: "odd-length", payloadHex: "F", error: /Invalid hexadecimal JSON/ },
    { name: "invalid UTF-8", payloadHex: "FF", error: /Invalid UTF-8 JSON/ },
    { name: "invalid JSON", payloadHex: Buffer.from("not JSON", "utf8").toString("hex"), error: /Invalid JSON/ }
  ];
  for (const testCase of cases) {
    await context.test(testCase.name, async () => {
      const storage = fakeStorage(async (sql) => {
        if (sql.includes("hex(payload_json) as payloadHex")) {
          return [{ sequence: 1, payloadHex: testCase.payloadHex }];
        }
        if (sql.includes("count(*) as totalMessages")) {
          return [{ totalMessages: 1 }];
        }
        return [];
      });

      await assert.rejects(
        () => storage.listConversationMessages({ conversationId: "conversation", limit: 1 }),
        testCase.error
      );
    });
  }
});

test("listConversations normalizes the archived flag from json_extract values", async () => {
  const storage = fakeStorage(async (sql) => {
    if (sql.includes("from conversations") && sql.includes("metadata.archived")) {
      return [
        { id: "a", title: "Archived int", kind: "chat", createdAt: "", updatedAt: "", archived: 1 },
        { id: "b", title: "Archived str", kind: "chat", createdAt: "", updatedAt: "", archived: "1" },
        { id: "c", title: "Archived bool", kind: "chat", createdAt: "", updatedAt: "", archived: true },
        { id: "d", title: "Not archived null", kind: "chat", createdAt: "", updatedAt: "", archived: null },
        { id: "e", title: "Not archived zero", kind: "chat", createdAt: "", updatedAt: "", archived: 0 }
      ];
    }
    throw new Error(`Unexpected query: ${sql}`);
  });

  const summaries = await storage.listConversations();

  assert.deepEqual(
    summaries.map((summary) => [summary.id, summary.archived]),
    [["a", true], ["b", true], ["c", true], ["d", false], ["e", false]]
  );
});

test("listConversations includes normalized chat participant refs", async () => {
  const storage = fakeStorage(async (sql) => {
    if (sql.includes("from conversations") && sql.includes("metadata.participants")) {
      return [
        {
          id: "chat",
          title: "Chat",
          kind: "chat",
          createdAt: "",
          updatedAt: "",
          archived: 0,
          chatParticipantsJson: JSON.stringify([
            { participantConfigId: " saved-drew ", handle: "@drew-codex-engineer", kind: "codex-cli", ignored: true },
            { handle: "taylor-claude-engineer", kind: "claude-code" },
            { participantConfigId: "invalid", handle: "", kind: "codex-cli" },
            { participantConfigId: "invalid-kind", handle: "jamie", kind: "openai" }
          ])
        },
        {
          id: "plan",
          title: "Plan",
          kind: "implementation-plan",
          createdAt: "",
          updatedAt: "",
          archived: 0,
          chatParticipantsJson: JSON.stringify([{ participantConfigId: "ignored", handle: "ignored", kind: "codex-cli" }])
        }
      ];
    }
    throw new Error(`Unexpected query: ${sql}`);
  });

  const summaries = await storage.listConversations();

  assert.deepEqual(summaries[0].chatParticipants, [
    { participantConfigId: "saved-drew", handle: "drew-codex-engineer", kind: "codex-cli" },
    { handle: "taylor-claude-engineer", kind: "claude-code" }
  ]);
  assert.equal(summaries[1].chatParticipants, undefined);
});

test("listConversationMessages returns an empty page when target message id is missing", async () => {
  const storage = fakeStorage(async (sql) => {
    if (sql.includes("select sequence") && sql.includes("message_id")) {
      return [];
    }
    if (sql.includes("count(*) as totalMessages")) {
      return [{ totalMessages: 4 }];
    }
    throw new Error(`Unexpected query: ${sql}`);
  });

  const page = await storage.listConversationMessages({ conversationId: "conversation", aroundMessageId: "missing", limit: 2 });

  assert.deepEqual(page.messages, []);
  assert.equal(page.oldestSequence, undefined);
  assert.equal(page.newestSequence, undefined);
  assert.equal(page.hasMoreBefore, false);
  assert.equal(page.totalMessages, 4);
});

test("listConversationMessages pages strictly before a message id, and answers nothing for an unknown one", async () => {
  const queries: string[] = [];
  const storage = fakeStorage(async (sql) => {
    queries.push(sql);
    if (sql.includes("select sequence") && sql.includes("message_id")) {
      return sql.includes("'known'") ? [{ sequence: 3 }] : [];
    }
    if (sql.includes("hex(payload_json) as payloadHex")) {
      return [
        { sequence: 2, payloadHex: hexJson({ id: "before", role: "user", content: "before", createdAt: "2026-01-01T00:00:02.000Z" }) },
        { sequence: 1, payloadHex: hexJson({ id: "older", role: "user", content: "older", createdAt: "2026-01-01T00:00:01.000Z" }) }
      ];
    }
    if (sql.includes("count(*) as totalMessages")) {
      return [{ totalMessages: 3 }];
    }
    return [];
  });

  const page = await storage.listConversationMessages({ conversationId: "conversation", beforeMessageId: "known", limit: 2 });
  assert.match(queries[1], /sequence < 3/, "the cursor message itself is excluded");
  assert.deepEqual(page.messages.map((message) => message.id), ["older", "before"]);
  assert.equal(page.hasMoreBefore, false, "two rows for a limit of two means the history is exhausted");

  // The cursor wins over the other cursors: a reader that names a message
  // wants what is before it, not the page around it.
  queries.length = 0;
  await storage.listConversationMessages({ conversationId: "conversation", beforeMessageId: "known", aroundMessageId: "known", beforeSequence: 99, limit: 2 });
  assert.match(queries[1], /sequence < 3/);
  assert.doesNotMatch(queries[1], /sequence <= 3|sequence < 99/);

  // An unknown cursor is an empty answer, not the latest page: the reader
  // asked for older history and the latest page is not that.
  const missing = await storage.listConversationMessages({ conversationId: "conversation", beforeMessageId: "gone", limit: 2 });
  assert.deepEqual(missing.messages, []);
  assert.equal(missing.hasMoreBefore, false);
  assert.equal(missing.totalMessages, 3);
});

test("normalizeInferredParticipantRequestThreads runs once and avoids blob queryJson", async () => {
  const legacy = legacyInferredConversation();
  const { storage, queryJsonSql, queryTextSql, runSqlStatements, saved } = maintenanceStorage({
    ids: [legacy.id],
    payloads: new Map([[legacy.id, JSON.stringify(legacy)]])
  });

  await storageParts(storage).startupRepairs.normalizeInferredParticipantRequestThreads();

  assert.equal(saved.length, 1);
  assert.equal(saved[0].messages.find((message) => message.id === "legacy-request")?.metadata?.hiddenFromTimeline, true);
  assert.equal(saved[0].messages.find((message) => message.id === "legacy-reply")?.metadata?.chatThreadRootId, "source-root");
  // Two reads: the id prefilter, then that conversation's message rows. Neither
  // pulls a conversation-sized blob through queryJson.
  assert.equal(queryJsonSql.length, 2);
  assert.match(queryJsonSql[0], /select id from conversations/);
  assert.doesNotMatch(queryJsonSql[0], /payload_json as payloadJson/);
  // This marker lives in message metadata, so the prefilter has to look in the
  // message rows; the body does not contain it.
  assert.match(queryJsonSql[0], /from conversation_messages/);
  assert.match(queryJsonSql[1], /from conversation_messages/);
  assert.ok(queryTextSql.some((sql) => /coalesce\(nullif\(body_json/.test(sql)));
  assert.equal(queryTextSql.some((sql) => sql.includes("select payload_json from conversations")), false);
  assert.ok(runSqlStatements.some((sql) => sql.includes("inferred-participant-request-threads-v1") && sql.includes("complete")));
});

test("normalizeInferredParticipantRequestThreads skips when migration is marked complete", async () => {
  const { storage, queryJsonSql, queryTextSql, runSqlStatements } = maintenanceStorage({
    metaValue: "complete"
  });

  await storageParts(storage).startupRepairs.normalizeInferredParticipantRequestThreads();

  assert.deepEqual(queryJsonSql, []);
  assert.equal(queryTextSql.length, 1);
  assert.match(queryTextSql[0], /schema_meta/);
  assert.deepEqual(runSqlStatements, []);
});

test("normalizeInferredParticipantRequestThreads marks zero-row migration complete", async () => {
  const { storage, runSqlStatements } = maintenanceStorage({ ids: [] });

  await storageParts(storage).startupRepairs.normalizeInferredParticipantRequestThreads();

  assert.ok(runSqlStatements.some((sql) => sql.includes("inferred-participant-request-threads-v1") && sql.includes("complete")));
});

test("normalizeInferredParticipantRequestThreads does not mark complete when saving fails", async () => {
  const legacy = legacyInferredConversation();
  const { storage, runSqlStatements } = maintenanceStorage({
    ids: [legacy.id],
    payloads: new Map([[legacy.id, JSON.stringify(legacy)]]),
    saveError: new Error("write failed")
  });

  await assert.rejects(() => storageParts(storage).startupRepairs.normalizeInferredParticipantRequestThreads(), /write failed/);

  assert.equal(runSqlStatements.some((sql) => sql.includes("inferred-participant-request-threads-v1")), false);
});

test("clearInterruptedRuns reads payloads by id and preserves local run state", async () => {
  const conversation = basicConversation("running-conversation", [
    {
      id: "pending",
      role: "participant",
      participantId: "participant",
      participantLabel: "@participant",
      content: "contains newline\nand separator \u001f safely",
      createdAt: "2026-01-01T00:00:01.000Z",
      status: "pending",
      metadata: {}
    }
  ]);
  conversation.metadata = { running: true, runId: "stale-run" };
  const { storage, queryJsonSql, saved } = maintenanceStorage({
    ids: [conversation.id],
    payloads: new Map([[conversation.id, JSON.stringify(conversation)]])
  });

  await storageParts(storage).startupRepairs.clearInterruptedRuns();

  assert.equal(saved.length, 0);
  // The id prefilter, then that conversation's message rows.
  assert.equal(queryJsonSql.length, 2);
  assert.match(queryJsonSql[0], /select id from conversations/);
  assert.doesNotMatch(queryJsonSql[0], /payload_json as payloadJson/);
  // Run state is read from the body, not from the frozen full payload.
  assert.match(queryJsonSql[0], /coalesce\(nullif\(body_json/);
  assert.match(queryJsonSql[1], /from conversation_messages/);
});

test("deleteConversation removes messages and conversation in one transaction", async () => {
  const statements: string[] = [];
  const storage = storageWithoutDatabase();
  storageParts(storage).schema.initialized = true;
  storageParts(storage).sqlite.queryText = async () => "conversation-1";
  storageParts(storage).sqlite.runSql = async (sql: string) => {
    statements.push(sql);
  };

  assert.equal(await (storage as StorageService).deleteConversation("conversation-1"), true);
  assert.equal(statements.length, 1);
  // Immediate: the write lock is taken up front, so no other writer comes
  // between the tombstone and the deletes.
  assert.match(statements[0], /^\s*begin immediate;/);
  assert.match(statements[0], /insert into deleted_conversations\(conversation_id, deleted_at\)/);
  assert.match(statements[0], /delete from conversation_messages where conversation_id = 'conversation-1'/);
  assert.match(statements[0], /delete from conversations where id = 'conversation-1'/);
  assert.match(statements[0], /commit;/);
});

test("init records the supported storage schema version for a legacy database", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "accordagents-storage-floor-"));
  const storage = storageWithoutDatabase();
  const runSqlStatements: string[] = [];
  const queryTextSql: string[] = [];
  const calls: string[] = [];
  storageDependencies(storage).dbPath = path.join(directory, "accordagents.sqlite3");
  storageParts(storage).schema.initialized = false;
  storageParts(storage).sqlite.runSql = async (sql: string) => {
    runSqlStatements.push(sql);
  };
  storageParts(storage).sqlite.queryText = async (sql: string) => {
    queryTextSql.push(sql);
    return "";
  };
  storageParts(storage).runCancels.pruneStaleRunCancelRequests = async () => calls.push("prune");
  storageParts(storage).schema.ensureColumn = async () => calls.push("ensureColumn");
  storageParts(storage).startupRepairs.backfillConversationBodiesAndMessages = async () => calls.push("backfill");
  storageParts(storage).startupRepairs.normalizeInferredParticipantRequestThreads = async () => calls.push("normalize");
  storageParts(storage).startupRepairs.clearInterruptedRuns = async () => calls.push("clear");

  try {
    await (storage as StorageService).init();

    assert.equal(storageParts(storage).schema.initialized, true);
    assert.match(runSqlStatements[0], /create table if not exists schema_meta/);
    assert.match(queryTextSql[0], new RegExp(STORAGE_SCHEMA_VERSION_META_KEY));
    // The conversation columns upgrade before reads and recovery run against
    // the legacy database.
    assert.deepEqual(calls, ["prune", "ensureColumn", "ensureColumn", "backfill", "normalize", "clear"]);
    assert.ok(runSqlStatements.some((sql) =>
      sql.includes(STORAGE_SCHEMA_VERSION_META_KEY) &&
      sql.includes(String(SUPPORTED_STORAGE_SCHEMA_VERSION))
    ));
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("init refuses a database written by a newer storage schema before migrations run", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "accordagents-storage-floor-newer-"));
  const storage = storageWithoutDatabase();
  const runSqlStatements: string[] = [];
  const queryTextSql: string[] = [];
  storageDependencies(storage).dbPath = path.join(directory, "accordagents.sqlite3");
  storageParts(storage).schema.initialized = false;
  storageParts(storage).sqlite.runSql = async (sql: string) => {
    runSqlStatements.push(sql);
  };
  storageParts(storage).sqlite.queryText = async (sql: string) => {
    queryTextSql.push(sql);
    return String(SUPPORTED_STORAGE_SCHEMA_VERSION + 1);
  };
  storageParts(storage).runCancels.pruneStaleRunCancelRequests = async () => {
    throw new Error("migration should not run");
  };
  storageParts(storage).schema.ensureColumn = async () => {
    throw new Error("migration should not run");
  };
  storageParts(storage).startupRepairs.backfillConversationBodiesAndMessages = async () => {
    throw new Error("migration should not run");
  };

  try {
    await assert.rejects(
      () => (storage as StorageService).init(),
      UnsupportedStorageSchemaVersionError
    );

    assert.equal(storageParts(storage).schema.initialized, false);
    assert.equal(runSqlStatements.length, 1);
    assert.match(runSqlStatements[0], /create table if not exists schema_meta/);
    assert.equal(queryTextSql.length, 1);
    assert.match(queryTextSql[0], new RegExp(STORAGE_SCHEMA_VERSION_META_KEY));
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("SQLite operations roll back at the first error and install fresh timeout and synchronous pragmas", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "accordagents-storage-sql-boundaries-"));
  const storage = storageWithoutDatabase();
  storageDependencies(storage).dbPath = path.join(directory, "state.sqlite3");
  storageDependencies(storage).sqliteExecutable = SQLITE_EXECUTABLE;
  try {
    await storageParts(storage).sqlite.runSql("create table entries(id integer primary key); insert into entries values(1);");
    await assert.rejects(storageParts(storage).sqlite.runSql("begin; insert into entries values(2); insert into entries values(1); commit;"));
    assert.deepEqual(await storageParts(storage).sqlite.queryJson("select id from entries;"), [{ id: 1 }]);
    assert.deepEqual(await storageParts(storage).sqlite.queryJson("select timeout, synchronous from pragma_busy_timeout, pragma_synchronous;"),
      [{ timeout: 30000, synchronous: 1 }]);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("queryJson and queryText stream SQL larger than the process argument limit", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "accordagents-storage-large-query-"));
  const storage = storageWithoutDatabase();
  storageDependencies(storage).dbPath = path.join(directory, "accordagents.sqlite3");
  storageDependencies(storage).sqliteExecutable = SQLITE_EXECUTABLE;
  const content = "x".repeat(3 * 1024 * 1024);

  try {
    const jsonRows = await storageParts(storage).sqlite.queryJson(`select length('${content}') as bytes;`) as Array<{ bytes: number }>;
    assert.deepEqual(jsonRows, [{ bytes: content.length }]);
    assert.equal(await storageParts(storage).sqlite.queryText(`select length('${content}');`), String(content.length));
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("createPreMigrationBackup produces a standalone SQLite backup", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "accordagents-storage-backup-"));
  const storage = storageWithoutDatabase();
  storageDependencies(storage).dbPath = path.join(directory, "accordagents.sqlite3");
  storageParts(storage).schema.initialized = false;

  try {
    await (storage as StorageService).saveConversation(basicConversation("backup-chat", [
      { id: "message-1", role: "user", content: "keep me", createdAt: "2026-08-06T00:00:00.000Z", metadata: {} }
    ]));

    const backupPath = await (storage as StorageService).createPreMigrationBackup("event owned conversion");
    const backup = await stat(backupPath);

    assert.equal(path.basename(backupPath), "accordagents.sqlite3.event-owned-conversion.bak");
    assert.ok(backup.size > 0);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

function maintenanceStorage(options: {
  ids?: string[];
  payloads?: Map<string, string>;
  metaValue?: string;
  saveError?: Error;
}): {
  storage: StorageService;
  queryJsonSql: string[];
  queryTextSql: string[];
  runSqlStatements: string[];
  saved: Conversation[];
} {
  const queryJsonSql: string[] = [];
  const queryTextSql: string[] = [];
  const runSqlStatements: string[] = [];
  const saved: Conversation[] = [];
  const storage = storageWithoutDatabase();
  // Maintenance reads a conversation the way everything else does now: the body
  // from the conversation row, the messages from their own rows.
  storageParts(storage).sqlite.queryJson = async (sql: string) => {
    queryJsonSql.push(sql);
    if (sql.includes("select id from conversations")) {
      return (options.ids ?? []).map((id) => ({ id }));
    }
    if (sql.includes("from conversation_messages")) {
      const id = sql.match(/conversation_id = '([^']+)'/)?.[1];
      const payload = id ? options.payloads?.get(id) : undefined;
      const messages = payload ? (JSON.parse(payload) as Conversation).messages : [];
      return messages.map((message, sequence) => ({ sequence, payloadHex: hexJson(message) }));
    }
    throw new Error(`Unexpected queryJson: ${sql}`);
  };
  storageParts(storage).sqlite.queryText = async (sql: string) => {
    queryTextSql.push(sql);
    if (sql.includes("schema_meta")) {
      return options.metaValue ?? "";
    }
    if (sql.includes("from conversations")) {
      const id = sql.match(/where id = '([^']+)'/)?.[1];
      const payload = id ? options.payloads?.get(id) : undefined;
      if (!payload) {
        return "";
      }
      return JSON.stringify({ ...JSON.parse(payload) as Conversation, messages: [] });
    }
    throw new Error(`Unexpected queryText: ${sql}`);
  };
  storageParts(storage).sqlite.runSql = async (sql: string) => {
    runSqlStatements.push(sql);
  };
  storageParts(storage).conversationSaves.saveConversation = async (conversation: Conversation) => {
    if (options.saveError) {
      throw options.saveError;
    }
    saved.push(JSON.parse(JSON.stringify(conversation)) as Conversation);
  };
  return { storage: storage as StorageService, queryJsonSql, queryTextSql, runSqlStatements, saved };
}

function legacyInferredConversation(): Conversation {
  const source: ChatMessage = {
    id: "source",
    role: "participant",
    participantId: "participant-drew",
    participantLabel: "@drew",
    content: "Ask Taylor.\nIncludes separator \u001f in legacy content.",
    createdAt: "2026-01-01T00:00:01.000Z",
    status: "done",
    metadata: { chatThreadRootId: "source-root" }
  };
  const request: ChatMessage = {
    id: "legacy-request",
    role: "participant",
    participantId: "participant-drew",
    participantLabel: "@drew",
    content: "Taylor request",
    createdAt: "2026-01-01T00:00:02.000Z",
    status: "done",
    metadata: {
      participantRequest: {
        id: "batch",
        requesterParticipantId: "participant-drew",
        requesterHandle: "drew",
        source: "inferred",
        resumeRequester: true,
        status: "answered",
        depth: 1,
        createdAt: "2026-01-01T00:00:02.000Z",
        updatedAt: "2026-01-01T00:00:03.000Z",
        triggerMessageId: "source",
        items: [{
          targetParticipantId: "participant-taylor",
          targetHandle: "taylor",
          prompt: "Review this.",
          status: "answered",
          replyMessageId: "legacy-reply",
          createdAt: "2026-01-01T00:00:02.000Z",
          updatedAt: "2026-01-01T00:00:03.000Z"
        }]
      }
    }
  };
  const reply: ChatMessage = {
    id: "legacy-reply",
    role: "participant",
    participantId: "participant-taylor",
    participantLabel: "@taylor",
    content: "Reviewed.",
    createdAt: "2026-01-01T00:00:03.000Z",
    status: "done",
    metadata: { chatThreadRootId: "legacy-request" }
  };
  return basicConversation("legacy-conversation", [source, request, reply]);
}

/** A storage over a new SQLite file with the two tables history pages read. */
async function sqliteMessageStorage(): Promise<{ storage: StorageService; cleanup: () => Promise<void> }> {
  const directory = await mkdtemp(path.join(tmpdir(), "accordagents-storage-messages-"));
  const storage = storageWithoutDatabase();
  storageDependencies(storage).dbPath = path.join(directory, "accordagents.sqlite3");
  storageDependencies(storage).sqliteExecutable = SQLITE_EXECUTABLE;
  storageParts(storage).schema.initialized = true;
  await storageParts(storage).sqlite.runSql(`
    create table conversations (
      id text primary key, title text not null, kind text not null, created_at text not null,
      updated_at text not null, repo_path text, body_json text, save_token text, payload_json text not null
    );
    create table conversation_messages (
      conversation_id text not null, sequence integer not null, message_id text not null,
      created_at text not null, payload_json text not null,
      primary key (conversation_id, sequence), unique (conversation_id, message_id)
    );
  `);
  return { storage: storage as StorageService, cleanup: () => rm(directory, { recursive: true, force: true }) };
}

/** Every page from the newest back to the first message, oldest page first,
 *  each asked for before the oldest message the previous one loaded. */
async function pageToStart(storage: StorageService, conversationId: string, limit: number) {
  const pages = [await storage.listConversationMessages({ conversationId, limit })];
  while (pages[0]!.hasMoreBefore) {
    pages.unshift(await storage.listConversationMessages({ conversationId, beforeSequence: pages[0]!.oldestSequence, limit }));
  }
  return pages;
}

function basicConversation(id: string, messages: ChatMessage[]): Conversation {
  return {
    id,
    title: id,
    kind: "chat",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:04.000Z",
    messages,
    findings: [],
    metadata: {}
  };
}

test("memberTaskMessages reads a member's delegation when its newest tasks are untitled follow-ups", async () => {
  const request = (id: string, sequence: number, title?: string, delegation = false): { sequence: number; payloadJson: string } => ({
    sequence,
    payloadJson: JSON.stringify({
      id,
      role: "participant",
      content: "",
      createdAt: `2026-11-22T10:${String(sequence).padStart(2, "0")}:00.000Z`,
      metadata: {
        participantRequest: {
          id: `b-${id}`,
          ...(delegation ? { delegation: { start: "clean" } } : {}),
          items: [{ targetParticipantId: "p-drew", prompt: `Follow-up ${id}`, ...(title ? { title } : {}), createdAt: `2026-11-22T10:${String(sequence).padStart(2, "0")}:00.000Z` }]
        }
      }
    })
  });
  const asked: string[] = [];
  const followUps = [10, 9, 8, 7, 6].map((sequence) => request(`f${sequence}`, sequence));
  const storage = fakeStorage(async (sql) => {
    asked.push(sql);
    return sql.includes(`'"delegation"'`) ? [request("d1", 1, "Новые чаты в General", true)] : followUps;
  });
  const messages = await storage.memberTaskMessages("chat", "p-drew");
  assert.deepEqual(messages.map((message) => message.id), ["d1", "f6", "f7", "f8", "f9", "f10"], "the delegation first, then the newest five, oldest first");
  assert.equal(asked.length, 2);

  // A titled task among the newest: nothing more is read.
  const titledAsked: string[] = [];
  const titled = fakeStorage(async (sql) => {
    titledAsked.push(sql);
    return [request("f10", 10), request("d9", 9, "Ход как в Claude Code", true)];
  });
  assert.deepEqual((await titled.memberTaskMessages("chat", "p-drew")).map((message) => message.id), ["d9", "f10"]);
  assert.equal(titledAsked.length, 1);

  // An untitled delegation already among the newest: listed once.
  const untitledAsked: string[] = [];
  const untitled = fakeStorage(async (sql) => {
    untitledAsked.push(sql);
    return sql.includes(`'"delegation"'`) ? [request("d5", 5, undefined, true)] : [request("f6", 6), request("d5", 5, undefined, true)];
  });
  assert.deepEqual((await untitled.memberTaskMessages("chat", "p-drew")).map((message) => message.id), ["d5", "f6"]);
  assert.equal(untitledAsked.length, 2);

  // A task the app inferred from a reply's mention has the app's title, not
  // the main session's: the delegation is still read.
  const inferred = (id: string, sequence: number): { sequence: number; payloadJson: string } => {
    const row = request(id, sequence, "Could check the release notes?");
    const message = JSON.parse(row.payloadJson);
    message.metadata.participantRequest.source = "inferred";
    return { sequence, payloadJson: JSON.stringify(message) };
  };
  const inferredAsked: string[] = [];
  const withInferred = fakeStorage(async (sql) => {
    inferredAsked.push(sql);
    return sql.includes(`'"delegation"'`) ? [request("d1", 1, "Новые чаты в General", true)] : [request("f10", 10), inferred("i9", 9)];
  });
  assert.deepEqual((await withInferred.memberTaskMessages("chat", "p-drew")).map((message) => message.id), ["d1", "i9", "f10"]);
  assert.equal(inferredAsked.length, 2);
});
