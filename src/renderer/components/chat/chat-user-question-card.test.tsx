import assert from "node:assert/strict";
import test from "node:test";
import { act, create, type ReactTestInstance } from "react-test-renderer";

import type { ChatAppToolApproval, ChatParticipant, ChatUserQuestionAnswers, ChatUserQuestionSet } from "../../../shared/types";
import { ChatAppToolApprovalCard } from "./chat-app-tool-approval-card";
import { chatAppToolApprovals } from "./chat-app-tool-data";

const participants = [{ id: "p-drew", handle: "drew", roleConfigId: "software-engineer", kind: "claude-code" }] as unknown as ChatParticipant[];
const textOf = (node: ReactTestInstance | string): string => typeof node === "string" ? node : node.children.map(textOf).join("");

const QUESTIONS: ChatUserQuestionSet = {
  questions: [
    { id: "q1", header: "Color", question: "Which color do you prefer?", options: [{ label: "Blue", description: "Calm" }, { label: "Red" }], multiSelect: false, allowsOther: true },
    { id: "q2", header: "Fruits", question: "Which fruits do you like?", options: [{ label: "Apple" }, { label: "Banana" }], multiSelect: true, allowsOther: true },
    { id: "token", header: "Token", question: "Paste the API token", options: [], multiSelect: false, allowsOther: true, secret: true }
  ]
};

function questionCard(patch: Partial<ChatAppToolApproval> = {}): ChatAppToolApproval {
  return {
    id: "question-1", conversationId: "chat-1", requesterParticipantId: "p-drew", requesterHandle: "drew", requesterRoleConfigId: "software-engineer",
    toolName: "app_tool_permission", capability: "permissions.request", status: "pending", summary: "Which color do you prefer? (+2 more)",
    request: { kind: "toolPermission", agentMode: "default", toolName: "AskUserQuestion", userQuestion: QUESTIONS },
    createdAt: "2026-12-01T09:00:00.000Z", updatedAt: "2026-12-01T09:00:00.000Z", ...patch
  } as ChatAppToolApproval;
}

function render(approval: ChatAppToolApproval) {
  const answers: Array<{ approve: boolean; questionAnswers?: ChatUserQuestionAnswers }> = [];
  let renderer!: ReturnType<typeof create>;
  act(() => {
    renderer = create(
      <ChatAppToolApprovalCard approval={approval} participants={participants} savedParticipants={[]} roles={[]} submitting={false}
        onRespond={async (_id, approve, _scope, _draft, _codex, _plan, questionAnswers) => { answers.push({ approve, questionAnswers }); }} />
    );
  });
  const root = renderer.root;
  const block = (id: string) => root.find((node) => node.props["data-question-id"] === id);
  const input = (id: string, label: string) => block(id).findAll((node) => node.type === "input" && node.props.type !== "password")
    .find((node) => textOf(node.parent!).includes(label))!;
  const field = (id: string, name: string) => block(id).find((node) => (node.type === "textarea" || node.type === "input") && node.props["aria-label"] === name);
  const type = (id: string, name: string, value: string) => act(() => { field(id, name).props.onChange({ target: { value } }); });
  const pick = (id: string, label: string) => act(() => { input(id, label).props.onChange(); });
  const submitButton = () => root.find((node) => node.type === "button" && /chat-approval-submit/.test(String(node.props.className)));
  const submit = () => act(() => { submitButton().props.onClick(); });
  const cancel = () => act(() => { root.find((node) => node.type === "button" && node.props.className === "chat-choice-cancel").props.onClick(); });
  return { root, answers, pick, type, field, submit, cancel, submitButton, text: () => textOf(root), unmount: () => renderer.unmount() };
}

test("a CLI's questions are one card: every question with its options, own words where it takes them, one Submit and one Cancel", () => {
  const card = render(questionCard());
  const text = card.text();
  for (const words of ["Question", "Color", "Which color do you prefer?", "Calm", "Fruits", "Which fruits do you like?", "Token", "Paste the API token", "Write your own answer"]) {
    assert.ok(text.includes(words), words);
  }
  assert.deepEqual(card.root.findAll((node) => node.type === "input" && String(node.props.name).endsWith(":question-1:q1")).map((node) => node.props.type), ["radio", "radio", "radio"]);
  assert.deepEqual(card.root.findAll((node) => node.type === "input" && String(node.props.name).endsWith(":question-1:q2")).map((node) => node.props.type), ["checkbox", "checkbox", "checkbox"]);
  assert.equal(card.field("token", "Your answer").props.type, "password", "a secret is hidden as she types");
  assert.equal(card.submitButton().props.disabled, true, "nothing answered yet");

  card.pick("q1", "Blue");
  card.type("q1", "Add a note", "navy if possible");
  card.pick("q2", "Apple");
  card.pick("q2", "Banana");
  card.pick("q2", "Write your own answer");
  card.type("q2", "Your answer", "Mango");
  card.type("token", "Your answer", "sk-1");
  assert.equal(card.submitButton().props.disabled, false);
  card.submit();
  assert.deepEqual(card.answers, [{ approve: true, questionAnswers: {
    q1: { selected: ["Blue"], note: "navy if possible" },
    q2: { selected: ["Apple", "Banana"], other: "Mango" },
    token: { selected: [], other: "sk-1" }
  } }]);
  card.unmount();

  // One answer for a single-choice question: her own words replace the pick.
  const single = render(questionCard());
  single.pick("q1", "Red");
  single.pick("q1", "Write your own answer");
  single.type("q1", "Your answer", "Green");
  single.submit();
  assert.deepEqual(single.answers[0]!.questionAnswers, { q1: { selected: [], other: "Green" } }, "a question she did not answer is left out");
  single.cancel();
  assert.deepEqual(single.answers[1], { approve: false, questionAnswers: undefined }, "Cancel answers nothing");
  single.unmount();
});

test("an answered question card folds to one line: what she answered, a secret hidden; a closed one says it was not answered", () => {
  const answered = render(questionCard({ status: "approved", questionAnswers: { q1: { selected: ["Blue"], note: "A darker one" },
    q2: { selected: ["Banana"], other: "Mango" }, token: { selected: [], hidden: true } }, answeredBy: { participantId: "p-main", handle: "main" } }));
  assert.match(answered.text(), /Blue; Banana, Mango; \(hidden\) · main session/);
  assert.doesNotMatch(answered.text(), /Submit/);
  // Opened (the User, 2026-12-13): every question as it asked, what was picked,
  // the words typed, a secret's left out, and who answered.
  const line = answered.root.find((node) => node.type === "button" && node.props.className === "chat-card-row");
  act(() => line.props.onClick());
  const body = textOf(answered.root.find((node) => node.props.className === "chat-used-card-body"));
  for (const asked of ["Which color do you prefer?", "Calm", "Which fruits do you like?", "Apple", "Paste the API token"]) assert.ok(body.includes(asked), asked);
  const picked = answered.root.findAll((node) => node.props.className === "is-picked").map((node) => textOf(node.find((child) => child.type === "strong")));
  assert.deepEqual(picked, ["Blue", "Banana"]);
  assert.match(body, /NoteA darker one/);
  assert.match(body, /Your answerMango/);
  assert.match(body, /Hidden: a secret answer is not kept\./);
  assert.match(body, /Answered by the main session/);
  assert.equal(answered.root.find((node) => node.props.className === "chat-used-card-body").findAll((node) => node.type === "input" || node.type === "textarea").length, 0, "read-only");
  answered.unmount();
  // Recorded, but its call ended and it could not be sent on: said on the card.
  const undelivered = render(questionCard({ status: "approved", questionAnswers: { q1: { selected: ["Blue"] } }, questionDetachedAt: "2026-12-01T00:00:00.000Z",
    error: "Your answer did not reach @drew: the chat was archived." }));
  const row = undelivered.root.find((node) => node.type === "button" && node.props.className === "chat-card-row");
  act(() => row.props.onClick());
  assert.match(textOf(undelivered.root.find((node) => node.props.className === "chat-used-card-body")), /did not reach @drew: the chat was archived/, "said when opened");
  undelivered.unmount();
  const closed = render(questionCard({ status: "expired", error: "Claude Code stopped waiting for this answer before it was given." }));
  assert.match(closed.text(), /Not answered/);
  closed.unmount();
  const cancelled = render(questionCard({ status: "denied" }));
  assert.match(cancelled.text(), /Cancelled/);
  cancelled.unmount();
  // Codex's Cancel is its own cancelled outcome; a turn that stopped closes it with why.
  const codexCancel = render(questionCard({ status: "cancelled" }));
  assert.match(codexCancel.text(), /Cancelled/);
  codexCancel.unmount();
  const stopped = render(questionCard({ status: "denied", error: "Tool permission request was cancelled because the chat run stopped." }));
  assert.match(stopped.text(), /Not answered/);
  stopped.unmount();
  // She wrote to the member instead of answering (the User, 2026-12-01).
  const declined = render(questionCard({ status: "denied", declinedByMessageId: "m-1" }));
  assert.match(declined.text(), /Declined/);
  declined.unmount();
  // A question answered as the member's next message is the same card.
  const asked = render(questionCard({ toolName: "app_chat_ask_user", capability: "questions.ask", request: { kind: "userQuestion", via: "app", userQuestion: QUESTIONS } as never }));
  assert.match(asked.text(), /Which fruits do you like\?/);
  asked.unmount();
});

test("question cards of every CLI are among the chat's cards: Claude Code's, Codex's and Grok's own, and the app's question tool", () => {
  const codex = questionCard({ id: "codex-q", toolName: "codex_auto_review_approval", request: {
    kind: "codexApproval", method: "grok/ask_user_question", requestId: 1, action: "question", userQuestion: QUESTIONS,
    options: [{ id: "submit", label: "Submit answers", outcome: "approve" }, { id: "cancel", label: "Cancel", outcome: "cancel" }]
  } as never });
  const asked = questionCard({ id: "ask-q", toolName: "app_chat_ask_user", capability: "questions.ask", request: { kind: "userQuestion", via: "app", userQuestion: QUESTIONS } as never });
  const broken = questionCard({ id: "broken-q", toolName: "app_chat_ask_user", request: { kind: "userQuestion", via: "app", userQuestion: { questions: [{ id: 1 }] } } as never });
  const conversation = { metadata: { pendingAppToolApprovals: [questionCard(), codex, asked, broken] } } as never;
  assert.deepEqual(chatAppToolApprovals(conversation).map((approval) => approval.id), ["question-1", "codex-q", "ask-q"], "a card not in the question card's shape is left out");
});

test("a question whose member's turn is gone stays answerable and says where her answer goes", () => {
  const card = render(questionCard({ questionDetachedAt: "2026-12-01T10:00:00.000Z" }));
  assert.match(card.text(), /@drew is no longer waiting on this question\. Your answer goes to it as a message\./);
  card.pick("q1", "Red");
  card.submit();
  assert.deepEqual(card.answers, [{ approve: true, questionAnswers: { q1: { selected: ["Red"] } } }]);
  card.unmount();
});
