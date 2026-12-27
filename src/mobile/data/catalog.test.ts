import assert from "node:assert/strict";
import test from "node:test";
import { HubUnreachableError } from "../../shared/hubDeviceClient";
import type { NewChatAnswer } from "../protocol/answers";
import { settled } from "../storage/memory.test-helpers";
import { createCatalog } from "./catalog";

const NONE: NewChatAnswer = { unavailable: "Open AccordAgents on your computer." };

// What the page listens to.
Object.assign(globalThis, { document: new EventTarget(), window: new EventTarget() });

const open = (answer: () => Promise<NewChatAnswer>, isVisible = () => true) => {
  let asked = 0;
  const catalog = createCatalog({ newChat: () => {
    asked += 1;
    return answer();
  } }, isVisible);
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

test("a phone locked between two tries goes on as soon as she is back, and the failure stays said meanwhile", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let isVisible = true;
  const { catalog, asked } = open(() => Promise.reject(new HubUnreachableError("offline")), () => isVisible);
  const close = catalog.followOffer();
  await settled();
  isVisible = false;
  t.mock.timers.tick(60_000);
  await settled();
  const locked = asked();
  isVisible = true;
  document.dispatchEvent(new Event("visibilitychange"));
  const { load } = catalog.offer.get();
  assert.deepEqual([locked, asked(), load.state, "failure" in load && load.failure?.cause], [1, 2, "reading", "network"]);
  await settled();
  close();
  document.dispatchEvent(new Event("visibilitychange"));
  assert.equal(asked(), 2);
});

test("an offer that was overtaken does not replace the newer one", async (t) => {
  t.mock.timers.enable({ apis: ["Date"] });
  const answers: Array<(answer: NewChatAnswer) => void> = [];
  const { catalog } = open(() => new Promise((resolve) => answers.push(resolve)));
  catalog.followOffer()();
  t.mock.timers.tick(1);
  const close = catalog.followOffer();
  answers[1]?.(NONE);
  await settled();
  answers[0]?.({ unavailable: "Older." });
  await settled();
  close();
  assert.deepEqual(catalog.offer.get(), { answer: NONE, load: { state: "idle" } });
});
