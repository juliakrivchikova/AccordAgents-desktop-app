import assert from "node:assert/strict";
import test from "node:test";
import type { Member } from "../protocol/chats";
import type { TimelineEvent } from "../protocol/timeline";
import { deliveryOf } from "./message";

const member = (handle: string, more: Partial<Member> = {}): Member => ({ id: `p-${handle}`, handle, mentionHandle: handle, displayName: `@${handle}`, roleLabel: "", kind: "claude-code", ...more });
const MEMBERS = [member("drew", { roleConfigId: "engineer" }), member("taylor", { roleConfigId: "engineer" }), member("admin", { mentionHandle: "assistant", isAssistant: true })];

const wrote = (id: string, handle: string, threadRootId?: string): TimelineEvent => ({
  id, messageId: id, role: "participant", participantId: `p-${handle}`, participantLabel: `@${handle}`, content: "Done.", status: "done", createdAt: "2026-08-06T00:00:00.000Z", ...(threadRootId ? { threadRootId } : {})
});
const SPOKEN = [wrote("m1", "taylor"), wrote("m2", "drew"), wrote("m3", "taylor", "m2"), wrote("m4", "drew")];

test("whom her message goes to: those it names, else the one she is talking with, there where she writes", () => {
  const cases: Array<[string, Parameters<typeof deliveryOf>[2], string[], string[]?]> = [
    ["named", { content: "@taylor and @drew: look" }, ["p-taylor", "p-drew"]],
    ["the assistant by its other name", { content: "@assistant hello" }, ["p-admin"]],
    ["nobody named: who spoke last in the chat", { content: "go on" }, ["p-drew"]],
    ["nobody named in a thread: who spoke last in it", { content: "go on", threadRootId: "m2" }, ["p-taylor"]],
    ["a name nobody has", { content: "@morgan hello" }, [], ["morgan"]],
    ["a member's own session, whatever it names", { content: "ask @drew", targetParticipantIds: ["p-taylor"] }, ["p-taylor"]],
    ["/compact goes to the one it names alone", { content: "/compact @taylor" }, ["p-taylor"]],
    ["/compact of a name nobody has", { content: "/compact @morgan" }, [], ["morgan"]]
  ];
  for (const [what, payload, targets, unknownHandles = []] of cases) {
    const delivery = deliveryOf({ id: "chat", members: MEMBERS }, SPOKEN, payload);
    assert.deepEqual([delivery.targets, delivery.unknownHandles], [targets, unknownHandles], what);
  }
  assert.deepEqual(deliveryOf({ id: "chat", members: MEMBERS }, [], { content: "hello" }).targets, ["p-admin"], "the assistant while nobody has spoken");
  assert.deepEqual(deliveryOf({ id: "chat", members: MEMBERS, mainSessionParticipantId: "p-drew" }, SPOKEN.slice(0, 1), { content: "hello" }).targets, ["p-drew"], "the main session where there is one");
});
