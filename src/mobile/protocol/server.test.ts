import assert from "node:assert/strict";
import test from "node:test";
import { createHubDeviceIdentity } from "../../shared/hubDeviceClient";
import { settled } from "../storage/memory.test-helpers";
import { createServer } from "./server";

for (const [name, answer] of Object.entries({
  "an answer": Response.json({ ok: true, machines: [] }),
  "the news that it was removed": Response.json({ error: "This device is not on the hub's roster." }, { status: 401 })
})) test(`${name} that comes once the phone is closed reaches nobody`, async () => {
  const identity = await createHubDeviceIdentity();
  const heard: string[] = [];
  let isOver = false;
  const server = createServer({
    hubUrl: "https://hers.example", identity: async () => identity, onLost: () => heard.push("lost"), isOver: () => isOver,
    fetch: async () => {
      isOver = true;
      return answer;
    }
  });
  server.machines().then(() => heard.push("answer"), () => heard.push("failure"));
  for (let turn = 0; turn < 20; turn += 1) await settled();
  assert.ok(isOver);
  assert.deepEqual(heard, []);
});
