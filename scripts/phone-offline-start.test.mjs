/** Opening the app with no network at all: from what its worker keeps, also after an update of the app. */
import assert from "node:assert/strict";
import test from "node:test";
import { pagesSite } from "./phone-driver/site.mjs";
import { FIRST_SCREEN, eventually, everything, member, minutesAgo, withPhone } from "./phone-suite.mjs";

const DREW = member("drew");
const seed = (hub) => hub.createChat("trip", { title: "Trip", participants: [DREW], messages: [
  { id: "t1", role: "participant", participantId: DREW.id, participantLabel: "@drew", content: "The train leaves at nine.", status: "done", createdAt: minutesAgo(5) }
] });

/** No network at all: neither the site nor her server, and the phone knows it. Resolves with the way back. */
async function underground(pages, { phone, gate }) {
  pages.down();
  const answersAgain = gate.drop(everything);
  await phone.loseSignal();
  return async () => {
    pages.up();
    answersAgain();
    await phone.findSignal();
  };
}

test("OFFLINE-1: opened without a network, the app shows the chats and messages it kept, and what is written goes out with the network", () => {
  const pages = pagesSite();
  return withPhone({ intercept: pages.intercept, seed }, async (all) => {
    const { phone, hub, page } = all;
    await phone.openChat("Trip");
    await phone.chat.says("The train leaves at nine.");
    await pages.taken(page);
    pages.deploy();
    // The start that finds the update still runs under the worker of the build before.
    await phone.relaunch();
    await pages.taken(page);
    await phone.openChat("Trip");
    await phone.relaunch();
    await phone.goToChats();
    await hub.quiet();

    const networkIsBack = await underground(pages, all);
    await phone.relaunch();
    await phone.openChat("Trip");
    await phone.chat.says("The train leaves at nine.");
    await phone.composer.send("@drew I am on it");
    await eventually(async () => assert.equal(await phone.chat.connection(), "Not connected"));
    assert.equal((await phone.chat.message("I am on it")).faded, true);
    await networkIsBack();
    await eventually(async () => assert.deepEqual((await hub.storage.getConversation("trip")).messages.map(({ content }) => content), ["The train leaves at nine.", "@drew I am on it"]));
  });
});

for (const after of ["it was installed", "an update"]) {
  test(`OFFLINE-1: the app opens without a network right after ${after} too`, {
    todo: "a fault of today: the worker keeps ./index.html, which the site answers with a redirect, and no browser opens a page from a redirected copy; it works once the app was opened online again"
  }, () => {
    const pages = pagesSite();
    return withPhone({ intercept: pages.intercept, seed }, async (all) => {
      const { phone, hub, page } = all;
      await pages.taken(page);
      if (after === "an update") {
        await phone.relaunch();
        pages.deploy();
        await phone.relaunch();
        await pages.taken(page);
      }
      await hub.quiet();
      await underground(pages, all);
      await phone.reopen();
      await eventually(async () => assert.equal(await phone.screen(), FIRST_SCREEN), { timeoutMs: 5_000 });
      await phone.openChat("Trip");
    });
  });
}
