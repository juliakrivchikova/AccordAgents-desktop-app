// A card a running turn asks notes how far the turn's words and steps had
// come, so once answered it stands after the words written before it.
import assert from "node:assert/strict";
import test from "node:test";
import { upsertAppToolApproval } from "./chat/approvals/approvalRecords";
import { liveRunPositions } from "./chat/turns/liveRunPositions";
import { APP_CHAT_ASK_USER_TOOL } from "../../shared/appMcpToolContracts";
import type { ChatAppToolApproval, Conversation } from "../../shared/types";

const card = (id: string, runId?: string): ChatAppToolApproval => ({
  id, conversationId: "c1", requesterParticipantId: "p1", requesterHandle: "codex", requesterRoleConfigId: "role", toolName: APP_CHAT_ASK_USER_TOOL,
  capability: "questions.ask", status: "pending", summary: "Color",
  request: { kind: "userQuestion", via: "message", userQuestion: { questions: [{ id: "q1", header: "Color", question: "Pick a color", options: [{ label: "Red" }, { label: "Blue" }], multiSelect: false, allowsOther: true }] } },
  createdAt: "2026-12-14T10:00:00.000Z", updatedAt: "2026-12-14T10:00:00.000Z", ...(runId ? { resumeContext: { runId, triggerMessageId: "u1" } } : {})
}) as unknown as ChatAppToolApproval;

test("a card asked during a live run records where its words and steps stood, and keeps it through its changes", () => {
  const conversation = { id: "c1", metadata: {} } as unknown as Conversation;
  liveRunPositions.set("run-live", () => ({ contentLength: 42, activitySequence: 7 }));
  try {
    const asked = card("a1", "run-live");
    upsertAppToolApproval(conversation, asked);
    assert.equal(asked.afterContentLength, 42, "on the card its caller holds too");
    const stored = () => (conversation.metadata.pendingAppToolApprovals as ChatAppToolApproval[])[0]!;
    assert.deepEqual([stored().afterContentLength, stored().afterActivitySequence], [42, 7]);
    liveRunPositions.set("run-live", () => ({ contentLength: 99, activitySequence: 9 }));
    // Answered later, from a copy made before it was stamped: where it was asked stays.
    upsertAppToolApproval(conversation, { ...card("a1", "run-live"), status: "approved" });
    assert.deepEqual([stored().status, stored().afterContentLength, stored().afterActivitySequence], ["approved", 42, 7]);
    // No live run (another device's card, or no run): nothing recorded.
    upsertAppToolApproval(conversation, card("a2", "run-gone"));
    upsertAppToolApproval(conversation, card("a3"));
    const others = (conversation.metadata.pendingAppToolApprovals as ChatAppToolApproval[]).slice(1);
    assert.deepEqual(others.map((item) => item.afterContentLength), [undefined, undefined]);
  } finally {
    liveRunPositions.delete("run-live");
  }
});
