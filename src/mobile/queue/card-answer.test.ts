import assert from "node:assert/strict";
import test from "node:test";
import type { Card } from "../protocol/cards";
import { allowedBy, answerOf, type CardAnswer } from "./card-answer";

const card = (more: Partial<Card>): Card => ({
  id: "card", kind: "permission", conversationId: "chat", title: "", summary: "", allowsCustomAnswer: false, allowsCancel: false, status: "pending", createdAt: "",
  options: [{ id: "allow", label: "Allow" }, { id: "deny", label: "Deny" }], ...more
});
const plan = card({ options: [{ id: "acceptEdits", label: "Yes, auto-accept edits" }, { id: "keep", label: "No, keep planning" }],
  plan: { intro: "", text: "1. Read", isPlan: true, question: "", feedbackOptionId: "keep", feedbackPlaceholder: "" } });
const own = { approve: true, codexDecisionId: "acceptForSession" } as NonNullable<Card["optionAnswers"]>[string];

const CASES: Array<{ name: string; card: Card; given: CardAnswer; answer: Record<string, unknown>; label: string }> = [
  { name: "a permission", card: card({}), given: { option: "deny" }, answer: { approve: false }, label: "Deny" },
  { name: "a changed member goes back with it", card: card({ draftOverride: { handle: "drew" } }), given: { option: "allow" }, answer: { approve: true, draftOverride: { handle: "drew" } }, label: "Allow" },
  { name: "a sign-in, where it landed", card: card({}), given: { option: "allow", signInCallbackUrl: "http://localhost:1/cb" }, answer: { approve: true, signInCallbackUrl: "http://localhost:1/cb" }, label: "Allow" },
  { name: "for the rest of the chat", card: card({ chatScopeLabel: "Don't ask again in this chat" }), given: { option: "deny", chatScope: true }, answer: { approve: false, scope: "chat" }, label: "Deny, don't ask again in this chat" },
  { name: "with that box empty", card: card({ chatScopeLabel: "Don't ask again in this chat" }), given: { option: "allow" }, answer: { approve: true, scope: "once" }, label: "Allow" },
  { name: "a choice of the CLI's own", card: card({ options: [{ id: "session", label: "For this session" }], optionAnswers: { session: own } }), given: { option: "session" }, answer: own, label: "For this session" },
  { name: "a plan taken", card: plan, given: { option: "acceptEdits", feedback: "typed, then not sent" }, answer: { approve: true, planDecision: { optionId: "acceptEdits" } }, label: "Yes, auto-accept edits" },
  { name: "a plan sent back", card: plan, given: { option: "keep", feedback: " Add tests " }, answer: { approve: false, planDecision: { optionId: "keep", feedback: "Add tests" } }, label: "No, keep planning" },
  { name: "questions", card: card({ questions: [] }), given: { questionAnswers: { q1: { selected: ["Blue"] } } }, answer: { approve: true, questionAnswers: { q1: { selected: ["Blue"] } } }, label: "Answered" },
  { name: "questions, cancelled", card: card({ questions: [] }), given: { cancel: true }, answer: { approve: false }, label: "Cancelled" },
  { name: "a choice", card: card({ kind: "choice", options: [{ id: "a", label: "Blue" }] }), given: { option: "a", note: "the dark one" }, answer: { selectedOptionId: "a", note: "the dark one" }, label: "Blue" },
  { name: "a choice in her own words", card: card({ kind: "choice" }), given: { custom: "Green" }, answer: { selectedOptionId: "__custom__", customAnswer: "Green" }, label: "Green" },
  { name: "a choice, cancelled", card: card({ kind: "choice" }), given: { cancel: true }, answer: { cancel: true }, label: "Cancelled" }
];

for (const { name, card: asked, given, answer, label } of CASES) test(name, () => assert.deepEqual(answerOf(asked, given), { answer, label }));

test("an answer that lets locked text change is one the phone confirms first; keeping it, or her own words, is not", () => {
  const lockedChange = { artifactId: "a", id: "1", to: "One file.", option: "Allow this change" };
  const asked = card({ questions: [], blocksTask: { taskId: "t", title: "Export", participantId: "p", handle: "taylor", lockedChange } });
  const answer = (selected: string[], other?: string): CardAnswer => ({ questionAnswers: { q1: { selected, ...(other ? { other } : {}) } } });
  assert.equal(allowedBy(asked, answer(["Allow this change"])), lockedChange);
  assert.equal(allowedBy(asked, answer(["Keep as it is"])), undefined);
  assert.equal(allowedBy(asked, answer([], "Allow this change")), undefined);
  assert.equal(allowedBy(card({ questions: [] }), answer(["Allow this change"])), undefined);
});
