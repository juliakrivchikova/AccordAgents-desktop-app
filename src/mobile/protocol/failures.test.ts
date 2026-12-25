import assert from "node:assert/strict";
import test from "node:test";
import { HubAnswerError, HubUnreachableError } from "../../shared/hubDeviceClient";
import { AnswerError, failureOf, LostKeyError, worthAnotherTry, type Failure } from "./failures";

const CASES: Array<{ name: string; error: unknown; cause: Failure["cause"]; again: boolean; reason?: string }> = [
  { name: "a chat the server does not have", error: new HubAnswerError(404, `{"ok":false,"error":"chat_not_found"}`), cause: "no-chat", again: false },
  { name: "a question an older server does not know", error: new HubAnswerError(404, `{"ok":false,"error":"Not found."}`), cause: "http", again: false, reason: "Your server answered 404: Not found." },
  { name: "trouble named without a full stop", error: new HubAnswerError(503, `{"error":"QA"}`), cause: "http", again: true, reason: "Your server answered 503: QA." },
  { name: "a proxy's page", error: new HubAnswerError(502, "<html>"), cause: "http", again: true, reason: "Your server answered 502." },
  { name: "a clock that is off is not a removal", error: new HubAnswerError(401, `{"error":"Authorization failed."}`), cause: "http", again: false },
  { name: "a phone taken off the server", error: new HubAnswerError(401, `{"error":"This device is not on the hub's roster."}`), cause: "revoked", again: false },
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
