// Which member turns the phone counts as in progress, and the turn a running
// member opens on from the members sheet, worked out from rows the server
// delivered. Pure: the same module the shell loads, run under node.
import assert from "node:assert/strict";
import test from "node:test";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { runningTurns } = require("../src/mobile/mobile-running-turns.js");

const NOW = Date.parse("2026-09-19T12:00:00.000Z");
const at = (minutesAgo) => new Date(NOW - minutesAgo * 60_000).toISOString();
const chats = [
  { id: "c-polish", title: "PWA polish round" },
  { id: "c-cloud", title: "Cloud machine setup" }
];

const done = (id, conversationId, label, minutesAgo, extra = {}) => ({
  id: `${conversationId}:${id}`, sourceId: id, messageId: id, conversationId, role: "participant",
  participantLabel: label, content: `message ${id}`, status: "done", createdAt: at(minutesAgo), ...extra
});
const running = (id, conversationId, label, minutesAgo, extra = {}) => ({
  id: `${conversationId}:${id}`, conversationId, role: "participant", participantLabel: label,
  content: "Working", status: "pending", runId: `run-${id}`, createdAt: at(minutesAgo), ...extra
});

test("a run in progress is counted once per run and member, with the member's row over the early one", () => {
  const turns = runningTurns({
    chats,
    entries: [
      { id: "c-polish:run-1:participant", conversationId: "c-polish", role: "participant", content: "Running...", status: "pending", runId: "run-1", createdAt: at(3) },
      { id: "c-polish:run-1:@taylor", conversationId: "c-polish", role: "participant", participantLabel: "@taylor", content: "Reviewing the diff now.", status: "pending", runId: "run-1", createdAt: at(2) },
      { id: "c-cloud:run-2:@morgan", conversationId: "c-cloud", role: "participant", participantLabel: "@morgan", content: "@morgan is running...", status: "pending", runId: "run-2", createdAt: at(1) }
    ]
  });
  assert.deepEqual(turns.map((row) => [row.conversationId, row.handle, row.runId]), [
    ["c-cloud", "@morgan", "run-2"],
    ["c-polish", "@taylor", "run-1"]
  ]);
});

test("a running member opens on its turn in progress, not on its posts and not on a turn waiting behind it", () => {
  const turns = runningTurns({
    chats,
    entries: [
      running("turn", "c-polish", "@taylor", 30, { sourceId: "turn", messageId: "turn", threadRootId: "root" }),
      done("post", "c-polish", "@taylor", 5, { runId: "run-turn" }),
      running("waiting", "c-polish", "@taylor", 2, { sourceId: "waiting", messageId: "waiting" }),
      running("drew", "c-polish", "@drew", 1, { sourceId: "drew-turn", messageId: "drew-turn" })
    ]
  });
  assert.deepEqual(
    turns.map((row) => [row.handle, row.runId, row.openMessageId, row.openThreadRootId]),
    [
      ["@drew", "run-drew", "drew-turn", undefined],
      ["@taylor", "run-waiting", "turn", "root"],
      ["@taylor", "run-turn", "turn", "root"]
    ]
  );
});

test("a turn this phone still holds as running after the member finished a later one is not the one opened", () => {
  const turns = runningTurns({
    chats,
    entries: [
      // The phone never heard run "old" end; the member has since finished a later turn.
      running("old", "c-polish", "@taylor", 300, { sourceId: "old", messageId: "old" }),
      done("later-answer", "c-polish", "@taylor", 200, { runId: "run-later" }),
      running("now", "c-polish", "@taylor", 20, { sourceId: "now", messageId: "now" }),
      done("now-post", "c-polish", "@taylor", 5, { runId: "run-now" })
    ],
    // The chat is running again, so the old row stays counted.
    isRunKnownLive: () => true
  });
  const opened = Object.fromEntries(turns.map((row) => [row.runId, row.openMessageId]));
  assert.deepEqual(opened, { "run-old": "now", "run-now": "now" });
});

test("two pending rows of one run, and a row with no start time, follow the desktop's rule", () => {
  const turns = runningTurns({
    chats,
    entries: [
      running("no-time", "c-polish", "@taylor", 0, { sourceId: "no-time", messageId: "no-time", runId: "r0", createdAt: "" }),
      running("first", "c-polish", "@taylor", 10, { sourceId: "first", messageId: "first", runId: "r1" }),
      running("second", "c-polish", "@taylor", 5, { sourceId: "second", messageId: "second", runId: "r1" })
    ]
  });
  assert.ok(turns.length > 0);
  for (const row of turns) assert.equal(row.openMessageId, "first");
});

test("a run that names nobody yet is counted, and names no turn to open", () => {
  const turns = runningTurns({
    chats,
    entries: [{ id: "c-polish:r", sourceId: "r", conversationId: "c-polish", role: "participant", content: "Running...", status: "pending", runId: "r", createdAt: at(1) }]
  });
  assert.deepEqual(turns.map((row) => [row.handle, row.openMessageId]), [["", undefined]]);
});

test("an early row under another key goes once the chat has a member's run", () => {
  const turns = runningTurns({
    chats,
    entries: [
      { id: "c-polish:e1", conversationId: "c-polish", role: "participant", content: "Running...", status: "pending", mobileEventId: "e1", createdAt: at(3) },
      running("1", "c-polish", "@taylor", 2)
    ]
  });
  assert.deepEqual(turns.map((row) => row.handle), ["@taylor"]);
});

test("a run this phone saw end is not counted as running", () => {
  const turns = runningTurns({
    chats,
    entries: [
      running("1", "c-polish", "@taylor", 2),
      done("partial", "c-polish", "@taylor", 1, { runId: "run-1" }),
      running("9", "c-cloud", "@morgan", 2)
    ],
    isRunSettled: (runId) => runId === "run-9"
  });
  assert.deepEqual(turns.map((row) => row.runId), ["run-1"]);
});

test("a row still in progress from before a chat list that says nothing runs there is not counted", () => {
  const turns = runningTurns({
    chats: [
      { id: "c-polish", title: "PWA polish round", running: false },
      { id: "c-cloud", title: "Cloud machine setup", running: true },
      { id: "c-new", title: "New chat", running: false },
      { id: "c-machine", title: "Machine chat", running: false }
    ],
    chatListAt: at(10),
    entries: [
      // Reached the phone 60 minutes ago; the list 50 minutes later says nothing runs.
      running("p", "c-polish", "@taylor", 60, { receivedAt: at(60) }),
      running("c", "c-cloud", "@taylor", 60, { receivedAt: at(60) }),
      // Reached the phone after the list was taken: the list cannot speak for it,
      // even though the desktop stamped it long ago.
      running("n", "c-new", "@taylor", 90, { receivedAt: at(2) }),
      // This phone started it on a machine itself and knows it is going.
      running("m", "c-machine", "@taylor", 60, { receivedAt: at(60) })
    ],
    isRunKnownLive: (runId) => runId === "run-m"
  });
  assert.deepEqual(turns.map((row) => row.conversationId).sort(), ["c-cloud", "c-machine", "c-new"]);
});

test("only chats in the list are looked at; with no list, nothing is", () => {
  const entries = [running("1", "c-polish", "@taylor", 2), running("2", "c-gone", "@drew", 1)];
  assert.deepEqual(runningTurns({ chats, entries }).map((row) => row.conversationId), ["c-polish"]);
  assert.deepEqual(runningTurns({ entries }), []);
});
