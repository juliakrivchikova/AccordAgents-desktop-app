import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { StorageService } from "./storage";
import { storageParts } from "./storage/test/storageParts";
import { MAIN_SESSION_ROLE_ID } from "../../shared/mainSession";
import { chatWorkWaitsForUser } from "../../shared/chatWaitsForUser";
import type { ChatMessage, Conversation } from "../../shared/types";

/**
 * What the chat list shows of a chat besides its title (the User,
 * 2026-11-15): whether she pinned it, and whether a member's choice card in
 * it waits for her answer — found without reading every message.
 */
function chat(id: string, messages: ChatMessage[], metadata: Record<string, unknown> = {}): Conversation {
  return {
    id, kind: "chat", title: id, createdAt: "2026-11-01T09:00:00.000Z", updatedAt: "2026-11-01T10:00:00.000Z",
    findings: [], metadata: { participantSessions: [], running: false, ...metadata } as Conversation["metadata"], messages
  };
}

const asked: ChatMessage = { id: "asked", role: "user", content: "@victor go", createdAt: "2026-11-01T10:00:00.000Z", status: "done" };
function card(status: "pending" | "selected" | "cancelled"): ChatMessage {
  return {
    id: "ask", role: "participant", participantId: "victor", participantLabel: "@victor", content: "Pick one.", status: "done", createdAt: "2026-11-01T10:00:02.000Z",
    metadata: { pendingChoice: { id: "c", title: "Which?", question: "Which?", options: [{ id: "a", label: "A" }], status } }
  };
}

test("the list says which chats are pinned, and since when", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "accordagents-chat-pinned-"));
  const storage = new StorageService({ dbPath: path.join(directory, "accordagents.sqlite3") });
  try {
    await storage.saveConversation(chat("pinned", [asked], { pinned: true, pinnedAt: "2026-11-15T10:00:00.000Z" }));
    await storage.saveConversation(chat("plain", [asked]));
    const listed = Object.fromEntries((await storage.listConversations()).map((summary) => [summary.id, [summary.pinned, summary.pinnedAt]]));
    assert.deepEqual(listed, { pinned: [true, "2026-11-15T10:00:00.000Z"], plain: [undefined, undefined] });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("a chat with a member's choice card waiting for the User is listed so, and stops being once it is answered or closed", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "accordagents-chat-waiting-"));
  const storage = new StorageService({ dbPath: path.join(directory, "accordagents.sqlite3") });
  try {
    await storage.saveConversation(chat("waits", [asked, card("pending")]));
    // Pending somewhere, but not a waiting card: a member's reply not ended,
    // a User's message still sending.
    await storage.saveConversation(chat("busy", [asked, { id: "r", role: "participant", participantId: "victor", content: "", createdAt: "2026-11-01T10:00:01.000Z", status: "pending" },
      { id: "u", role: "user", content: "sending", createdAt: "2026-11-01T10:00:03.000Z", status: "pending" }]));
    const waiting = async () => Object.fromEntries((await storage.listConversations()).map((summary) => [summary.id, summary.waitingChoice === true]));
    assert.deepEqual(await waiting(), { waits: true, busy: false });
    // Answered on her server, waiting for the member's machine to apply it: not hers to answer any more.
    const answeredElsewhere = card("pending");
    answeredElsewhere.metadata = { ...answeredElsewhere.metadata, serverCard: { cardId: "choice:ask", state: "answered", answer: {}, answeredAt: "2026-11-01T10:05:00.000Z", machineName: "box" } };
    await storage.saveConversation(chat("waits", [asked, answeredElsewhere]));
    assert.equal((await waiting()).waits, false, "answered on the server");
    await storage.saveConversation(chat("waits", [asked, card("selected")]));
    assert.equal((await waiting()).waits, false, "answered");
    await storage.saveConversation(chat("waits", [asked, card("cancelled")]));
    assert.equal((await waiting()).waits, false, "closed");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("a chat whose work is all held up by her cards is listed waiting for her, and working again once she answers", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "accordagents-chat-held-"));
  const storage = new StorageService({ dbPath: path.join(directory, "accordagents.sqlite3") });
  const reply = (participantId: string, runId: string): ChatMessage => ({
    id: `r-${participantId}`, role: "participant", participantId, content: "", status: "pending", createdAt: "2026-11-01T10:00:01.000Z", metadata: { runId }
  });
  const running = (participantIds: string[], approvals: unknown[]) => ({
    participants: [{ id: "main", handle: "main" }, { id: "victor", handle: "victor" }],
    activeRunIds: participantIds.map((id) => `run-${id}`),
    activeRunParticipantIdsByRunId: Object.fromEntries(participantIds.map((id) => [`run-${id}`, id])),
    pendingAppToolApprovals: approvals
  });
  // Claude Code's AskUserQuestion is its permission prompt; Codex's question names its run.
  const question = (status: string) => ({ id: "q", requesterParticipantId: "main", toolName: "app_tool_permission", status, createdAt: "2026-11-01T10:00:02.000Z",
    request: { kind: "toolPermission", toolName: "AskUserQuestion", userQuestion: { questions: [{ id: "Which?", question: "Which?", options: [{ label: "A" }], multiSelect: false, allowsOther: true }] } } });
  const codexQuestion = { id: "cq", requesterParticipantId: "victor", toolName: "codex_auto_review_approval", status: "pending", createdAt: "2026-11-01T10:00:03.000Z", resumeContext: { runId: "run-victor" } };
  try {
    await storage.saveConversation(chat("held", [asked, reply("main", "run-main")], running(["main"], [question("pending")])));
    await storage.saveConversation(chat("both", [asked, reply("main", "run-main"), reply("victor", "run-victor")], running(["main", "victor"], [question("pending"), codexQuestion])));
    // One member waits, another works on: the chat works.
    await storage.saveConversation(chat("mixed", [asked, reply("main", "run-main"), reply("victor", "run-victor")], running(["main", "victor"], [question("pending")])));
    // A machine member's turn, no run here, its card mirrored from its machine.
    await storage.saveConversation(chat("remote", [asked, reply("victor", "machine-run")], { participants: [{ id: "victor", handle: "victor" }],
      pendingAppToolApprovals: [{ ...question("pending"), requesterParticipantId: "victor", homeMachineId: "box" }] }));
    await storage.saveConversation(chat("working", [asked, reply("main", "run-main")], running(["main"], [])));
    const marks = async () => Object.fromEntries((await storage.listConversations()).map((summary) => [summary.id, [summary.running === true || summary.replyPending === true, summary.waitsForUser === true]]));
    assert.deepEqual(await marks(), {
      held: [true, true], both: [true, true], mixed: [true, false], remote: [true, true], working: [true, false]
    });
    await storage.saveConversation(chat("held", [asked, reply("main", "run-main")], running(["main"], [question("approved")])));
    assert.deepEqual((await marks()).held, [true, false], "answered: it works again");
    // Only the rows with something pending are read, through the partial
    // index: her chats are thousands of messages long.
    const internals = storageParts(storage).sqlite as unknown as { queryJson(sql: string): Promise<unknown[]>; queryText(sql: string): Promise<string> };
    let rowsSql = "";
    const queryJson = internals.queryJson.bind(internals);
    internals.queryJson = async (sql: string) => {
      if (sql.includes("as metadataJson")) rowsSql = sql;
      return queryJson(sql);
    };
    await storage.listConversations();
    assert.ok(rowsSql, "the chats at work were read for it");
    const plan = await internals.queryText(`explain query plan ${rowsSql}`);
    assert.match(plan, /USING INDEX idx_conversation_messages_pending_reply/, plan);
    assert.doesNotMatch(plan, /SCAN conversation_messages\b/, plan);
    // A reply's later finished one is found walking forward from it.
    assert.match(plan, /SEARCH later USING INDEX idx_conversation_messages_conversation_sequence \(conversation_id=\? AND sequence>\?\)/, plan);
    assert.doesNotMatch(plan, /SCAN later\b/, plan);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("the stored list says what the open chat says of its work waiting for her", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "accordagents-chat-held-parity-"));
  const storage = new StorageService({ dbPath: path.join(directory, "accordagents.sqlite3") });
  const at = (second: number): string => `2026-11-01T10:00:${String(second).padStart(2, "0")}.000Z`;
  const reply = (id: string, runId: string, second: number, status: ChatMessage["status"] = "pending", extra: Record<string, unknown> = {}): ChatMessage => ({
    id, role: "participant", participantId: "victor", content: "", status, createdAt: at(second), metadata: { runId, ...extra }
  });
  const choice: ChatMessage = { ...card("pending"), createdAt: at(1) };
  const runs = (runIds: string[], approvals: unknown[] = []) => ({
    participants: [{ id: "victor", handle: "victor" }],
    activeRunIds: runIds,
    activeRunParticipantIdsByRunId: Object.fromEntries(runIds.map((runId) => [runId, "victor"])),
    pendingAppToolApprovals: approvals
  });
  const chats = [
    // A hidden reply in progress is not the member's turn: its choice from
    // before the turn shown is one it went on from.
    chat("hidden", [asked, reply("h", "r1", 0, "pending", { hiddenFromTimeline: true }), choice, reply("v", "r2", 2)], runs(["r1", "r2"])),
    // A question it asked and ended its turn on, answered by a new task
    // before the User did.
    chat("stale-card", [asked, reply("v", "r2", 10)], runs(["r2"], [
      { id: "q", requesterParticipantId: "victor", toolName: "app_chat_ask_user", status: "pending", createdAt: at(5), resumeContext: { runId: "r0" } }
    ])),
    // A reply left marked running, a turn finished after it, then a choice
    // and the turn in progress.
    chat("stale-reply", [asked, reply("s", "r0", 0), reply("d", "r1", 1, "done"), { ...choice, createdAt: at(2) }, reply("v", "r3", 3)], runs(["r3"])),
    // The same question, raised in the turn in progress.
    chat("held", [asked, reply("v", "r2", 10)], runs(["r2"], [
      { id: "q", requesterParticipantId: "victor", toolName: "app_chat_ask_user", status: "pending", createdAt: at(11), resumeContext: { runId: "r2" } }
    ]))
  ];
  try {
    for (const conversation of chats) await storage.saveConversation(conversation);
    const listed = Object.fromEntries((await storage.listConversations()).map((summary) => [summary.id, summary.waitsForUser === true]));
    const open = Object.fromEntries(chats.map((conversation) => [conversation.id, chatWorkWaitsForUser(conversation)]));
    assert.deepEqual(listed, open);
    assert.deepEqual(open, { hidden: false, "stale-card": false, "stale-reply": false, held: true });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("waiting cards are found through the partial index, without reading every message", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "accordagents-chat-waiting-index-"));
  const storage = new StorageService({ dbPath: path.join(directory, "accordagents.sqlite3") });
  try {
    await storage.saveConversation(chat("waits", [asked, card("pending")]));
    const internals = storageParts(storage).sqlite as unknown as { queryJson(sql: string): Promise<unknown[]>; queryText(sql: string): Promise<string> };
    let listSql = "";
    const queryJson = internals.queryJson.bind(internals);
    internals.queryJson = async (sql: string) => {
      if (sql.includes("as waitingChoice")) listSql = sql;
      return queryJson(sql);
    };
    await storage.listConversations();
    assert.ok(listSql, "the list asked for waiting cards");
    const plan = await internals.queryText(`explain query plan ${listSql}`);
    const searches = plan.split("\n").filter((line) => /SEARCH m USING INDEX idx_conversation_messages_pending_reply/.test(line));
    assert.equal(searches.length, 2, plan);
    assert.doesNotMatch(plan, /SCAN m\b/, plan);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("the list names the provider of each chat's main session, by role, and none for a chat without one", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "accordagents-chat-main-kind-"));
  const storage = new StorageService({ dbPath: path.join(directory, "accordagents.sqlite3") });
  const member = (id: string, kind: string, roleConfigId: string) => ({ id, handle: id, kind, roleConfigId });
  try {
    // The main session is not the first member: a member it made runs on another CLI.
    await storage.saveConversation(chat("sessions", [asked], {
      participants: [member("worker", "codex-cli", "engineer"), member("main", "claude-code", MAIN_SESSION_ROLE_ID)],
      mainSessionParticipantId: "main"
    }));
    await storage.saveConversation(chat("classic", [asked], { participants: [member("assistant", "codex-cli", "chat-assistant"), member("victor", "claude-code", "engineer")] }));
    const kinds = Object.fromEntries((await storage.listConversations()).map((summary) => [summary.id, summary.mainSessionKind]));
    assert.deepEqual(kinds, { sessions: "claude-code", classic: undefined });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("the CLI import finds the chat that holds a thread, by a member's session or an imported main session's origin", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "accordagents-chat-cli-sessions-"));
  const storage = new StorageService({ dbPath: path.join(directory, "accordagents.sqlite3") });
  try {
    await storage.saveConversation(chat("ran", [asked], { participantSessions: [{ participantId: "m", sessionId: "codex-thread" }, { participantId: "n", sessionId: "" }] }));
    // Imported, its first turn not run yet: no session record, only the origin.
    await storage.saveConversation(chat("imported", [asked], { participants: [{ id: "main", handle: "main", kind: "claude-code", importOrigin: { kind: "claude-code", sessionId: "claude-thread" } }] }));
    const found = (await storage.listChatCliSessions()).map((row) => `${row.sessionId}:${row.conversationId}`).sort();
    assert.deepEqual(found, ["claude-thread:imported", "codex-thread:ran"]);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
