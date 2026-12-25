import assert from "node:assert/strict";
import test from "node:test";
import { createHubDeviceIdentity, HubAnswerError, HubUnreachableError } from "../../shared/hubDeviceClient";
import { AnswerError, failureOf, LostKeyError, worthAnotherTry, type Failure } from "./failures";
import { createServer } from "./server";

const CASES: Array<{ name: string; error: unknown; cause: Failure["cause"]; again: boolean; reason?: string }> = [
  { name: "a chat the server does not have", error: new HubAnswerError(404, `{"ok":false,"error":"chat_not_found"}`), cause: "no-chat", again: false },
  { name: "a question an older server does not know", error: new HubAnswerError(404, `{"ok":false,"error":"Not found."}`), cause: "http", again: false, reason: "Your server answered 404: Not found." },
  { name: "trouble named without a full stop", error: new HubAnswerError(503, `{"error":"QA"}`), cause: "http", again: true, reason: "Your server answered 503: QA." },
  { name: "a proxy's page", error: new HubAnswerError(502, "<html>"), cause: "http", again: true, reason: "Your server answered 502." },
  { name: "a clock that is off is not a removal", error: new HubAnswerError(401, `{"error":"Authorization failed."}`), cause: "http", again: false },
  { name: "a phone taken off the server", error: new HubAnswerError(401, `{"error":"This device is not on the hub's roster."}`), cause: "revoked", again: false, reason: "This phone was removed from your server. Pair it again from your computer." },
  { name: "an answer of no use", error: new AnswerError("That number cannot be called."), cause: "http", again: false, reason: "That number cannot be called." },
  { name: "a lost key", error: new LostKeyError(), cause: "unpaired", again: false },
  { name: "no connection", error: new HubUnreachableError("The server could not be reached: Failed to fetch"), cause: "network", again: true, reason: "Could not reach your server." },
  { name: "the phone's own trouble", error: new TypeError("no room"), cause: "phone", again: false, reason: "This phone could not do it: no room" }
];

for (const { name, error, cause, again, reason } of CASES) test(name, () => {
  const failure = failureOf(error);
  assert.deepEqual([failure.cause, worthAnotherTry(failure)], [cause, again]);
  if (reason) assert.equal(failure.reason, reason);
});

for (const { name, body } of [
  { name: "a connection that drops while the answer comes is asked again", body: new ReadableStream({ start: (stream) => stream.error(new TypeError("network error")) }) },
  { name: "so is a page that came in the place of the answer", body: "<!doctype html>" }
]) test(name, async () => {
  const server = createServer({ hubUrl: "https://hub.test", identity: async () => assert.fail("asked without a signature"), fetch: async () => new Response(body) });
  const failure = failureOf(await server.health().catch((error: unknown) => error));
  assert.deepEqual([failure.cause, worthAnotherTry(failure)], ["network", true]);
});

test("a picture is up only by the server's own word", async () => {
  const identity = await createHubDeviceIdentity();
  const server = createServer({ hubUrl: "https://hub.test", identity: async () => identity, fetch: async () => new Response("<!doctype html>") });
  assert.equal(failureOf(await server.upload(new Uint8Array([1])).catch((error: unknown) => error)).cause, "network");
});

test("an app put away while its request is being signed leaves none with the server", async () => {
  const identity = await createHubDeviceIdentity();
  const away = new AbortController();
  let sent: AbortSignal | null | undefined;
  const server = createServer({ hubUrl: "https://hub.test", identity: async () => (away.abort(), identity), fetch: async (_url, init) => {
    sent = init?.signal;
    return Response.json({});
  } });
  await server.changes(away.signal).catch(() => undefined);
  assert.equal(sent?.aborted, true);
});
