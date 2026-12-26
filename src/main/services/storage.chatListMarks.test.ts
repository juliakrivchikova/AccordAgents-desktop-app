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
import { chatLastMessageAt, LAST_MESSAGE_WINDOW } from "../../shared/chatLastMessage";
import { URGENT_ALERT_SERVER_WRITER, type UrgentAlertView } from "../../shared/urgentAlerts";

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
    // A question that blocks a task waits with nobody at work in the chat.
    const block = (status: string) => ({ pendingAppToolApprovals: [{ id: "q", requesterParticipantId: "victor", toolName: "app_chat_ask_user", status, createdAt: "2026-11-01T10:00:02.000Z" }] });
    await storage.saveConversation(chat("waits", [asked], block("pending")));
    assert.equal((await waiting()).waits, true, "a card above the composer");
    await storage.saveConversation(chat("waits", [asked], block("approved")));
    assert.equal((await waiting()).waits, false, "answered above the composer");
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

test("the chat list ranks a chat by its last message, as the computer reads it, never by a save of the chat", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "accordagents-chat-last-message-"));
  const storage = new StorageService({ dbPath: path.join(directory, "accordagents.sqlite3") });
  const at = (seconds: number): string => new Date(Date.parse("2026-11-01T10:00:00.000Z") + seconds * 1000).toISOString();
  const member = (id: string, seconds: number, extra: Partial<ChatMessage> = {}): ChatMessage => ({
    id, role: "participant", participantId: "victor", participantLabel: "@victor", content: id, status: "done", createdAt: at(seconds), ...extra
  });
  const hers = (id: string, seconds: number): ChatMessage => ({ id, role: "user", content: id, status: "done", createdAt: at(seconds) });
  const chats: Record<string, ChatMessage[]> = {
    // Her message, and the member still at work on it.
    asked: [hers("u", 10), member("r", 11, { status: "pending", content: "" })],
    // A reply that waited in the queue, began at 30 s and worked 45 s.
    answered: [hers("u", 10), member("r", 11, { metadata: { turnStartedAt: at(30), workedMs: 45_000 } })],
    // A post mid-turn; a reply that never ended a turn counts when written.
    posted: [hers("u", 10), member("post", 20), member("r", 12, { status: "pending", content: "" })],
    // Lines that are not messages to her: a hidden one, a system line, a
    // script's post, a placeholder of the server's, a turn with nothing new.
    quiet: [hers("u", 10), member("hidden", 50, { metadata: { hiddenFromTimeline: true } }),
      { id: "sys", role: "system", content: "Warning.", status: "done", createdAt: at(60) },
      { id: "script", role: "script", content: "Tick.", status: "done", createdAt: at(70) },
      member("placeholder", 80, { metadata: { serverPlaceholder: true } }), member("silent", 90, { content: "", metadata: { nothingNew: true } })],
    empty: [],
    // Members talking among themselves after her message: more hidden lines
    // than the list reads messages.
    crowded: [hers("u", 10), ...Array.from({ length: LAST_MESSAGE_WINDOW + 5 }, (_, index) => member(`hidden-${index}`, 20 + index, { metadata: { hiddenFromTimeline: true } }))],
    // A turn start that is no time: the reply counts when written. A flag
    // that is not `true` hides nothing.
    odd: [hers("u", 10), member("r", 30, { metadata: { turnStartedAt: "", workedMs: 5_000 } }), member("flagged", 40, { metadata: { hiddenFromTimeline: 1 as unknown as boolean } })],
    // A reply that finished after more messages than the list reads: missed
    // the same way on every path.
    long: [member("r", 1, { metadata: { workedMs: 1_000_000 } }), ...Array.from({ length: LAST_MESSAGE_WINDOW }, (_, index) => hers(`u-${index}`, 2 + index))],
    // To the millisecond, as SQLite's day fractions must give it back.
    exact: [{ ...hers("u", 10), createdAt: "2026-12-03T15:57:00.139Z" }, member("r", 11, { createdAt: "2026-12-03T15:57:01.007Z", metadata: { turnStartedAt: "2026-12-03T15:57:00.141Z", workedMs: 33_333 } })]
  };
  try {
    for (const [id, messages] of Object.entries(chats)) {
      // Saved again later, as the run's heartbeat does: updatedAt moves, the last message does not.
      await storage.saveConversation({ ...chat(id, messages), updatedAt: at(900) });
    }
    const listed: Record<string, string | undefined> = Object.fromEntries((await storage.listConversations({ lastMessageAt: true })).map((summary) => [summary.id, summary.lastMessageAt]));
    for (const [id, messages] of Object.entries(chats)) {
      assert.equal(listed[id], chatLastMessageAt(messages), `${id}: the list reads the rule the live updates use`);
    }
    assert.deepEqual(listed, {
      asked: at(10), answered: at(75), posted: at(20), quiet: at(10), empty: undefined,
      crowded: at(10), odd: at(40), long: at(LAST_MESSAGE_WINDOW + 1), exact: "2026-12-03T15:57:33.474Z"
    });
    assert.equal((await storage.listConversations()).some((summary) => summary.lastMessageAt !== undefined), false, "read only when asked for");
    // A message row that is no JSON is passed over; the list is still read.
    const internals = storageParts(storage).sqlite as unknown as { runSql(sql: string): Promise<void> };
    await internals.runSql("update conversation_messages set payload_json = '{broken' where conversation_id = 'asked' and message_id = 'r';");
    const relisted = await storage.listConversations({ lastMessageAt: true });
    assert.equal(relisted.find((summary) => summary.id === "asked")?.lastMessageAt, at(10));
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("the stored list says a member waiting in its call for a member who waits for her is work waiting for her, as the open chat does", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "accordagents-chat-held-in-call-"));
  const storage = new StorageService({ dbPath: path.join(directory, "accordagents.sqlite3") });
  const at = (second: number): string => `2026-12-07T10:00:${String(second).padStart(2, "0")}.000Z`;
  const reply = (participantId: string, runId: string, second: number, status: ChatMessage["status"] = "pending"): ChatMessage => ({
    id: `reply-${participantId}-${runId}`, role: "participant", participantId, content: "", status, createdAt: at(second), metadata: { runId }
  });
  // Victor asked the main session within his turn's call (resumeRequester false).
  const asks = (extra: Record<string, unknown> = {}): ChatMessage => ({
    id: "victor-asks", role: "participant", participantId: "victor", content: "@main May I add left-pad?", status: "done", createdAt: at(2),
    metadata: {
      participantRequest: {
        id: "batch-victor", requesterParticipantId: "victor", requesterHandle: "victor", source: "mcp", resumeRequester: false, status: "running", depth: 1,
        createdAt: at(2), updatedAt: at(2), requesterRunId: "run-victor",
        items: [{ targetParticipantId: "main", targetHandle: "main", prompt: "May I add left-pad?", status: "running", createdAt: at(2), updatedAt: at(2) }],
        ...extra
      }
    } as unknown as ChatMessage["metadata"]
  });
  // The main session asked her (Claude Code's AskUserQuestion), or did not.
  const metadata = (asked: boolean) => ({
    participants: [{ id: "main", handle: "main" }, { id: "victor", handle: "victor" }],
    activeRunIds: ["run-victor", "run-main"],
    activeRunParticipantIdsByRunId: { "run-victor": "victor", "run-main": "main" },
    pendingAppToolApprovals: asked
      ? [{ id: "q", requesterParticipantId: "main", toolName: "app_tool_permission", status: "pending", createdAt: at(4), resumeContext: { runId: "run-main" } }]
      : []
  });
  const old = (second: number): ChatMessage => ({ id: `old-${second}`, role: "user", content: "earlier", status: "done", createdAt: at(0) });
  const chats = [
    chat("held", [old(1), reply("victor", "run-victor", 1), asks(), reply("main", "run-main", 3)], metadata(true)),
    chat("answering", [old(1), reply("victor", "run-victor", 1), asks(), reply("main", "run-main", 3)], metadata(false)),
    chat("timed-out", [old(1), reply("victor", "run-victor", 1), asks({ inlineWaitEndedAt: at(9) }), reply("main", "run-main", 3)], metadata(true)),
    // Their turns run on a machine: this copy keeps no runs of theirs, only
    // their replies not ended.
    chat("on-a-machine", [old(1), reply("victor", "run-victor", 1), asks(), reply("main", "run-main", 3)],
      { ...metadata(true), activeRunIds: [], activeRunParticipantIdsByRunId: {} }),
    // The request is his reply in progress itself: read as both, one row.
    chat("asked-in-reply", [old(1), { ...asks(), status: "pending", metadata: { ...asks().metadata, runId: "run-victor" } }, reply("main", "run-main", 3)], metadata(true))
  ];
  try {
    for (const conversation of chats) await storage.saveConversation(conversation);
    const listed = Object.fromEntries((await storage.listConversations()).map((summary) => [summary.id, summary.waitsForUser === true]));
    const open = Object.fromEntries(chats.map((conversation) => [conversation.id, chatWorkWaitsForUser(conversation)]));
    assert.deepEqual(open, { held: true, answering: false, "timed-out": false, "on-a-machine": true, "asked-in-reply": true });
    assert.deepEqual(listed, open);
    // The phone's list reads them from her server's copy the same way.
    const read = await storage.listRequestsAskedInCall("held", ["reply-victor-run-victor"]);
    assert.deepEqual(read.map((message) => [message.id, message.metadata?.participantRequest?.requesterRunId]), [["victor-asks", "run-victor"]]);
    assert.deepEqual(await storage.listRequestsAskedInCall("held", ["reply-main-run-main"]), [], "none after the main session's turn");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("a chat with an urgent alert standing open is listed so until she presses Got it or closes it", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "accordagents-chat-alert-"));
  const storage = new StorageService({ dbPath: path.join(directory, "accordagents.sqlite3") });
  const alertCard = (alert: Partial<UrgentAlertView>, metadata: Record<string, unknown> = { serverWriter: URGENT_ALERT_SERVER_WRITER }): ChatMessage => ({
    id: "alert", role: "participant", participantId: "victor", participantLabel: "@victor", content: "Prod is down.", status: "done", createdAt: "2026-11-01T10:00:02.000Z",
    metadata: { ...metadata, urgentAlert: { id: "a1", state: "waiting", createdAt: "2026-11-01T10:00:02.000Z", calls: [], phone: true, callMode: "keypad", ...alert } } as ChatMessage["metadata"]
  });
  const listed = async () => Object.fromEntries((await storage.listConversations()).map((summary) => [summary.id, summary.openUrgentAlert === true]));
  try {
    await storage.saveConversation(chat("calls", [asked, alertCard({ state: "calling" })]));
    await storage.saveConversation(chat("unanswered", [asked, alertCard({ state: "unanswered" })]));
    // Never left the app: open until she closes it.
    await storage.saveConversation(chat("not-set-up", [asked, alertCard({ state: "not_set_up" })]));
    // Got it in Telegram: answered, though the card stands with its outcome.
    await storage.saveConversation(chat("telegram", [asked, alertCard({ state: "acknowledged", ackSource: "telegram" })]));
    // Not the server's card: a member cannot raise a bell by writing one.
    await storage.saveConversation(chat("forged", [asked, alertCard({ state: "waiting" }, {})]));
    // Her own words about an alert are no alert.
    await storage.saveConversation(chat("words", [{ ...asked, content: '"urgentAlert": {"id":"x","state":"waiting"}' }]));
    assert.deepEqual(await listed(), { calls: true, unanswered: true, "not-set-up": true, telegram: false, forged: false, words: false });
    await storage.saveConversation(chat("calls", [asked, alertCard({ state: "acknowledged", ackSource: "app", closedAt: "2026-11-01T10:03:00.000Z" })]));
    await storage.saveConversation(chat("not-set-up", [asked, alertCard({ state: "not_set_up", closedAt: "2026-11-01T10:03:00.000Z" })]));
    assert.deepEqual(await listed(), { calls: false, unanswered: true, "not-set-up": false, telegram: false, forged: false, words: false });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
