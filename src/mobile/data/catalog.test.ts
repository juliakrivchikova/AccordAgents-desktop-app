import assert from "node:assert/strict";
import test from "node:test";
import { HubUnreachableError } from "../../shared/hubDeviceClient";
import type { NewChatAnswer } from "../protocol/answers";
import { settled } from "../storage/memory.test-helpers";
import { createCatalog } from "./catalog";

const NONE: NewChatAnswer = { unavailable: "Open AccordAgents on your computer." };

const open = (answer: () => Promise<NewChatAnswer>) => {
  let asked = 0;
  const catalog = createCatalog({ newChat: () => {
    asked += 1;
    return answer();
  } }, () => true);
  return { catalog, asked: () => asked };
};

test("why there is no offer is asked anew each time New chat opens", async () => {
  const { catalog, asked } = open(async () => NONE);
  for (const _ of [1, 2]) {
    const close = catalog.followOffer();
    await settled();
    close();
  }
  assert.deepEqual([asked(), catalog.offer.get().answer], [2, NONE]);
});

test("an offer that did not come is asked again while New chat is open", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { catalog, asked } = open(() => Promise.reject(new HubUnreachableError("offline")));
  const close = catalog.followOffer();
  for (const ms of [5_000, 10_000]) {
    await settled();
    t.mock.timers.tick(ms);
  }
  await settled();
  close();
  t.mock.timers.tick(60_000);
  await settled();
  assert.equal(asked(), 3);
});
