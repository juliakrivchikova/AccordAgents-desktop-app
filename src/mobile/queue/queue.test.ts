import assert from "node:assert/strict";
import test from "node:test";
import { HubAnswerError } from "../../shared/hubDeviceClient";
import type { HubOp, HubOpResult } from "../../shared/hubOps";
import { LostKeyError } from "../protocol/failures";
import { memoryDatabase, settled } from "../storage/memory.test-helpers";
import { pinChat } from "./operations";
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

test("a stopped queue sends nothing more", async () => {
  const { queue, requests } = open(async (ops) => taken(ops));
  queue.stop();
  await queue.add(pinChat("chat", true));
  queue.send();
  await settled();
  assert.deepEqual([requests.length, queue.state.get().entries.length], [0, 1]);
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
