import assert from "node:assert/strict";
import test from "node:test";
import { sessionsViewNames } from "../../shared/sessionsViewText";
import type { Chat, Member } from "../protocol/chats";
import { authorOf, nameIn } from "./names";
import type { Row } from "./rows";

const member = (handle: string, runtime: Member["runtime"] = {}): Member => ({ id: handle, handle, mentionHandle: handle, displayName: `@${handle}`, roleLabel: "", kind: "codex-cli", runtime });
const chat = { id: "c", members: [member("main", { model: "Opus 5.5" }), member("drew", { model: "gpt-5.5", effort: "High" }), member("gera", { model: "gpt-5.5", effort: "Default effort" }), member("taylor")] } as Partial<Chat> as Chat;
const names = sessionsViewNames("main", [["drew", "Write a draft"], ["gera", "Write a draft"], ["taylor", "Check it"], ["old", "Older task"]]);

test("side by side members are told apart by what they run on, one that has left by its task, and the main session by nothing", () => {
  const named = (handles: string[], by = true) => handles.map((handle) => nameIn(chat, by ? names : undefined, handle));
  assert.deepEqual(named(["user", "main", "drew", "gera", "taylor", "old"]), ["You", "", "gpt-5.5 High", "gpt-5.5", "Check it", "Older task"]);
  assert.deepEqual(named(["user", "drew"], false), ["You", "@drew"]);
});

const AUTHORS: Array<{ name: string; row: Partial<Row>; led?: true; author: string }> = [
  { name: "hers", row: { role: "you" }, author: "You" },
  { name: "a member's", row: { participantId: "drew", participantLabel: "@drew" }, author: "@drew" },
  { name: "a member's that has left", row: { participantId: "old", participantLabel: "@old" }, author: "@old" },
  { name: "a member's in a chat without handles", row: { participantId: "drew", participantLabel: "@drew" }, led: true, author: "Codex" },
  { name: "a member's that has left a chat without handles", row: { participantId: "old", participantLabel: "@old" }, led: true, author: "Agent" }
];
for (const { name, row, led, author } of AUTHORS) test(`a message is named after its author: ${name}`, () => {
  assert.equal(authorOf({ role: "agent", ...row } as Row, { ...chat, mainSessionParticipantId: led && "main" }), author);
});
