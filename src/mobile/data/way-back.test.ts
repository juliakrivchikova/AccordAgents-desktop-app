import assert from "node:assert/strict";
import test from "node:test";
import type { QueueEntry } from "../queue/entry";
import { memoryLocal } from "../storage/memory.test-helpers";
import { createStore } from "./store";
import { keepWayBack } from "./way-back";

test("an answer without words, which the old app made of an older one, does not stop the start", () => {
  const local = memoryLocal();
  const answer = { eventId: "e", conversationId: "c", createdAt: "at", kind: "card.answer", payload: { cardId: "card", cardKind: "permission", answer: { decision: "allow" } }, status: "acked", order: 1, attempts: 1, updatedAt: "at", hub: true, ops: 3 } satisfies QueueEntry;
  keepWayBack({ local, deviceId: "d", openedAt: "at", list: createStore({ load: { state: "idle" } }), queue: createStore({ entries: [answer] }) });
  assert.deepEqual(local.kept.answeredCards, { card: { at: "at", eventId: "e", operationId: "e" } });
});
