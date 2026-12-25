import assert from "node:assert/strict";
import test from "node:test";
import { HubAnswerError } from "../../shared/hubDeviceClient";
import type { HubOp, HubOpResult } from "../../shared/hubOps";
import { LostKeyError } from "../protocol/failures";
import { memoryDatabase, settled } from "../storage/memory.test-helpers";
import type { Card } from "../protocol/cards";
import { answerCard, pinChat, sendMessage, stopTurn } from "./operations";
import { createQueue } from "./queue";

const taken = (ops: HubOp[]): HubOpResult[] => ops.map((op) => ({ opId: op.opId, status: "accepted", seq: 1 }));

const open = (sendOps: (ops: HubOp[]) => Promise<HubOpResult[]>) => {
  const database = memoryDatabase();
  const requests: string[][] = [];
  const queue = createQueue({
    database, isVisible: () => true, hubServer: "mine", handlesOf: () => [], log: { note: () => undefined },
    server: {
      sendOps: (ops) => {
        requests.push(ops.map((op) => op.opId));
        return sendOps(ops);
      },
      upload: async () => assert.fail("nothing to upload"),
      health: async () => assert.fail("nothing to upload")
    }
  });
  return { database, queue, requests };
};

test("what is gone from the phone is sent once, not over and over", async () => {
  const { database, queue, requests } = open(async (ops) => {
    database.rows("outbox").clear();
    // The same request without a pause would go on for ever.
    return requests.length > 3 ? Promise.reject(new HubAnswerError(503, "")) : taken(ops);
  });
  await queue.add(pinChat("chat", true));
  await settled();
  assert.deepEqual([requests.length, queue.state.get().entries], [1, []]);
  queue.stop();
});

const question = { id: "card", kind: "permission", conversationId: "chat", status: "pending", options: [] } as unknown as Card;
const say = (words: string) => answerCard(question, { questionAnswers: { token: { selectedLabels: [], other: words } } as never });

for (const { name, answered } of [
  { name: "taken", answered: taken },
  { name: "refused", answered: (ops: HubOp[]): HubOpResult[] => ops.map((op) => ({ opId: op.opId, status: "rejected", reason: "Too late." })) }
]) test(`a secret answer reaches the server and is gone from the phone once it is ${name}`, async () => {
  const sent: string[] = [];
  const { database, queue } = open(async (ops) => {
    sent.push(JSON.stringify(ops));
    return answered(ops);
  });
  await queue.add(say("hunter2"));
  assert.match(JSON.stringify([...database.rows("outbox").values()]), /hunter2/, "still owed, it outlives a restart");
  await settled();
  assert.match(sent.join(), /hunter2/);
  assert.doesNotMatch(JSON.stringify([[...database.rows("outbox").values()], queue.state.get()]), /hunter2/);
  assert.deepEqual(queue.state.get().entries.map(({ payload }) => "label" in payload && payload.label), ["Answered"], "how it read stays");
  queue.stop();
});

test("a secret she took back by another answer is gone too", async () => {
  const { database, queue } = open(() => Promise.reject(new HubAnswerError(503, "")));
  await queue.add(say("hunter2"));
  await queue.add(say("swordfish"));
  await settled();
  const kept = JSON.stringify([...database.rows("outbox").values()]);
  assert.deepEqual([kept.includes("hunter2"), kept.includes("swordfish")], [false, true]);
  queue.stop();
});

test("a secret the app before this one kept of a sent answer is gone after a start, one that still waits is not", async () => {
  const { database, queue } = open(async (ops) => taken(ops));
  const kept = (eventId: string, status: "acked" | "queued", words: string) =>
    ({ ...say(words)[0]!, eventId, status, order: 1, attempts: 1, updatedAt: new Date().toISOString(), hub: true, ops: 3, op: { opId: eventId, answer: words } });
  for (const entry of [kept("1", "acked", "hunter2"), kept("2", "queued", "swordfish")]) database.rows("outbox").set(entry.eventId, entry);
  await queue.load();
  const left = JSON.stringify([[...database.rows("outbox").values()], queue.state.get()]);
  assert.deepEqual([left.includes("hunter2"), left.includes("swordfish")], [false, true]);
  queue.stop();
});

test("a stopped queue sends nothing more", async () => {
  const { queue, requests } = open(async (ops) => taken(ops));
  queue.stop();
  await queue.add(pinChat("chat", true));
  queue.send();
  await settled();
  assert.deepEqual([requests.length, queue.state.get().entries.length], [0, 1]);
});

test("a message taken back from everyone it is for does not go, nor does what belongs to it", async () => {
  const { queue } = open(() => new Promise(() => undefined));
  const members = ["a", "b"].map((id) => ({ id, handle: id, mentionHandle: id, displayName: id, roleLabel: "", kind: "claude-code" as const }));
  const [message, line] = sendMessage({ id: "chat", members }, [], { content: "@a @b @nobody Go on" });
  await queue.add([message!, line!]);
  const statuses = () => queue.state.get().entries.map(({ kind, status }) => `${kind} ${status}`).sort();
  const stop = (participantId: string) => queue.add(stopTurn("chat", { runId: `turn-${participantId}`, messageId: message!.eventId, participantId }));
  await stop("a");
  assert.deepEqual(statuses(), ["message.created queued", "message.system queued", "turn.stop queued"]);
  await stop("b");
  assert.deepEqual(statuses(), ["message.created superseded", "message.system superseded", "turn.stop queued", "turn.stop queued"]);
  queue.stop();
});

for (const { name, error, tries } of [
  { name: "a server in trouble is asked again", error: new HubAnswerError(503, ""), tries: 2 },
  { name: "a phone that was removed waits for a new pairing", error: new HubAnswerError(401, `{"error":"This device is not on the hub's roster."}`), tries: 1 },
  { name: "so does one that lost its key", error: new LostKeyError(), tries: 1 }
]) test(name, async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { queue, requests } = open(() => Promise.reject(error));
  await queue.add(pinChat("chat", true));
  await settled();
  t.mock.timers.tick(2_000);
  await settled();
  queue.stop();
  assert.equal(requests.length, tries);
});

test("and asks nothing more, however often she returns", async () => {
  const { queue, requests } = open(() => Promise.reject(new HubAnswerError(401, `{"error":"This device is not on the hub's roster."}`)));
  await queue.add(pinChat("chat", true));
  // Also while the request that brings the word is on its way.
  queue.send();
  await settled();
  queue.send();
  await settled();
  assert.equal(requests.length, 1);
});
