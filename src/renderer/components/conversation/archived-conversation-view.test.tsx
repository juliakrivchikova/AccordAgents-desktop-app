import assert from "node:assert/strict";
import test from "node:test";
import { act, create, type ReactTestInstance } from "react-test-renderer";

import type { Conversation } from "../../../shared/types";
import { archivedDecisions } from "./archived-conversation-data";
import { ArchivedConversationView } from "./archived-conversation-view";
import { ConversationPanel, type ConversationPanelProps } from "./conversation-panel";

// Records of the old review and implementation-plan modes, as their
// orchestrator saved them (removed 2026-12-14): the archived view shows what
// each kept, and nothing it does reaches the main process.

const textOf = (node: ReactTestInstance | string): string =>
  typeof node === "string" ? node : node.children.map(textOf).join("");

function render(element: JSX.Element): { text: string; root: ReactTestInstance; unmount: () => void } {
  let renderer: ReturnType<typeof create> | undefined;
  act(() => { renderer = create(element); });
  return { text: textOf(renderer!.root), root: renderer!.root, unmount: () => act(() => renderer!.unmount()) };
}

function withNoBridge<T>(run: () => T): { result: T; calls: string[] } {
  const calls: string[] = [];
  const bridge = new Proxy({}, { get: (_target, name) => () => { calls.push(String(name)); return Promise.resolve(undefined); } });
  const host = globalThis as unknown as { window?: { consensus?: unknown } };
  const hadWindow = "window" in host;
  const previous = host.window?.consensus;
  if (!hadWindow) host.window = {};
  host.window!.consensus = bridge;
  try {
    return { result: run(), calls };
  } finally {
    if (hadWindow) host.window!.consensus = previous;
    else delete host.window;
  }
}

const AT = "2026-03-02T10:00:00.000Z";

/** A plan finished in its last step: the final plan only in metadata (no
 *  finalSummary, no summary message), its decisions answered, waiting and
 *  answered without their request saved, and an item the User commented on. */
const PLAN_RESULT_IN_METADATA = {
  id: "plan-1",
  title: "Plan: move uploads to S3",
  kind: "implementation-plan",
  createdAt: AT,
  updatedAt: "2026-03-02T11:00:00.000Z",
  messages: [
    { id: "m-1", role: "user", content: "Plan moving uploads to S3.", createdAt: AT },
    { id: "m-2", role: "participant", participantId: "codex", participantLabel: "Codex", content: "Draft from Codex: use presigned URLs.", createdAt: "2026-03-02T10:05:00.000Z" },
    { id: "m-3", role: "participant", participantId: "claude", participantLabel: "Claude", content: "Working", createdAt: "2026-03-02T10:06:00.000Z", progressPhase: "initial", status: "pending" }
  ],
  findings: [{
    id: "f-1",
    title: "Presigned uploads",
    description: "Clients upload straight to S3.",
    claim: "Use presigned PUT URLs.",
    evidence: "The API server buffers every upload today.",
    action: "Add an endpoint that signs uploads.",
    sourceParticipantId: "codex",
    sourceParticipantLabel: "Codex",
    sourceItems: [{ participantId: "claude", participantLabel: "Claude", title: "Direct uploads", claim: "", evidence: "", action: "", rawContent: "Claude's original plan: direct uploads with a 15 minute expiry." }],
    severity: "High",
    status: "Confirmed",
    rounds: [{ id: "r-1", roundIndex: 1, participantId: "gemini", participantLabel: "Gemini", stance: "originator-rebuttal", content: "Keep the expiry short.", createdAt: "2026-03-02T10:20:00.000Z" }],
    createdAt: "2026-03-02T10:10:00.000Z"
  }],
  metadata: {
    implementationPlanFinalMarkdown: "## Final plan\n\n1. Sign uploads on the API.\n2. Drop the buffering proxy.",
    planDecisionRequests: [{
      id: "d-1", title: "Bucket region", question: "Which region holds the bucket?", impact: "Latency for EU users.",
      options: [{ id: "eu", label: "eu-central-1" }, { id: "us", label: "us-east-1" }], recommendedOptionId: "eu",
      sourceParticipantIds: ["codex"], sourceParticipantLabels: ["Codex"], createdAt: "2026-03-02T10:12:00.000Z"
    }],
    pendingDecisions: [{
      id: "d-2", title: "Retention", question: "How long are uploads kept?", impact: "Storage cost.",
      options: [{ id: "30", label: "30 days" }], sourceParticipantIds: ["claude"], sourceParticipantLabels: ["Claude"], createdAt: "2026-03-02T10:13:00.000Z"
    }],
    planDecisionReplies: [
      { id: "rep-1", decisionId: "d-1", role: "user", content: "Most users are in Germany.", createdAt: "2026-03-02T10:14:00.000Z" },
      { id: "rep-2", decisionId: "d-1", role: "participant", participantLabel: "Codex", content: "Then eu-central-1.", createdAt: "2026-03-02T10:15:00.000Z" }
    ],
    implementationPlanAnswers: [
      { decisionId: "d-1", selectedOptionId: "eu", answer: "Decision: Bucket region\nSelected option: eu-central-1", answerSource: "user" },
      { decisionId: "d-old", answer: "Decision: Virus scanning\nQuestion: Scan uploads before use?\nSelected option: Yes, with ClamAV", answerSource: "automatic" }
    ],
    planItemReviews: [{ findingId: "f-1", status: "commented", comment: "Also log every signed URL.", createdAt: AT, updatedAt: "2026-03-02T10:30:00.000Z" }]
  }
} as unknown as Conversation;

/** An early code review: no findings list, a finding without rounds, a
 *  message with no text, its result as finalSummary and again as a summary
 *  message, and metadata with none of the plan fields. */
const PARTIAL_OLD_REVIEW = {
  id: "review-1",
  title: "Review of the auth refactor",
  kind: "code-review",
  createdAt: "2025-11-20T09:00:00.000Z",
  updatedAt: "2025-11-20T09:30:00.000Z",
  messages: [
    { id: "a", role: "participant", participantLabel: "Codex", content: "P1|T:Token is logged|S:High\nC: The refresh token is written to the log.\nE: auth.ts line 40\nA: Drop it from the log line.", createdAt: "2025-11-20T09:05:00.000Z" },
    { id: "b", role: "participant", participantLabel: "Claude", createdAt: "2025-11-20T09:06:00.000Z" },
    { id: "c", role: "summary", content: "Ship it after removing the token from the log.", createdAt: "2025-11-20T09:20:00.000Z" }
  ],
  finalSummary: "Ship it after removing the token from the log.",
  metadata: { running: false }
} as unknown as Conversation;

test("a plan whose result is only in metadata shows the final plan, every decision with its answer and thread, and the item review", () => {
  const { result: view, calls } = withNoBridge(() => render(
    <ArchivedConversationView conversation={PLAN_RESULT_IN_METADATA} hasOlderMessages={false} olderMessagesLoading={false} onLoadOlderMessages={() => undefined} />
  ));
  for (const stored of [
    "Sign uploads on the API.", "Drop the buffering proxy.",
    "Bucket region", "Which region holds the bucket?", "eu-central-1", "Most users are in Germany.", "Then eu-central-1.",
    "Retention", "How long are uploads kept?",
    "Virus scanning", "Scan uploads before use?",
    "Presigned uploads", "Use presigned PUT URLs.", "The API server buffers every upload today.", "Add an endpoint that signs uploads.",
    "Claude's original plan: direct uploads with a 15 minute expiry.", "Gemini", "Keep the expiry short.",
    "Also log every signed URL.",
    "Plan moving uploads to S3.", "Draft from Codex: use presigned URLs."
  ]) {
    assert.ok(view.text.includes(stored), `shows ${JSON.stringify(stored)}`);
  }
  assert.ok(!view.text.includes("Working"), "a progress line is not a message");
  assert.ok(view.text.includes("Codex"), "authors are named");
  assert.ok(view.text.includes(new Date("2026-03-02T10:15:00.000Z").toLocaleString()), "with the time of a reply");
  assert.equal(view.root.findAll((node) => node.type === "button" || node.type === "textarea" || node.type === "input").length, 0, "nothing to answer, run or edit");
  view.unmount();
  assert.deepEqual(calls, [], "it asks the main process for nothing");
});

test("a partly filled old review opens, its summary shown once and its line-protocol message readable", () => {
  const view = render(
    <ArchivedConversationView conversation={PARTIAL_OLD_REVIEW} hasOlderMessages={false} olderMessagesLoading={false} onLoadOlderMessages={() => undefined} />
  );
  assert.equal(view.text.split("Ship it after removing the token from the log.").length - 1, 1, "finalSummary and its summary message are one result");
  assert.ok(view.text.includes(new Date("2025-11-20T09:20:00.000Z").toLocaleString()), "the result keeps the time of the summary message it repeats");
  assert.ok(view.text.includes("The refresh token is written to the log."));
  assert.ok(!view.text.includes("P1|T:"), "the line protocol is shown as its items, not raw");
  view.unmount();
});

/** Values of another type than the old modes wrote, as a hand-edited or much
 *  older record may hold. */
const ODD_VALUES = {
  id: "odd-1",
  title: "Old plan",
  kind: "implementation-plan",
  createdAt: {},
  updatedAt: 7,
  finalSummary: 7,
  messages: [null, 3, { id: "x", role: "participant", content: 5 }, { role: "participant", participantId: 7, participantLabel: {}, content: "Still readable.", createdAt: {} }, { id: "y", role: {}, content: "A role of another type." }],
  findings: [null, {
    id: "f-odd", title: "Odd item", severity: {}, status: 3, claim: {}, description: "Described.",
    rounds: [null, { content: "A round with a numeric stance.", stance: 4, participantLabel: [] }],
    sourceItems: [{ rawContent: {}, title: "Source title", participantLabel: 2 }]
  }],
  metadata: {
    implementationPlanFinalMarkdown: {},
    planDecisionRequests: [{ id: "d-q", title: "", question: "Only a question?", impact: 3, options: [{ id: "a", label: "Option A", description: {} }, null], sourceParticipantLabels: [1] }, "d-bad"],
    planDecisionReplies: [{ decisionId: "d-q", content: "A reply without an id.", role: "participant", participantLabel: {} }],
    implementationPlanAnswers: [{ decisionId: "d-q", answer: 5 }],
    pendingDecisionSelections: { "d-q": 3 },
    planItemReviews: [{ findingId: "f-odd", status: "commented", comment: {} }]
  }
} as unknown as Conversation;

test("a record with values of an unexpected type still opens and shows what is readable", () => {
  const view = render(
    <ArchivedConversationView conversation={ODD_VALUES} hasOlderMessages={false} olderMessagesLoading={false} onLoadOlderMessages={() => undefined} />
  );
  for (const stored of ["Still readable.", "A role of another type.", "Odd item", "Described.", "A round with a numeric stance.", "Source title", "Only a question?", "Option A", "A reply without an id."]) {
    assert.ok(view.text.includes(stored), `shows ${JSON.stringify(stored)}`);
  }
  view.unmount();
});

test("a decision counts as answered only with a saved answer or a closed thread, and its last answer wins", () => {
  const answered = (conversation: Conversation): Record<string, boolean> =>
    Object.fromEntries(archivedDecisions(conversation).map((decision) => [decision.id, decision.answered]));
  assert.deepEqual(answered(PLAN_RESULT_IN_METADATA), { "d-old": true, "d-1": true, "d-2": false });

  const request = PLAN_RESULT_IN_METADATA.metadata.planDecisionRequests;
  const failedRun = { ...PLAN_RESULT_IN_METADATA, metadata: { planDecisionRequests: request } } as unknown as Conversation;
  assert.deepEqual(answered(failedRun), { "d-1": false }, "a run that failed after asking left its question unanswered");

  const closedThread = { ...PLAN_RESULT_IN_METADATA, metadata: { planDecisionRequests: request, pendingDecisionResolutions: { "d-1": true } } } as unknown as Conversation;
  assert.deepEqual(answered(closedThread), { "d-1": true });

  const answeredTwice = { ...PLAN_RESULT_IN_METADATA, metadata: { planDecisionRequests: request, implementationPlanAnswers: [
    { decisionId: "d-1", selectedOptionId: "us", answer: "us-east-1" },
    { decisionId: "d-1", selectedOptionId: "eu", answer: "eu-central-1" }
  ] } } as unknown as Conversation;
  const [decision] = archivedDecisions(answeredTwice);
  assert.equal(decision!.selectedOptionId, "eu");
  assert.deepEqual(decision!.notes.map((note) => note.content), ["eu-central-1"]);
});

test("an old record opened from the app shows in the archived view and loads its earlier pages there", () => {
  let olderLoads = 0;
  const props = {
    state: { conversation: PARTIAL_OLD_REVIEW, messagePage: { hasMoreBefore: true, totalMessages: 400 }, olderMessagesLoading: false },
    view: { hasResultContext: true, isOpeningConversation: false, conversationKind: "code-review" },
    conversationActions: { loadOlderConversationMessages: async () => { olderLoads += 1; }, jumpToParticipantLastMessage: () => undefined }
  } as unknown as ConversationPanelProps;
  const view = render(<ConversationPanel {...props} />);
  assert.equal(view.root.findAll((node) => node.props["data-testid"] === "archived-conversation" && typeof node.type === "string").length, 1);
  const [loadOlder] = view.root.findAll((node) => node.type === "button");
  assert.ok(loadOlder, "a way to its earlier messages");
  act(() => { loadOlder!.props.onClick(); });
  assert.equal(olderLoads, 1);
  view.unmount();
});
