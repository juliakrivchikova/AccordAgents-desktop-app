import assert from "node:assert/strict";
import test from "node:test";
import type { Chat } from "../protocol/chats";
import type { QueueEntry } from "../queue/entry";
import { pinChat, sendMessage, startChat } from "../queue/operations";
import { chatsOnScreen } from "./chats";

const at = (minute: number): string => new Date(Date.UTC(2026, 11, 25, 10, minute)).toISOString();
const chat: Chat = { id: "c", title: "Site", group: "", snippet: "", updatedAt: at(1), running: false, participants: [] };
const list = (askedAt?: string) => ({ chats: [chat], load: { state: "idle" as const }, ...(askedAt ? { askedAt } : {}) });
let order = 0;
const kept = (entries: ReturnType<typeof startChat>, status: QueueEntry["status"], minute: number): QueueEntry[] =>
  entries.map((entry) => ({ ...entry, createdAt: at(minute), updatedAt: at(minute), order: ++order, status, attempts: 0, hub: true, ops: 3 }));

test("chats started here stand first, the newest on top, each with the words it began with, however the queue lies", () => {
  const one = kept(startChat({ title: "One", participants: [] }, { content: "first" }), "queued", 5);
  const id = one[0]?.conversationId ?? "";
  const more = kept(sendMessage({ id, members: [] }, [], { content: "and more" }), "queued", 6);
  const two = kept(startChat({ title: "Two", participants: [] }, { content: "second" }), "queued", 7);
  const shown = chatsOnScreen(list(at(2)), [...more, ...one, ...two], at(0)).map(({ title, snippet }) => [title, snippet]);
  assert.deepEqual(shown, [["Two", "second"], ["One", "first"], ["Site", ""]]);
});

test("a list of an unknown time is not changed by what the server took in an earlier visit", () => {
  const pin = kept(pinChat("c", true), "acked", 5);
  const pinned = (openedAt: string) => chatsOnScreen(list(), pin, openedAt)[0]?.pinned;
  assert.deepEqual([pinned(at(6)), pinned(at(4))], [undefined, true]);
});
