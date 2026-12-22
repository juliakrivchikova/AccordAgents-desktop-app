// After a compaction of its own the main session answers from a line of the
// app's the phone is never sent. What the reply answers decides whether the
// phone shows it whole or as a "Replied" row, so the server says it wherever
// that line is (the User, 2026-12-22).
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import test from "node:test";
import type { HubOp } from "../shared/hubOps";
import type { ChatMessage, ChatParticipant, ReviewProgress } from "../shared/types";
import { encodeMachineProgress } from "../shared/machineProgress";
import { hub, pairPhone } from "./test/hubPhoneFixtures";

const MAIN: ChatParticipant = { id: "p-main", handle: "main", roleConfigId: "main-session", kind: "claude-code" };
type Row = { messageId?: string; answersMessageId?: string };

test("a reply after a compaction says what it answers on a page that starts after its line, read alone, and live far above the newest messages", async (t) => {
  const h = await hub(t);
  await h.call(h.owner, "PUT", "/v1/roster", { devices: [
    { deviceId: h.owner.originId, publicKeyDerBase64: h.owner.publicKeyDerBase64, role: "desktop", name: "Mac" }
  ] });
  const write = async (...ops: HubOp[]) => {
    const answer = await h.call(h.owner, "POST", "/v3/ops", { ops });
    assert.equal(answer.status, 200, JSON.stringify(answer.body));
    await h.settle();
  };
  const opId = () => `op-${randomBytes(6).toString("hex")}`;
  const start = Date.now() - 600_000;
  let second = 0;
  const message = (id: string, role: ChatMessage["role"], metadata: Record<string, unknown>, status: ChatMessage["status"] = "done"): HubOp => ({
    opId: opId(), kind: "message.create", conversationId: "chat-1",
    message: { id, role, content: status === "pending" ? "" : id, status, createdAt: new Date(start + ++second * 1000).toISOString(),
      ...(role === "participant" ? { participantId: MAIN.id, participantLabel: "@main" } : {}), metadata: metadata as ChatMessage["metadata"] }
  });
  await write({ opId: opId(), kind: "conversation.create", conversationId: "chat-1",
    conversation: { title: "Work", kind: "chat", createdAt: new Date(start).toISOString(), metadata: { participants: [MAIN], mainSessionParticipantId: MAIN.id, chatView: "sessions" } } });
  // Two compactions in one turn: the second line goes on from the first.
  await write(message("asked", "user", {}), message("line-1", "system", { sourceMessageId: "asked", hiddenFromTimeline: true }),
    message("line-2", "system", { sourceMessageId: "line-1", hiddenFromTimeline: true }),
    message("reply", "participant", { runId: "run-1", sourceMessageId: "line-2" }, "pending"));
  await write(...Array.from({ length: 78 }, (_, index) => message(`later-${index}`, "user", {})));
  const { client } = await pairPhone(h);
  const answers = async (path: string, query: Record<string, string> = {}): Promise<string | undefined> =>
    (await client.getJson<{ events: Row[] }>(path, { conversationId: "chat-1", ...query })).events.find((row) => row.messageId === "reply")?.answersMessageId;
  assert.equal(await answers("/v1/phone/timeline"), "asked", "an 80-message page that starts between the two lines");
  await write(message("later-78", "user", {}));
  assert.equal(await answers("/v1/phone/timeline"), "asked", "a page that starts at the reply");
  assert.equal(await answers("/v1/phone/timeline", { messageId: "reply" }), "asked", "the message alone");
  const progress = { runId: "run-1", phase: "debate", message: "working", createdAt: new Date().toISOString(),
    agentProgress: { participantId: MAIN.id, participantLabel: "@main", messageId: "reply", state: "running", partialContent: "Going on." } } as unknown as ReviewProgress;
  assert.equal((await h.call(h.owner, "POST", "/v1/progress", { frames: [encodeMachineProgress(undefined, progress, { conversationId: "chat-1", streamId: "s", sequence: 1 })] })).status, 200);
  assert.equal(await answers("/v1/phone/progress"), "asked", "its live copy");
});
