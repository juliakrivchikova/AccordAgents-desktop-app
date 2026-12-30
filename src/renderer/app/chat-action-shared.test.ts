import assert from "node:assert/strict";
import test from "node:test";
import type { Conversation } from "../../shared/types";
import type { AppState } from "./app-state";
import { createChatActionShared } from "./chat-action-shared";

const chat = (id: string, updatedAt: string, title: string): Conversation =>
  ({ id, title, kind: "chat", createdAt: updatedAt, updatedAt, messages: [], findings: [], metadata: {} }) as Conversation;

function openChat(open: Conversation | undefined) {
  const state = { open };
  const shared = createChatActionShared({
    setConversation: (change: (current: Conversation | undefined) => Conversation | undefined) => { state.open = change(state.open); }
  } as unknown as AppState);
  return { state, shared };
}

test("an answer's late reply never undoes what the chat's updates brought meanwhile", () => {
  const { state, shared } = openChat(chat("c1", "2026-01-01T00:00:00.002Z", "connected"));
  shared.updateIfStillOpen(chat("c1", "2026-01-01T00:00:00.001Z", "reconnecting"));
  assert.equal(state.open?.title, "connected");
  shared.updateIfStillOpen(chat("c1", "2026-01-01T00:00:00.002Z", "same moment"));
  assert.equal(state.open?.title, "same moment");
  shared.updateIfStillOpen(chat("c2", "2026-01-01T00:00:00.009Z", "another chat"));
  assert.equal(state.open?.title, "same moment");
});
