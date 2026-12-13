// The phone's copy of a running reply carries its words and steps in the
// order they came (the User, 2026-11-28; shared/liveReplyOrder.ts), by the
// text it is sent: the newest part of a long reply, without the whitespace
// around it.
import assert from "node:assert/strict";
import test from "node:test";

import type { Conversation, ReviewProgress } from "../shared/types";
import { liveTimelineEvents } from "./hubPhoneState";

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
