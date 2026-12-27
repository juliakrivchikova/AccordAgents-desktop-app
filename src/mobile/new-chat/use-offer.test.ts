import assert from "node:assert/strict";
import test from "node:test";
import { HubAnswerError, HubUnreachableError } from "../../shared/hubDeviceClient";
import type { NewChatAnswer } from "../protocol/answers";
import { failureOf } from "../protocol/failures";
import { offerOnScreen } from "./use-offer";

const MAIN = { id: "main", handle: "main", roleConfigId: "main-session", kind: "claude-code" } as const;
const ANSWER: NewChatAnswer = { roles: {}, machines: {}, options: { projects: [], members: [], assistant: MAIN } };
const NONE: NewChatAnswer = { unavailable: "Open AccordAgents on your computer." };
const offline = failureOf(new HubUnreachableError("offline"));
const older = failureOf(new HubAnswerError(404, ""));

for (const { name, offer, stands } of [
  { name: "a first read says nothing yet", offer: { load: { state: "reading" } }, stands: "" },
  { name: "an offer stays while the next is read", offer: { answer: ANSWER, load: { state: "reading" } }, stands: "offer" },
  { name: "an offer stays without a connection, which is said beside it", offer: { answer: ANSWER, load: { state: "failed", failure: offline } }, stands: "offer, problem" },
  { name: "a server that refuses since takes the offer away", offer: { answer: ANSWER, load: { state: "failed", failure: older } }, stands: "problem" },
  { name: "also while it is asked again", offer: { answer: ANSWER, load: { state: "reading", failure: older } }, stands: "problem" },
  { name: "without one a failure is said until the next try ends", offer: { load: { state: "reading", failure: offline } }, stands: "problem" },
  { name: "a computer that offers none says why", offer: { answer: NONE, load: { state: "idle" } }, stands: "problem" },
  { name: "as one does that offers all but a member to lead", offer: { answer: { ...ANSWER, options: { ...ANSWER.options, unavailable: "No CLI is ready." } }, load: { state: "idle" } }, stands: "problem" }
] satisfies Array<{ name: string; offer: Parameters<typeof offerOnScreen>[0]; stands: string }>) {
  test(name, () => {
    const { offered, problem } = offerOnScreen(offer);
    assert.equal([offered && "offer", problem && "problem"].filter(Boolean).join(", "), stands);
  });
}
