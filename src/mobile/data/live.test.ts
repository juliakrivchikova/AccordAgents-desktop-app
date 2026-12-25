import assert from "node:assert/strict";
import test from "node:test";
import { HubAnswerError } from "../../shared/hubDeviceClient";
import { settled } from "../storage/memory.test-helpers";
import { createLive } from "./live";
import type { ChatPage } from "./page";

for (const { name, status, tries } of [
  { name: "a refusal ends the asking for live words until the chat is read again", status: 404, tries: [1, 2] },
  { name: "a server in trouble is asked on", status: 503, tries: [3, 6] }
]) test(name, async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const read = (): ChatPage => ({ conversationId: "c", cards: [], askedAt: "", events: [{ id: "r", role: "participant", content: "", status: "pending", createdAt: "" }] });
  let page = read();
  let asked = 0;
  const stop = createLive({ isVisible: () => true, openPage: () => page, server: { progress: async () => {
    asked += 1;
    throw new HubAnswerError(status, "");
  } } }).start();
  const threeTurns = async (): Promise<number> => {
    for (let turn = 0; turn < 3; turn += 1) {
      t.mock.timers.tick(1_500);
      await settled();
    }
    return asked;
  };
  const before = await threeTurns();
  page = read();
  assert.deepEqual([before, await threeTurns()], tries);
  stop();
});
