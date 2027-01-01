import { shareRefreshData } from "./share-refresh-data";
import assert from "node:assert/strict";
import test from "node:test";

import type { ChatMessage, Conversation, ConversationSummary, ConversationUpdate } from "../../shared/types";
import { RECENT_CHAT_LIMIT, archivedChatSummaries, buildProjectSessionGroups, pinnedChatSummaries, projectChatSummaries, recentChatSummaries, upsertConversationSummary, withPinnedState } from "./conversation-summaries";
import { flushLastViewedAt, persistLastViewedAt, readLastViewedAtFromStorage, schedulePersistLastViewedAt } from "./storage";
import { MAIN_SESSION_ROLE_ID } from "../../shared/mainSession";
import { chatActivityIso } from "../../shared/chatLastMessage";

// The chat list row shows work while a run of this device is in the chat, and
// also while a member's reply has not ended anywhere — a machine member's turn
// asked from the phone leaves no run here, only its reply. Only a run of this
// device blocks what a run blocks (`running`).
const asked: ChatMessage = { id: "asked", role: "user", content: "@victor go", createdAt: "2026-11-01T10:00:00.000Z", status: "done" };
const replying: ChatMessage = {
  id: "reply", role: "participant", participantId: "victor", content: "", createdAt: "2026-11-01T10:00:01.000Z", status: "pending",
  metadata: { runId: "turn-asked-victor" }
};

function chat(messages: ChatMessage[], metadata: Record<string, unknown> = {}): Conversation {
  return {
    id: "chat-1", title: "Chat", kind: "chat", createdAt: "2026-11-01T09:00:00.000Z", updatedAt: "2026-11-01T10:00:02.000Z",
    findings: [], messages, metadata: { participantSessions: [], running: false, ...metadata } as Conversation["metadata"]
  };
}

const stateOf = (conversation: ConversationUpdate): { running: boolean; replyPending: boolean } => {
  const summary = upsertConversationSummary([], conversation)[0];
  return { running: summary?.running === true, replyPending: summary?.replyPending === true };
};
const replyPendingOf = (conversation: ConversationUpdate): boolean => stateOf(conversation).replyPending;

test("a full update with a member's reply not ended shows it, with no run of this device", () => {
  assert.deepEqual(stateOf(chat([asked, replying])), { running: false, replyPending: true });
  assert.deepEqual(stateOf(chat([asked, { ...replying, status: "done", content: "Done." }])), { running: false, replyPending: false });
  assert.deepEqual(stateOf(chat([asked], { activeRunIds: ["run-here"] })), { running: true, replyPending: false }, "a run of this device");
});

test("a delta is read for the whole chat, not only for the messages it carries", () => {
  const later: ChatMessage = { id: "later", role: "user", content: "meanwhile", createdAt: "2026-11-01T10:00:02.000Z", status: "done" };
  const delta = (replyPending: boolean | undefined): ConversationUpdate => ({
    ...chat([later]),
    messageDelta: { totalMessages: 3, tailCount: 1, removedIds: [], ...(replyPending === undefined ? {} : { replyPending }) }
  });
  assert.equal(replyPendingOf(delta(true)), true, "the pending reply is outside the carried window");
  assert.equal(replyPendingOf(delta(false)), false);
  assert.equal(replyPendingOf({ ...delta(false), messages: [replying] }), true, "a carried pending reply counts as well");
  // A delta that does not say (none is made so now) is read from what it carries.
  assert.equal(replyPendingOf(delta(undefined)), false);
  assert.equal(replyPendingOf({ ...delta(undefined), messages: [replying] }), true);
});

// Pinned and Recents above the projects (the User, 2026-11-15).
function listed(id: string, updatedAt: string, extra: Partial<ConversationSummary> = {}): ConversationSummary {
  return { id, title: id, kind: "chat", createdAt: "2026-11-01T09:00:00.000Z", updatedAt, ...extra };
}

test("Pinned lists the newest created chats first, regardless of pin time or activity", () => {
  const summaries = [
    listed("late-pin", "2026-11-15T10:00:00.000Z", { pinned: true, pinnedAt: "2026-11-15T09:00:00.000Z" }),
    listed("early-pin", "2026-11-14T10:00:00.000Z", { createdAt: "2026-11-04T10:00:00.000Z", pinned: true, pinnedAt: "2026-11-14T09:00:00.000Z" }),
    listed("newest", "2026-11-12T10:00:00.000Z", { createdAt: "2026-11-12T09:00:00.000Z", pinned: true }),
    listed("archived-pin", "2026-11-15T11:00:00.000Z", { pinned: true, pinnedAt: "2026-11-13T09:00:00.000Z", archived: true }),
    listed("plain", "2026-11-15T12:00:00.000Z")
  ];
  assert.deepEqual(pinnedChatSummaries(summaries).map((summary) => summary.id), ["newest", "early-pin", "late-pin"]);
});

test("Projects keep their places and list their newest created chats first", () => {
  const at = (day: number): string => `2026-11-${String(day).padStart(2, "0")}T10:00:00.000Z`;
  const summaries = [
    listed("a-new", at(5), { repoPath: "/a", createdAt: at(4), lastMessageAt: at(5) }),
    listed("a-old", at(20), { repoPath: "/a", createdAt: at(1), lastMessageAt: at(20) }),
    listed("b-first", at(25), { repoPath: "/b", createdAt: at(2), archived: true }),
    listed("b-working", at(26), { repoPath: "/b", createdAt: at(10) }),
    listed("c-new-project", at(3), { repoPath: "/c", createdAt: at(3) })
  ];
  const groups = buildProjectSessionGroups(summaries);
  assert.deepEqual(groups.map((group) => group.repoPath), ["/a", "/b", "/c"], "by first appearance, the archived chat still holding /b's place");
  assert.deepEqual(groups[0]!.sessions.map((summary) => summary.id), ["a-new", "a-old"]);
  assert.deepEqual(projectChatSummaries(summaries, "/a", 1).map((summary) => summary.id), ["a-old"], "New chat offers the chat in the folder with the newest message");
  const saved = summaries.map((summary) => summary.id === "a-new" ? { ...summary, updatedAt: at(28) } : summary);
  assert.deepEqual(projectChatSummaries(saved, "/a", 1).map((summary) => summary.id), ["a-old"], "not the one saved last");
});

test("Archived lists the newest created chats first, regardless of later activity", () => {
  const summaries = [
    listed("old", "2026-11-20T10:00:00.000Z", { archived: true }),
    listed("new", "2026-11-12T10:00:00.000Z", { createdAt: "2026-11-12T09:00:00.000Z", archived: true }),
    listed("active", "2026-11-21T10:00:00.000Z")
  ];
  assert.deepEqual(archivedChatSummaries(summaries).map((summary) => summary.id), ["new", "old"]);
});

test("Recents lists the chats with the newest messages of every project, pinned ones included, at most ten", () => {
  const summaries = Array.from({ length: 25 }, (_, index) => {
    const at = new Date(Date.parse("2026-11-01T00:00:00.000Z") + index * 60_000).toISOString();
    return listed(`chat-${index}`, at, {
      lastMessageAt: at, repoPath: index % 2 ? "/a" : "/b", ...(index === 24 ? { pinned: true, pinnedAt: "2026-11-15T00:00:00.000Z" } : {}), ...(index === 23 ? { archived: true } : {})
    });
  });
  const recents = recentChatSummaries(summaries);
  assert.equal(RECENT_CHAT_LIMIT, 10);
  assert.equal(recents.length, 10);
  assert.deepEqual(recents.slice(0, 3).map((summary) => summary.id), ["chat-24", "chat-22", "chat-21"], "newest first, pinned too, archived never");
});

test("a chat's pin state is taken without its other fields, and a full update carries it with the waiting mark", () => {
  const base = listed("chat-1", "2026-11-15T10:00:00.000Z", { running: true, waitingChoice: true });
  const pinned = withPinnedState(base, true, "2026-11-15T11:00:00.000Z");
  assert.deepEqual([pinned.pinned, pinned.pinnedAt, pinned.running, pinned.waitingChoice, pinned.updatedAt], [true, "2026-11-15T11:00:00.000Z", true, true, base.updatedAt]);
  const unpinned = withPinnedState(pinned, false, "2026-11-15T12:00:00.000Z");
  assert.deepEqual([unpinned.pinned, unpinned.pinnedAt], [undefined, undefined]);

  const asking: ChatMessage = {
    id: "ask", role: "participant", participantId: "victor", content: "Pick one.", createdAt: "2026-11-01T10:00:03.000Z", status: "done",
    metadata: { pendingChoice: { id: "c", title: "Which?", question: "Which?", options: [{ id: "a", label: "A" }], status: "pending" } }
  };
  const full = upsertConversationSummary([], chat([asked, asking], { pinned: true, pinnedAt: "2026-11-15T11:00:00.000Z" }))[0];
  assert.deepEqual([full.pinned, full.pinnedAt, full.waitingChoice], [true, "2026-11-15T11:00:00.000Z", true]);
  const block = (status: string) => ({ pendingAppToolApprovals: [{ id: "q", status }] }) as unknown as Conversation["metadata"];
  assert.deepEqual(["pending", "approved"].map((status) => upsertConversationSummary([], chat([asked], block(status)))[0].waitingChoice), [true, undefined], "a card that blocks a task");
  // A delta speaks for the whole chat: the card may be older than what it carries.
  const delta: ConversationUpdate = { ...chat([asked]), messageDelta: { totalMessages: 300, tailCount: 1, removedIds: [], waitingChoice: true } };
  assert.equal(upsertConversationSummary([], delta)[0].waitingChoice, true);
  const answered: ConversationUpdate = { ...chat([asked, asking]), messageDelta: { totalMessages: 300, tailCount: 2, removedIds: [], waitingChoice: false } };
  assert.equal(upsertConversationSummary([], answered)[0].waitingChoice, undefined);
});


test("a live update says when the chat's work is all held up by her cards, and when it works again", () => {
  const question = (status: string) => ({ id: "q", requesterParticipantId: "victor", toolName: "app_tool_permission", status, createdAt: "2026-11-01T10:00:02.000Z" });
  const held = (status: string) => chat([asked, replying], {
    participants: [{ id: "victor", handle: "victor" }], activeRunIds: ["turn-asked-victor"],
    activeRunParticipantIdsByRunId: { "turn-asked-victor": "victor" }, running: true, pendingAppToolApprovals: [question(status)]
  });
  const full = upsertConversationSummary([], held("pending"))[0];
  assert.deepEqual([full.running, full.replyPending, full.waitsForUser], [true, true, true], "a full update reads the whole chat");
  assert.equal(upsertConversationSummary([], held("approved"))[0].waitsForUser, undefined, "answered");
  // A delta speaks for the whole chat: the reply may be older than what it carries.
  const delta: ConversationUpdate = { ...held("pending"), messages: [asked], messageDelta: { totalMessages: 300, tailCount: 1, removedIds: [], replyPending: true, waitsForUser: true } };
  assert.equal(upsertConversationSummary([], delta)[0].waitsForUser, true);
  const answered: ConversationUpdate = { ...delta, messageDelta: { ...delta.messageDelta!, waitsForUser: false } };
  assert.equal(upsertConversationSummary([], answered)[0].waitsForUser, undefined);
});

test("a live update rings the chat's bell while an urgent alert stands open, and a save without messages keeps it", () => {
  const card = (state: string, closedAt?: string): ChatMessage => ({
    id: "alert", role: "participant", participantId: "victor", content: "Prod is down.", createdAt: "2026-12-09T06:00:02.000Z", status: "done",
    metadata: { serverWriter: "server", urgentAlert: { id: "a1", state, createdAt: "2026-12-09T06:00:02.000Z", calls: [], phone: true, callMode: "keypad", ...(closedAt ? { closedAt } : {}) } } as ChatMessage["metadata"]
  });
  let list = upsertConversationSummary([], chat([asked, card("calling")]));
  assert.equal(list[0].openUrgentAlert, true);
  list = upsertConversationSummary(list, { ...chat([asked]), messages: [] });
  assert.equal(list[0].openUrgentAlert, true, "a save that carries no message keeps the bell");
  const delta: ConversationUpdate = { ...chat([]), messageDelta: { totalMessages: 2, tailCount: 0, removedIds: [], openUrgentAlert: false } };
  list = upsertConversationSummary(list, delta);
  assert.equal(list[0].openUrgentAlert, undefined, "a delta speaks for the whole chat");
  assert.equal(upsertConversationSummary([], chat([asked, card("acknowledged", "2026-12-09T06:03:00.000Z")]))[0].openUrgentAlert, undefined, "Got it");
});

test("a live update names the chat's main session and its members as the stored list does", () => {
  const member = (id: string, kind: string, roleConfigId: string) => ({ id, handle: id, kind, roleConfigId, taskTitle: `${id}'s task` });
  const kindOf = (metadata: Record<string, unknown>) => upsertConversationSummary([], chat([asked], metadata))[0]?.mainSessionKind;
  // By role, not by position: the main session here runs on Antigravity, its member on Codex.
  assert.equal(kindOf({ participants: [member("worker", "codex-cli", "engineer"), member("main", "gemini-cli", MAIN_SESSION_ROLE_ID)], mainSessionParticipantId: "main" }), "gemini-cli");
  const [listed] = upsertConversationSummary([], chat([asked], { participants: [member("main", "gemini-cli", MAIN_SESSION_ROLE_ID)] }));
  assert.deepEqual([listed.mainSessionId, listed.chatParticipants], ["main", [{ id: "main", handle: "main", kind: "gemini-cli", taskTitle: "main's task" }]]);
  assert.equal(kindOf({ participants: [member("assistant", "codex-cli", "chat-assistant")] }), undefined, "a classic chat with its Assistant");
});

// Only her message, a member's finished reply or a member's post moves a chat
// in Recents (the User, 2026-12-03). The run's heartbeat saved every chat at
// work every 15 s with one time, and three chats at work kept trading places.
test("Recents ranks chats by their last message: a save of a chat at work moves nothing, a finished reply moves it up", () => {
  const at = (minute: number): string => `2026-12-03T10:${String(minute).padStart(2, "0")}:00.000Z`;
  const working = (id: string, sentAt: number): Conversation => ({
    ...chat([{ ...asked, id: `${id}-asked`, createdAt: at(sentAt) }, { ...replying, id: `${id}-reply`, createdAt: at(sentAt) }]),
    id, title: id, updatedAt: at(sentAt)
  });
  let list: ConversationSummary[] = [];
  for (const [id, sentAt] of [["a", 1], ["b", 2], ["c", 3]] as const) list = upsertConversationSummary(list, working(id, sentAt));
  const order = (): string[] => recentChatSummaries(list).map((summary) => summary.id);
  assert.deepEqual(order(), ["c", "b", "a"], "by when she wrote");
  // The heartbeat: each chat saved again at one later time, its messages as they were.
  const beat = (id: string, sentAt: number, updatedAt: string): ConversationUpdate => ({
    ...working(id, sentAt), updatedAt, messages: [], messageDelta: { totalMessages: 2, tailCount: 0, removedIds: [], replyPending: true, lastMessageAt: at(sentAt) }
  });
  list = upsertConversationSummary(list, beat("a", 1, at(30)));
  list = upsertConversationSummary(list, beat("b", 2, at(30)));
  assert.deepEqual(order(), ["c", "b", "a"], "a save moves no chat");
  // A save that carries no message at all keeps what the list had.
  list = upsertConversationSummary(list, { ...working("a", 1), updatedAt: at(31), messages: [] });
  assert.deepEqual(order(), ["c", "b", "a"]);
  // a's reply ends after 40 minutes of work: a goes up.
  const finished: ConversationUpdate = {
    ...working("a", 1), updatedAt: at(41),
    messages: [{ ...asked, id: "a-asked", createdAt: at(1) }, { ...replying, id: "a-reply", createdAt: at(1), status: "done", content: "Done.", metadata: { workedMs: 40 * 60_000 } }]
  };
  list = upsertConversationSummary(list, finished);
  assert.equal(list.find((summary) => summary.id === "a")?.lastMessageAt, at(41));
  assert.deepEqual(order(), ["a", "c", "b"], "a finished reply moves its chat up");
  // A chat with no message yet stands by its creation.
  const fresh = listed("fresh", at(50), { createdAt: at(5) });
  assert.deepEqual(recentChatSummaries([...list, fresh]).map((summary) => summary.id), ["a", "fresh", "c", "b"]);
  // Two chats whose last messages share one moment keep their places when a
  // member renames one of them mid-turn.
  const twins = [listed("x", at(52), { title: "Zeta", createdAt: at(2), lastMessageAt: at(51) }), listed("y", at(52), { title: "Alpha", createdAt: at(3), lastMessageAt: at(51) })];
  assert.deepEqual(recentChatSummaries(twins).map((summary) => summary.id), ["y", "x"], "the newer made first");
  const renamed = twins.map((summary) => (summary.id === "y" ? { ...summary, title: "Zzz renamed" } : summary));
  assert.deepEqual(recentChatSummaries(renamed).map((summary) => summary.id), ["y", "x"], "a new title moves no chat");
  // A delta that says the whole chat has no such message any more (her only
  // one taken back) is believed, not filled in from the list.
  const emptied: ConversationUpdate = { ...working("c", 3), messages: [], messageDelta: { totalMessages: 0, tailCount: 0, removedIds: ["c-asked", "c-reply"] } };
  assert.equal(upsertConversationSummary(list, emptied).find((summary) => summary.id === "c")?.lastMessageAt, undefined);
});

test("upsertConversationSummary keeps array identity when no visible sidebar field changed", () => {
  const initial = upsertConversationSummary([], chat([asked]));
  // Identical visible fields and same compact relative-time bucket: returns exact same reference.
  const unchanged = upsertConversationSummary(initial, { ...chat([asked]), updatedAt: "2026-11-01T10:00:05.000Z" });
  assert.equal(unchanged, initial);
  // Changing a visible field (title) produces a new array without breaking order.
  const renamed = upsertConversationSummary(initial, { ...chat([asked]), title: "Renamed" });
  assert.notEqual(renamed, initial);
  assert.equal(renamed[0]?.title, "Renamed");
});

test("a save of a chat does not change the time its row shows: that is its last message's (the User, 2026-12-13)", () => {
  const initial = upsertConversationSummary([], { ...chat([asked, replying]), id: "t", updatedAt: "2026-11-01T10:00:00.000Z" });
  const shown = chatActivityIso(initial[0]!);
  // A heartbeat hours later, the same messages.
  const saved = upsertConversationSummary(initial, { ...chat([asked, replying]), id: "t", updatedAt: "2026-11-01T14:00:00.000Z", messages: [], messageDelta: { totalMessages: 2, tailCount: 0, removedIds: [], replyPending: true, lastMessageAt: initial[0]!.lastMessageAt } });
  assert.equal(chatActivityIso(saved[0]!), shown);
  assert.equal(saved, initial, "and nothing is drawn again");
  assert.equal(chatActivityIso({ createdAt: "2026-11-01T09:00:00.000Z" }), "2026-11-01T09:00:00.000Z", "a chat with no message stands by its creation");
});

test("debounced lastViewedAt persistence coalesces writes, flushes cleanly, and yields to immediate persist", () => {
  const store = new Map<string, string>();
  let writes = 0;
  const previousWindow = (globalThis as { window?: unknown }).window;
  (globalThis as { window?: unknown }).window = {
    localStorage: {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => { writes += 1; store.set(key, String(value)); },
      removeItem: (key: string) => { store.delete(key); }
    }
  };
  try {
    schedulePersistLastViewedAt({ "chat-1": "2026-12-07T10:00:01.000Z" });
    schedulePersistLastViewedAt({ "chat-1": "2026-12-07T10:00:05.000Z" });
    assert.equal(writes, 0, "rapid viewed updates wait for debounce");
    flushLastViewedAt();
    assert.equal(writes, 1, "flush persists the latest viewed map once");
    assert.deepEqual(readLastViewedAtFromStorage(), { "chat-1": "2026-12-07T10:00:05.000Z" });

    // Immediate persist (e.g. after deleting a chat) supersedes any queued debounced map.
    schedulePersistLastViewedAt({ "chat-1": "2026-12-07T10:00:06.000Z", "chat-2": "2026-12-07T10:00:06.000Z" });
    persistLastViewedAt({ "chat-1": "2026-12-07T10:00:06.000Z" });
    flushLastViewedAt();
    assert.deepEqual(readLastViewedAtFromStorage(), { "chat-1": "2026-12-07T10:00:06.000Z" });
  } finally {
    flushLastViewedAt();
    (globalThis as { window?: unknown }).window = previousWindow;
  }
});

test("a settings refresh keeps unchanged nested data and clears properties removed by the service", () => {
  const before = { members: [{ name: "one", plugin: { scope: "chat" } }], config: { enabled: true } };
  assert.equal(shareRefreshData(before, structuredClone(before)), before);
  const next = { members: [{ name: "two", plugin: { scope: "chat" } }], config: { enabled: true } };
  const shared = shareRefreshData(before, next);
  assert.equal(shared.config, before.config);
  assert.notEqual(shared.members, before.members);
  assert.equal(shared.members[0].plugin, before.members[0].plugin);
  assert.deepEqual(shareRefreshData<object>(before, { members: [] }), { members: [] });
});
