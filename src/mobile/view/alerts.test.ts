import assert from "node:assert/strict";
import test from "node:test";
import type { Chat } from "../protocol/chats";
import { pinnedAlerts, placeOfReply } from "./alerts";
import type { Row } from "./rows";

const note = { id: "n", finishedNote: { messageId: "m", participantId: "drew", participantLabel: "@drew" } } as Row;
const sessions = { id: "c", mainSessionParticipantId: "main" } as Chat;
const classic = { id: "c" } as Chat;

const CASES: Array<{ name: string; chat: Chat; note?: Partial<Row>; rows?: Row[]; place: unknown }> = [
  { name: "a member's reply is in its session", chat: sessions, place: { kind: "session", chatId: "c", memberId: "drew", messageId: "m" } },
  { name: "one in a thread, by the reply", chat: classic, rows: [{ id: "m", threadRootId: "r" } as Row], place: { kind: "thread", chatId: "c", rootId: "r", messageId: "m" } },
  { name: "one in a thread, by the note alone", chat: classic, note: { threadRootId: "r" }, place: { kind: "thread", chatId: "c", rootId: "r", messageId: "m" } },
  { name: "any other in the chat", chat: classic, place: { kind: "chat", chatId: "c", messageId: "m" } }
];
for (const { name, chat, note: more, rows = [], place } of CASES) test(name, () => assert.deepEqual(placeOfReply(chat, { ...note, ...more }, rows), place));

test("an alert above the messages of the open chat is pinned too, one that both know once, and none that either knows as over", () => {
  const alert = (id: string, state = "waiting") => ({ id, createdAt: id, urgentAlert: { id: `alert ${id}`, state } }) as Row;
  const pinned = (activity: Row[], rows: Row[]) => pinnedAlerts(activity, rows).map(({ id }) => id);
  assert.deepEqual(pinned([alert("2"), alert("1")], [alert("2"), alert("3")]), ["1", "2", "3"]);
  assert.deepEqual([pinned([alert("1", "acknowledged")], [alert("1")]), pinned([alert("1")], [alert("1", "acknowledged")])], [[], []]);
});
