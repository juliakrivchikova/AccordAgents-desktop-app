import assert from "node:assert/strict";
import test from "node:test";

import type { ChatMessage, ChatPictureFeed, Conversation } from "../../../../shared/types";
import { chatFeedPictures } from "./feedPictures";

const at = (minute: number): string => `2026-12-26T10:${String(minute).padStart(2, "0")}:00.000Z`;

function message(id: string, minute: number, pictures: string[], fields: Partial<ChatMessage> = {}, metadata: Record<string, unknown> = {}): ChatMessage {
  return {
    id, role: "participant", status: "done", content: id, createdAt: at(minute), ...fields,
    metadata: {
      ...metadata,
      imageAttachments: pictures.map((name) => ({
        id: name, filename: `${name}.png`, mimeType: "image/png", sizeBytes: 10, width: 1, height: 1,
        storageKey: `attachments/${name}.png`, createdAt: at(minute)
      }))
    }
  } as unknown as ChatMessage;
}

function chat(messages: ChatMessage[], mainSessionParticipantId?: string): Pick<Conversation, "messages" | "metadata"> {
  return {
    messages,
    metadata: { mainSessionParticipantId, participants: [{ id: "main", handle: "main" }, { id: "qa", handle: "qa" }] }
  } as unknown as Conversation;
}

const idsOf = (conversation: Pick<Conversation, "messages" | "metadata">, feed: ChatPictureFeed): string[] =>
  chatFeedPictures(conversation, feed).map((picture) => picture.id);

test("a feed's pictures are its own messages' in the order its timeline shows them", () => {
  const conversation = chat([
    message("u1", 0, ["asked"], { role: "user" }),
    message("m1", 1, ["own", "posted"], { participantId: "main" }, { interimPosts: [{ id: "p1", content: "", createdAt: at(1), attachmentIds: ["posted"] }] }),
    message("q1", 2, ["qa-1", "qa-2"], { participantId: "qa", participantLabel: "@qa" }),
    message("u2", 3, ["to-qa"], { role: "user" }, { askedParticipantIds: ["qa"] }),
    message("q2", 4, ["qa-3"], { participantId: "qa" })
  ], "main");
  assert.deepEqual(idsOf(conversation, { kind: "main" }), ["asked", "posted", "own"]);
  assert.deepEqual(idsOf(conversation, { kind: "member", participantId: "qa" }), ["qa-1", "qa-2", "to-qa", "qa-3"]);
  assert.equal(idsOf(conversation, { kind: "chat" }).length, 7);
  assert.deepEqual(chatFeedPictures(conversation, { kind: "member", participantId: "qa" })[0], {
    id: "qa-1", filename: "qa-1.png", role: "participant", participantId: "qa", participantLabel: "@qa", createdAt: at(2)
  });
});

test("a chat of the classic view has its timeline's pictures and each thread's apart", () => {
  const conversation = chat([
    message("root", 0, ["root"], { participantId: "qa" }),
    message("reply", 1, ["reply"], { participantId: "main" }, { chatThreadRootId: "root" }),
    message("next", 2, ["next"], { participantId: "qa" }),
    message("hidden", 3, ["hidden"], { participantId: "qa" }, { hiddenFromTimeline: true })
  ]);
  assert.deepEqual(idsOf(conversation, { kind: "main" }), ["root", "next"]);
  assert.deepEqual(idsOf(conversation, { kind: "thread", rootMessageId: "root" }), ["root", "reply"]);
});
