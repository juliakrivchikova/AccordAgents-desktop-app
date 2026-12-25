import assert from "node:assert/strict";
import test from "node:test";
import type { ChatParticipant } from "../../shared/types";
import type { NewChatAnswer } from "../protocol/answers";
import { forkPlanOf } from "./fork";

type Offered = Extract<NewChatAnswer, { options: unknown }>;
const MAIN = { id: "p-main", handle: "main", roleConfigId: "main-session", kind: "claude-code" } as ChatParticipant;
const permissions = {} as NonNullable<Offered["options"]["fork"]>["basePermissions"];
const answer = (more: Partial<Offered> = {}, options: Partial<Offered["options"]> = {}): NewChatAnswer => ({
  options: { projects: [], members: [], mainSession: MAIN, assistant: MAIN, fork: { judged: true, localProviders: [{ kind: "claude-code" }], machines: {}, basePermissions: permissions }, ...options },
  roles: {}, machines: {}, fork: { conversationId: "c", title: "Chat", member: MAIN, answered: true }, ...more
});

const REFUSALS: Array<{ name: string; answer: NewChatAnswer; says: RegExp }> = [
  { name: "a phone that starts no chats", answer: { unavailable: "Only one chat." }, says: /^Only one chat\.$/ },
  { name: "a server that knows no fork", answer: answer({ fork: undefined }), says: /^Your server/ },
  { name: "a member that has left", answer: answer({ fork: { conversationId: "c", title: "Chat", answered: false } }), says: /no longer in its chat/ },
  { name: "a computer that knows no fork", answer: answer({}, { fork: undefined }), says: /^Your computer/ },
  { name: "a member that never answered, by the computer's rule", answer: answer({ fork: { conversationId: "c", title: "Chat", member: MAIN, answered: false } }), says: /has not run yet/ }
];
for (const { name, answer: given, says } of REFUSALS) test(`no fork: ${name}`, () => {
  const read = forkPlanOf(given);
  assert.match("refusal" in read ? read.refusal : "", says);
});

test("else there is a plan", () => assert.ok("plan" in forkPlanOf(answer())));
