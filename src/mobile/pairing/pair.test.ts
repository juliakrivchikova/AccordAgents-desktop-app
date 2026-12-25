import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { HubAnswerError, HubUnreachableError, type HubDeviceIdentity } from "../../shared/hubDeviceClient";
import { HUB_PHONE_PROTOCOL_VERSION } from "../../shared/hubProtocol";
import type { StoredDraft } from "../data/drafts";
import type { QueueEntry } from "../queue/entry";
import { writeMeta } from "../storage/database";
import type { Pairing } from "../storage/local";
import { memoryDatabase, memoryLocal } from "../storage/memory.test-helpers";
import { pairingProblem, pairWith } from "./pair";

const HERS = { hubUrl: "https://hers.example", hubId: "hub-1", token: "first" };

/** Servers that let in whoever comes, each under the id it is said to have. `says` answers in place of the enrollment. */
const servers = (t: TestContext, ids: Record<string, string>, says: { enroll?: () => Response } = {}): string[] => {
  const enrolled: string[] = [];
  t.mock.method(globalThis, "fetch", async (address: string, init: { body?: string }) => {
    const { origin, pathname } = new URL(address);
    if (pathname === "/v1/health") return Response.json({ ok: true, hubId: ids[origin], protocol: HUB_PHONE_PROTOCOL_VERSION });
    enrolled.push((JSON.parse(init.body ?? "") as { enrollment: { deviceId: string } }).enrollment.deviceId);
    return says.enroll?.() ?? Response.json({ ok: true, scope: { scope: "device" }, protocol: HUB_PHONE_PROTOCOL_VERSION });
  });
  return enrolled;
};

/** A phone paired with hers, with a chat, a draft and a message that waits. */
const pairedPhone = async (t: TestContext) => {
  const phone = { database: memoryDatabase(), local: memoryLocal(), phoneName: "iPhone" };
  const enrolled = servers(t, { "https://hers.example": "hub-1", "https://other.example": "hub-2", "https://posing.example": "hub-1" });
  await pairWith(phone, HERS);
  await phone.database.write(["pages", "drafts", "outbox"], (transaction) => {
    transaction.put("pages", { conversationId: "chat-1" } as never);
    transaction.put("drafts", { key: "chat:chat-1" } as StoredDraft);
    transaction.put("outbox", { eventId: "waits" } as QueueEntry);
  });
  phone.local.write("ownChats", ["chat-1"] as never);
  const held = (): number[] => (["pages", "drafts", "outbox"] as const).map((store) => phone.database.rows(store).size);
  const key = (): string => (phone.database.rows("meta").get("hub-identity") as HubDeviceIdentity).deviceId;
  return { phone, enrolled, held, key, first: key(), pairing: () => phone.local.read("pairing") as Pairing };
};

test("paired again with the same server it is the same phone, and keeps what it holds", async (t) => {
  const { phone, held, key, first, pairing } = await pairedPhone(t);
  await pairWith(phone, { ...HERS, token: "second" });
  assert.deepEqual([held(), key(), pairing().deviceId], [[1, 1, 1], first, first]);
  assert.ok(phone.local.read("ownChats"));
});

for (const [name, invite] of Object.entries({
  "another server": { hubUrl: "https://other.example", hubId: "hub-2", token: "second" },
  "a server that poses as hers by its id": { hubUrl: "https://posing.example", hubId: "hub-1", token: "second" }
})) test(`paired with ${name} nothing of hers is left, and the key is another`, async (t) => {
  const { phone, held, key, first, pairing } = await pairedPhone(t);
  await pairWith(phone, invite);
  assert.deepEqual([held(), phone.local.read("ownChats"), pairing().hubUrl], [[0, 0, 0], undefined, invite.hubUrl]);
  assert.notEqual(key(), first);
});

test("a phone that was taken off the server comes back with another key", async (t) => {
  const { phone, held, key, first } = await pairedPhone(t);
  await writeMeta(phone.database, "hub-identity-revoked", { deviceId: first });
  await pairWith(phone, { ...HERS, token: "second" });
  assert.notEqual(key(), first);
  assert.deepEqual(held(), [1, 1, 1]);
});

test("a pairing that did not go through leaves all as it was, and the same code is tried with the same key", async (t) => {
  const { phone, held, key, first, pairing } = await pairedPhone(t);
  const other = { hubUrl: "https://other.example", hubId: "hub-2", token: "second" };
  const answers = [() => Response.json({ error: "busy" }, { status: 503 }), undefined];
  t.mock.restoreAll();
  const enrolled = servers(t, { "https://other.example": "hub-2" }, { enroll: () => answers.shift()?.() ?? Response.json({ ok: true, scope: { scope: "device" } }) });
  await assert.rejects(pairWith(phone, other));
  assert.deepEqual([held(), key(), pairing().hubUrl], [[1, 1, 1], first, HERS.hubUrl]);
  await pairWith(phone, other);
  assert.equal(enrolled.length, 2);
  assert.equal(enrolled[0], enrolled[1]);
});

const PROBLEMS: Array<[name: string, error: unknown, says: RegExp]> = [
  ["a used code", new HubAnswerError(410, ""), /already used or has expired/],
  ["a server without this door", new HubAnswerError(404, ""), /^Update AccordAgents on your computer/],
  ["a clock that is off", new HubAnswerError(400, `{"error":"This phone's clock is off."}`), /^This phone's clock is off\.$/],
  ["a refusal without words", new HubAnswerError(429, "<html>"), /answered 429/],
  ["no connection", new HubUnreachableError("offline"), /^Could not reach your server\./],
  ["the phone's own trouble", new TypeError("no room"), /^Pairing did not work\. .*no room/]
];
for (const [name, error, says] of PROBLEMS) test(`${name} is told in words that help`, () => assert.match(pairingProblem(error), says));
