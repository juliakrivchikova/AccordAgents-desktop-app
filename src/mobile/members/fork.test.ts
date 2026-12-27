import assert from "node:assert/strict";
import test from "node:test";
import { forkToNewChatReasonFromOffer, type ForkToNewChatOffer } from "../../shared/forkToNewChat";
import type { ChatParticipant } from "../../shared/types";
import type { NewChatAnswer } from "../protocol/answers";
import { forkPlanOf, NO_FORK } from "./fork";

type Offered = Extract<NewChatAnswer, { options: unknown }>;
const MAIN = { id: "p-main", handle: "main", roleConfigId: "main-session", kind: "claude-code" } as ChatParticipant;
const OFFER = { judged: true, localProviders: [{ kind: "claude-code" }], machines: {}, basePermissions: {} } as unknown as ForkToNewChatOffer & NonNullable<Offered["options"]["fork"]>;
const answer = (more: Partial<Offered> = {}, options: Partial<Offered["options"]> = {}): NewChatAnswer => ({
  options: { projects: [], members: [], mainSession: MAIN, assistant: MAIN, fork: OFFER, ...options },
  roles: {}, machines: {}, fork: { conversationId: "c", title: "Chat", member: MAIN, answered: true }, ...more
});

const REFUSALS: Array<{ name: string; answer: NewChatAnswer; refusal: string | undefined }> = [
  { name: "a phone that starts no chats", answer: { unavailable: "Only one chat." }, refusal: "Only one chat." },
  { name: "a server that knows no fork", answer: answer({ fork: undefined }), refusal: NO_FORK.server },
  { name: "a member that has left", answer: answer({ fork: { conversationId: "c", title: "Chat", answered: false } }), refusal: NO_FORK.gone },
  { name: "a computer that knows no fork", answer: answer({}, { fork: undefined }), refusal: NO_FORK.computer },
  { name: "a member that never answered, by the computer's rule", answer: answer({ fork: { conversationId: "c", title: "Chat", member: MAIN, answered: false } }), refusal: forkToNewChatReasonFromOffer({ running: MAIN, answered: false, offer: OFFER }) }
];
for (const { name, answer: given, refusal } of REFUSALS) test(`no fork: ${name}`, () => {
  assert.ok(refusal);
  assert.deepEqual(forkPlanOf(given), { refusal });
});

test("else there is a plan", () => assert.ok("plan" in forkPlanOf(answer())));
