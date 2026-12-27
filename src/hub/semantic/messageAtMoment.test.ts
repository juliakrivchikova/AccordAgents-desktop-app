import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { StorageService } from "../../main/services/storage";
import { messageAtMoment, messageSettledBefore, messageSettledBeforeSql } from "../../main/services/messageAtMoment";
import type { ChatMessage, ChatMessageMetadata, Conversation } from "../../shared/types";

// A message as it stood at a past moment (a read or search with `before`):
// only what existed then, and nothing the stored message cannot tell
// (@main for the User, 2026-12-20).

const B = Date.UTC(2026, 11, 1, 10, 30);
const iso = (ms: number): string => new Date(ms).toISOString();
const BOUND = iso(B);

function message(id: string, createdAt: number, extra: Partial<ChatMessage> & { metadata?: Partial<ChatMessageMetadata> & Record<string, unknown> } = {}): ChatMessage {
  return { id, role: "participant", participantId: "p1", participantLabel: "@taylor", content: id, createdAt: iso(createdAt), status: "done", ...extra } as ChatMessage;
}

/** Each message, and whether it stood complete strictly before B. */
const CASES: Array<[ChatMessage, boolean]> = [
  [message("user-before", B - 1, { role: "user", participantId: undefined }), true],
  [message("user-at", B, { role: "user", participantId: undefined }), false],
  // A turn ends at its start plus workedMs: strictly before the bound, or it was still being written.
  [message("reply-ended-before", B - 10_000, { metadata: { runId: "r1", workedMs: 9_999 } }), true],
  [message("reply-ended-at", B - 10_000, { metadata: { runId: "r2", workedMs: 10_000 } }), false],
  [message("reply-ended-after", B - 10_000, { metadata: { runId: "r3", workedMs: 10_001 } }), false],
  // A reply that waited in the queue counts from its turn's start, not from its creation.
  [message("queued-ended-at", B - 60_000, { metadata: { runId: "r4", turnStartedAt: iso(B - 5_000), workedMs: 5_000 } }), false],
  [message("queued-ended-before", B - 60_000, { metadata: { runId: "r5", turnStartedAt: iso(B - 5_000), workedMs: 4_999 } }), true],
  [message("queued-unreadable-start", B - 60_000, { metadata: { runId: "r6", turnStartedAt: "soon", workedMs: 1 } }), false],
  [message("still-running", B - 60_000, { status: "pending", metadata: { runId: "r7" } }), false],
  // A turn reply whose end was not recorded (one that went on in the next reply, one that failed): unknown.
  [message("turn-goes-on", B - 60_000, { metadata: { runId: "r8", turnContinues: true } }), false],
  [message("turn-failed", B - 60_000, { status: "error", metadata: { runId: "r9" } }), false],
  [message("worked-as-text", B - 60_000, { metadata: { runId: "r10", workedMs: "5" } as never }), false],
  [message("worked-negative", B - 60_000, { metadata: { runId: "r11", workedMs: -1 } }), false],
  // A post or a request is written at once.
  [message("post", B - 1, { metadata: { runId: "r12", appMessageSource: "app_chat_send_message" } }), true],
  [message("request", B - 1, { metadata: { participantRequest: { id: "q", items: [] } } as never }), true],
  [message("system-line", B - 1, { role: "system", metadata: { runId: "r13" } }), true],
  // Her queued message edited later holds the later words.
  [message("edited-at", B - 60_000, { role: "user", metadata: { editedAt: BOUND } }), false],
  [message("edited-before", B - 60_000, { role: "user", metadata: { editedAt: iso(B - 1) } }), true],
  [message("edited-unreadable", B - 60_000, { role: "user", metadata: { editedAt: 5 } as never }), false]
];

test("a message stands complete before a moment by one rule, in the code and in SQL, to the millisecond", async (t) => {
  for (const [item, settled] of CASES) assert.equal(messageSettledBefore(item, BOUND), settled, item.id);
  const dir = await mkdtemp(path.join(tmpdir(), "message-at-moment-"));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const storage = new StorageService({ dbPath: path.join(dir, "hub.sqlite3"), sqliteExecutable: "sqlite3" });
  await storage.init();
  await storage.saveConversation({ id: "c", title: "C", kind: "chat", createdAt: iso(B - 120_000), updatedAt: iso(B),
    messages: CASES.map(([item]) => item), findings: [], metadata: { participants: [] } } as unknown as Conversation);
  // A row whose payload is not JSON is not one, and fails nothing; both sides of every bound the cases sit on.
  await storage.sqlExecutor().runSql(`insert into conversation_messages (conversation_id, sequence, message_id, created_at, payload_json) values ('c', 999, 'broken', '${iso(B - 60_000)}', '{"role":');`);
  for (const bound of [B - 1, B, B + 1, B + 2]) {
    const rows = await storage.sqlExecutor().queryJson<{ id: string }>(
      `select message_id as id from conversation_messages m where ${messageSettledBeforeSql("m", iso(bound))} order by sequence;`);
    assert.deepEqual(rows.map((row) => row.id), CASES.map(([item]) => item).filter((item) => messageSettledBefore(item, iso(bound))).map((item) => item.id), iso(bound));
  }
});

test("as it stood: a card closed at or after the moment, or asked then, is open or not there; reactions of then; nothing of what came since", () => {
  const card = { id: "k", title: "Pick", question: "Which?", options: [{ id: "a", label: "A" }], askedAt: iso(B - 60_000) };
  const choice = (extra: Record<string, unknown>) => messageAtMoment(message("card", B - 60_000, { metadata: { workedMs: 1, pendingChoice: { ...card, ...extra } } as never }), BOUND).metadata?.pendingChoice;
  // Cancelled or expired: every time it was closed at must be known and earlier.
  assert.deepEqual([choice({ status: "cancelled", cancelledAt: iso(B - 1), expiredAt: iso(B - 1) })?.status, choice({ status: "cancelled", cancelledAt: iso(B - 1), expiredAt: BOUND })?.status,
    choice({ status: "cancelled" })?.status, choice({ status: "selected", selectedOptionId: "a", note: "later", selectedAt: BOUND })], ["cancelled", "pending", "pending", { ...card, status: "pending" }]);
  assert.equal(choice({ askedAt: BOUND, status: "pending" }), undefined);
  const user = (at?: string) => ({ actorId: "u", actorLabel: "User", actorKind: "user", ...(at ? { at } : {}) });
  const reacted = messageAtMoment(message("liked", B - 60_000, { metadata: { workedMs: 1, reactions: { "👍": [user(iso(B - 1)), user(BOUND)], "🎉": [user(iso(B + 1))], "👀": [user()] } } as never }), BOUND);
  assert.deepEqual(reacted.metadata?.reactions, { "👍": [user(iso(B - 1))] });
  // What the stored message holds since (where its turns ran, how its approvals went) is not given either.
  const kept = messageAtMoment(message("kept", B - 60_000, { metadata: { workedMs: 1, threadId: "t", serverTurns: { p1: { runId: "r", state: "finished" } },
    machineOutcome: { runId: "r", status: "done" }, pendingMentions: [{ targetParticipantId: "p2", targetHandle: "sam", status: "approved", approvedAt: BOUND }] } as never }), BOUND);
  assert.deepEqual(kept.metadata, { threadId: "t", workedMs: 1, pendingMentions: [{ targetParticipantId: "p2", targetHandle: "sam", status: "pending" }] });
});
