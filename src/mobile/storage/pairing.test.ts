import assert from "node:assert/strict";
import test from "node:test";
import { memoryDatabase, memoryLocal } from "./memory.test-helpers";
import { retireRelay } from "./pairing";

/** What a phone holds that was paired through the relay, with what it wrote for a server of its own beside it. */
const phoneOfTheRelay = async (local: Parameters<typeof memoryLocal>[0]) => {
  const phone = { database: memoryDatabase(), local: memoryLocal({ relayPairing: { rid: "r" }, relayCursor: 7, ...local }) };
  await phone.database.write(["meta", "outbox"], (transaction) => {
    transaction.put("meta", { key: "hub-identity", deviceId: "phone-1" } as never);
    transaction.put("meta", { key: "device-identity", secret: "of the relay" } as never);
    transaction.put("outbox", { eventId: "for-the-server", hub: true } as never);
    transaction.put("outbox", { eventId: "for-the-relay" } as never);
  });
  await retireRelay(phone);
  return { local: phone.local.kept, meta: [...phone.database.rows("meta").keys()], outbox: [...phone.database.rows("outbox").keys()] };
};

test("a phone of the relay keeps only the note that says so", async () => {
  assert.deepEqual(await phoneOfTheRelay({}), { local: { pairedTheOldWay: "1" }, meta: ["hub-identity"], outbox: ["for-the-server"] });
});

test("a phone paired with a server since loses the relay's things without a word, and nothing of its own", async () => {
  const pairing = { hubUrl: "https://hers.example", hubId: "hub-1", deviceId: "phone-1" };
  assert.deepEqual(await phoneOfTheRelay({ pairing }), { local: { pairing }, meta: ["hub-identity"], outbox: ["for-the-server"] });
});
