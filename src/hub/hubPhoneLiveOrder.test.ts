// The phone's copy of a running reply carries its words and steps in the
// order they came (the User, 2026-11-28; shared/liveReplyOrder.ts), by the
// text it is sent: the newest part of a long reply, without the whitespace
// around it.
import assert from "node:assert/strict";
import test from "node:test";

import type { Conversation, ReviewProgress } from "../shared/types";
import type { HubCard } from "../shared/hubOps";
import { liveTimelineEvents, withSettledApprovals } from "./hubPhoneState";

test("a long running reply's live copy: its pieces are in the text it is sent, the steps made before that text first, the newest step live", () => {
  const partial = `\n\n${"Earlier words. ".repeat(1_000)}The file is fine.  `;
  const conversation = {
    id: "c1", title: "Chat", kind: "chat", createdAt: "2026-11-28T10:00:00Z", updatedAt: "2026-11-28T10:00:00Z", findings: [],
    metadata: { participants: [{ id: "codex", handle: "codex", kind: "codex-cli" }] },
    messages: [{ id: "r1", role: "participant", participantId: "codex", participantLabel: "@codex", content: "", status: "pending", createdAt: "2026-11-28T10:00:00Z",
      metadata: { runId: "run-1" } }]
  } as unknown as Conversation;
  const step = (sequence: number, detail: string, afterContentLength: number) =>
    ({ id: `s${sequence}`, sequence, kind: "command" as const, label: "Running command", detail, createdAt: "2026-11-28T10:00:01Z", afterContentLength });
  const progress = { runId: "run-1", phase: "initial", message: "Running", createdAt: "2026-11-28T10:00:01Z",
    agentProgress: { participantLabel: "@codex", state: "running", partialContent: partial,
      activityEvents: [step(1, "npm test", 2), step(2, "npm run build", partial.trimEnd().length)] } } as unknown as ReviewProgress;
  const [row] = liveTimelineEvents(conversation, [progress]);
  const content = row!.content as string;
  assert.equal(content.length, 12_000, "the newest part of it");
  assert.ok(content.endsWith("The file is fine."));
  assert.equal(row!.compacting, undefined, "Running while it works");
  const compacting = { ...progress, agentProgress: { ...progress.agentProgress, activityEvents: [{ ...step(3, "", 0), kind: "status", itemId: "turn-compaction:1", status: "started" }] } } as ReviewProgress;
  assert.equal(liveTimelineEvents(conversation, [compacting])[0]!.compacting, true, "Compacting while its CLI compacts inside the turn, as on the desktop");
  assert.deepEqual(row!.activityOrder, { len: 12_000, pieces: [
    { steps: 1, key: 1, rows: [{ kind: "shell", text: "npm test" }], at: "2026-11-28T10:00:01Z" },
    { text: [0, 12_000] },
    { steps: 1, key: 2, rows: [{ kind: "shell", text: "npm run build" }], at: "2026-11-28T10:00:01Z", live: true }
  ] });

  // Cut where a paragraph starts: the phone trims the "\n\n", and the
  // offsets are in the text it keeps.
  const cut = `${"Earlier words. ".repeat(10)}\n\n${"y".repeat(11_998)}`;
  progress.agentProgress!.partialContent = cut;
  progress.agentProgress!.activityEvents = [step(1, "npm test", 2), step(2, "npm run build", cut.length)];
  const [trimmed] = liveTimelineEvents(conversation, [progress]);
  assert.equal((trimmed!.content as string).length, 11_998);
  assert.deepEqual(trimmed!.activityOrder, { len: 11_998, pieces: [
    { steps: 1, key: 1, rows: [{ kind: "shell", text: "npm test" }], at: "2026-11-28T10:00:01Z" },
    { text: [0, 11_998] },
    { steps: 1, key: 2, rows: [{ kind: "shell", text: "npm run build" }], at: "2026-11-28T10:00:01Z", live: true }
  ] });
});

// The server keeps a chat's approvals only as its cards' outcomes: a turn's
// answered card stands among its words by them, and a block made only of
// the question is not drawn above it (the User, 2026-12-14).
test("a running reply's answered card stands where its turn asked it, by the approval its device settled on the server", () => {
  const text = "Looking at it.\n\nI'll ask her.\n\nUse the darker one.";
  const conversation = {
    id: "c1", title: "Chat", kind: "chat", createdAt: "2026-12-14T10:00:00Z", updatedAt: "2026-12-14T10:00:00Z", findings: [],
    metadata: { participants: [{ id: "main", handle: "main", kind: "claude-code" }] },
    messages: [{ id: "r1", role: "participant", participantId: "main", participantLabel: "@main", content: "", status: "pending", createdAt: "2026-12-14T10:00:00Z",
      metadata: { runId: "run-1" } }]
  } as unknown as Conversation;
  const approval = { id: "card-size", conversationId: "c1", requesterParticipantId: "main", requesterHandle: "main", toolName: "app_tool_permission",
    capability: "permissions.request", status: "approved", summary: "Size", createdAt: "2026-12-14T10:00:05Z", updatedAt: "2026-12-14T10:00:07Z",
    request: { kind: "toolPermission", agentMode: "default", toolName: "AskUserQuestion",
      userQuestion: { questions: [{ id: "q1", header: "Size", question: "Pick a size", options: [{ label: "Small" }, { label: "Large" }], multiSelect: false, allowsOther: true }] } },
    questionAnswers: { q1: { selected: ["Small"] } }, resumeContext: { runId: "run-1", triggerMessageId: "u1" } };
  const settled = [{ cardId: "card-size", conversationId: "c1", cardKind: "permission", state: "settled", outcome: { result: "applied", approval } }] as unknown as HubCard[];
  const progress = { runId: "run-1", phase: "initial", message: "Running", createdAt: "2026-12-14T10:00:08Z",
    agentProgress: { participantLabel: "@main", state: "running", partialContent: text, activityEvents: [
      { id: "s1", sequence: 1, kind: "command", label: "Running command", detail: "ls", createdAt: "2026-12-14T10:00:02Z", afterContentLength: 14 },
      { id: "s2", sequence: 2, kind: "tool", label: "AskUserQuestion", detail: "Pick a size", createdAt: "2026-12-14T10:00:04Z", afterContentLength: 29 }
    ] } } as unknown as ReviewProgress;
  const piecesOf = (chat: Conversation) => ((liveTimelineEvents(chat, [progress])[0]!.activityOrder as { pieces: Array<Record<string, unknown>> }).pieces)
    .map((piece) => piece.card ? `card:${piece.card}` : Array.isArray(piece.text) ? `text:${piece.text.join("-")}` : `steps:${piece.steps}`);
  assert.deepEqual(piecesOf(conversation), ["text:0-14", "steps:1", "text:14-29", "steps:1", "text:29-50"], "without it, no card among the pieces");
  assert.deepEqual(piecesOf(withSettledApprovals(conversation, settled)), ["text:0-14", "steps:1", "text:14-29", "card:card-size", "text:29-50"],
    "the card after the words before it; the question's own block not drawn");
  assert.equal(conversation.metadata.pendingAppToolApprovals, undefined, "the chat itself is not changed");
});
