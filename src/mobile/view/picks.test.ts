import assert from "node:assert/strict";
import test from "node:test";
import type { Pick } from "../data/drafts";
import type { Card } from "../protocol/cards";
import type { CardAnswer } from "../queue/card-answer";
import { givenBy, offeredBy, picksOf } from "./picks";

const base = { conversationId: "chat", title: "Choice", summary: "Which?", allowsCustomAnswer: true, allowsCancel: true, status: "pending", createdAt: "" } as const;
const choice: Card = { ...base, id: "c", kind: "choice", options: [{ id: "a", label: "Blue" }, { id: "b", label: "Green" }], recommendedOptionId: "b" };
const colors = [{ label: "Blue" }, { label: "Green" }];
const questions: Card = { ...base, id: "q", kind: "permission", options: [], questions: [
  { id: "many", question: "Which?", options: colors, multiSelect: true, allowsOther: true }, { id: "open", question: "Why?", options: [], multiSelect: false, allowsOther: false }
] };

const CASES: Array<{ name: string; card: Card; picks: Record<string, Pick>; given: CardAnswer | undefined }> = [
  { name: "an option with a note", card: choice, picks: { c: { options: ["a"], note: " dark " } }, given: { option: "a", note: "dark" } },
  { name: "own words", card: choice, picks: { c: { options: [], isOwn: true, own: " Red " } }, given: { custom: "Red" } },
  { name: "own words not written yet", card: choice, picks: { c: { options: [], isOwn: true, own: " ", note: "dark" } }, given: undefined },
  { name: "own words left for an option", card: choice, picks: { c: { options: ["a"], isOwn: false, own: "Red" } }, given: { option: "a" } },
  { name: "several in the order offered, with own words", card: questions, picks: { many: { options: ["Green", "Blue"], isOwn: true, own: "Red" } }, given: { questionAnswers: { many: { selected: ["Blue", "Green"], other: "Red" } } } },
  { name: "a question without options, cut to what is taken", card: questions, picks: { open: { options: [], own: "x".repeat(20_001) } }, given: { questionAnswers: { open: { selected: [], other: "x".repeat(20_000) } } } },
  { name: "a note alone answers nothing", card: questions, picks: { many: { options: [], note: "dark" } }, given: undefined }
];
for (const { name, card, picks, given } of CASES) test(`submitted: ${name}`, () => assert.deepEqual(givenBy(card, picks), given));

test("the recommendation is picked up front, and other options start over", () => {
  const picks = { c: { options: ["a"] } };
  const later = { ...choice, recommendedOptionId: "a", options: [{ id: "a", label: "Blue" }] };
  assert.deepEqual([picksOf(choice, undefined).c, picksOf(choice, { offered: offeredBy(choice), picks }).c, picksOf(later, { offered: offeredBy(choice), picks: { c: { options: ["b"] } } }).c],
    [{ options: ["b"] }, { options: ["a"] }, { options: ["a"] }]);
});
