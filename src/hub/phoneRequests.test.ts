import assert from "node:assert/strict";
import test from "node:test";
import type { MobileControlCard } from "../shared/mobileControlCards";
import { newestRequests } from "./phoneRequests";

test("a phone's page takes a paper that asks as one request, and never a part of its questions", () => {
  const card = (id: string, blocksTask?: object) => ({ id, ...(blocksTask ? { blocksTask } : {}) }) as unknown as MobileControlCard;
  const plan = (id: string): MobileControlCard => card(id, { paper: { artifactId: "plan" } });
  const draft = (id: string): MobileControlCard => card(id, { otherChatPaper: { artifactId: "draft", conversationId: "other" } });
  const waiting = [plan("day"), draft("size"), card("newer"), draft("colour"), card("older"), plan("place")];
  const taken = (max: number) => {
    const { cards, requests } = newestRequests(waiting, max);
    return [cards.map(({ id }) => id).join(" "), requests];
  };
  assert.deepEqual(taken(1), ["day place", 1]);
  assert.deepEqual(taken(3), ["day size newer colour place", 3]);
  assert.deepEqual(taken(30), ["day size newer colour older place", 4]);
});
