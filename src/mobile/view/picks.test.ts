import assert from "node:assert/strict";
import test from "node:test";
import type { Draft, Pick } from "../data/drafts";
import { signedPaperAsks } from "../../shared/signedPaperWords";
import { readCard, type Card } from "../protocol/cards";
import type { CardAnswer } from "../queue/card-answer";
import { givenBy, isNoteOpen, picksOf, questionsOf, sentFiles, takesNote, withPick } from "./picks";

const base = { conversationId: "chat", title: "Choice", summary: "Which?", allowsCustomAnswer: true, allowsCancel: true, status: "pending", createdAt: "" } as const;
const choice: Card = { ...base, id: "c", kind: "choice", options: [{ id: "a", label: "Blue" }, { id: "b", label: "Green" }], recommendedOptionId: "b" };
const colors = [{ label: "Blue" }, { label: "Green" }];
const questions: Card = { ...base, id: "q", kind: "permission", options: [], questions: [
  { id: "many", question: "Which?", options: colors, multiSelect: true, allowsOther: true }, { id: "open", question: "Why?", options: [], multiSelect: false, allowsOther: false },
  { id: "token", question: "Token?", options: [], multiSelect: false, allowsOther: true, secret: true }
] };
const [many, open, token] = questionsOf(questions);
const locked: Card = { ...base, id: "l", kind: "permission", options: [], questions: [{ id: "q1", question: "Change locked text?", options: [{ label: "Allow this change" }, { label: "Keep as it is" }], multiSelect: false, allowsOther: true }],
  blocksTask: { taskId: "t", title: "Export", participantId: "p", handle: "drew", lockedChange: { artifactId: "a", id: "1", to: "Two", option: "Allow this change" } } };
const long = "x".repeat(20_001);

/** A draft she has made up change by change. */
const drafted = (card: Card, ...changes: Array<Record<string, Partial<Pick>>>): Draft =>
  changes.flatMap((change) => Object.entries(change)).reduce<Draft>((draft, [id, change]) =>
    ({ ...draft, ...withPick(card, draft, questionsOf(card).find((question) => question.id === id)!, change) }), {});

const CASES: Array<{ name: string; card: Card; picks: Record<string, Partial<Pick>>; given: CardAnswer | undefined }> = [
  { name: "an option with a note", card: choice, picks: { c: { options: ["a"], note: " dark " } }, given: { option: "a", note: "dark" } },
  { name: "own words, whole", card: choice, picks: { c: { options: [], isOwn: true, own: ` ${long} ` } }, given: { custom: long } },
  { name: "own words not written yet", card: choice, picks: { c: { options: [], isOwn: true, own: " ", note: "dark" } }, given: undefined },
  { name: "own words left for an option", card: choice, picks: { c: { options: ["a"], isOwn: false, own: "Red" } }, given: { option: "a" } },
  { name: "several in the order offered, with own words", card: questions, picks: { many: { options: ["Green", "Blue"], isOwn: true, own: "Red" } }, given: { questionAnswers: { many: { selected: ["Blue", "Green"], other: "Red" } } } },
  { name: "to a CLI, no more than it takes", card: questions, picks: { open: { own: long } }, given: { questionAnswers: { open: { selected: [], other: long.slice(1) } } } },
  { name: "a secret with its note", card: questions, picks: { token: { own: "hunter2", note: "old" } }, given: { questionAnswers: { token: { selected: [], other: "hunter2", note: "old" } } } },
  { name: "a note alone answers nothing", card: questions, picks: { many: { note: "dark" } }, given: undefined },
  { name: "own words without the note of an option left for them", card: choice, picks: { c: { options: [], isOwn: true, own: "Red", note: "dark" } }, given: { custom: "Red" } },
  { name: "what is wrong with a change of locked text she keeps out", card: locked, picks: { q1: { options: ["Keep as it is"], note: " Too long " } }, given: { questionAnswers: { q1: { selected: ["Keep as it is"], note: "Too long" } } } },
  { name: "a change of locked text let through, without the words left behind", card: locked, picks: { q1: { options: ["Allow this change"], note: "Too long" } }, given: { questionAnswers: { q1: { selected: ["Allow this change"] } } } },
  { name: "own words begun on a change of locked text in the app of before, where no field shows them now", card: locked, picks: { q1: { options: [], isOwn: true, own: "Too long" } }, given: undefined },
  { name: "a question left without words does not hold the others", card: questions, picks: { many: { isOwn: true }, open: { own: "Because" } }, given: { questionAnswers: { open: { selected: [], other: "Because" } } } }
];
for (const { name, card, picks, given } of CASES) test(`submitted: ${name}`, () => assert.deepEqual(givenBy(card, picksOf(card, drafted(card, picks))), given));

test("the recommendation is picked up front, and other options start over", () => {
  const later = { ...choice, recommendedOptionId: "a", options: [{ id: "a", label: "Blue" }] };
  const draft = drafted(choice, { c: { options: ["a"], note: "dark" } });
  assert.deepEqual([picksOf(choice, undefined).c, picksOf(choice, draft).c, picksOf(later, draft).c], [{ options: ["b"] }, { options: ["a"], note: "dark" }, { options: ["a"] }]);
});

test("a note keeps its words under another pick, and under her own answer", () => {
  const moved = [{ options: ["b"] }, { options: [], isOwn: true }].map((next) => picksOf(choice, drafted(choice, { c: { options: ["a"], note: "dark" } }, { c: next })).c);
  assert.deepEqual(moved, [{ options: ["b"], note: "dark" }, { options: [], isOwn: true, note: "dark" }]);
});

test("words for a secret question are never among the picks that are written on the phone", () => {
  const draft = drafted(questions, { token: { own: "hunter2" } }, { token: { hasNoteOpen: true } }, { token: { note: "from the vault" } }, { many: { options: ["Blue"] } });
  assert.deepEqual(picksOf(questions, draft).token, { options: [], own: "hunter2", note: "from the vault", hasNoteOpen: true });
  assert.doesNotMatch(JSON.stringify({ ...draft, secrets: undefined }), /hunter2|vault/);
});

test("a note opens only where it goes with an answer", () => {
  const can = [takesNote(many!, { options: [] }), takesNote(many!, { options: ["Blue"] }), takesNote(many!, { options: [], isOwn: true }), takesNote(open!, { options: [] }), takesNote(token!, { options: [], own: "x" })];
  assert.deepEqual(can, [false, true, true, false, true]);
  assert.deepEqual([isNoteOpen({ options: ["Blue"] }, true), isNoteOpen({ options: ["Blue"], hasNoteOpen: false }, true), isNoteOpen({ options: ["Blue"] }, false)], [true, false, false], "what she attached is in sight");
  assert.equal(questionsOf(locked)[0]!.takesOwn, false, "yes or no, whatever an older server offers");
});

test("a question about a signed paper links it by name; one raised without it, or in other words, is read as it came", () => {
  const paper = { artifactId: "a-1", name: "Plan" };
  const linkedOf = (question: string, named?: object): string | undefined =>
    questionsOf(readCard({ ...questions, questions: [{ id: "q1", question, options: colors, ...(named ? { paper: named } : {}) }] })!)[0]!.linked;
  assert.equal(linkedOf(signedPaperAsks("Plan"), paper), signedPaperAsks("[Plan](#artifact:a-1)"));
  assert.deepEqual([linkedOf(signedPaperAsks("Plan")), linkedOf("About Plan?", paper), linkedOf(signedPaperAsks("Plan"), { name: "Plan" })], [undefined, undefined, undefined]);
});

test("a file alone answers in her own words, and goes only with the question she answered", () => {
  const file = (question: string) => ({ kind: "file" as const, dataBase64: "AA==", mimeType: "text/plain", filename: "log.txt", for: question });
  const draft = drafted(questions, { many: { isOwn: true } });
  const given = givenBy(questions, picksOf(questions, draft), [file("many")])!;
  assert.deepEqual(given, { questionAnswers: { many: { selected: [] } } });
  assert.deepEqual(sentFiles(given, [file("many"), file("open")]).map((one) => one.for), ["many"]);
  const own = drafted(choice, { c: { options: [], isOwn: true } });
  assert.deepEqual(givenBy(choice, picksOf(choice, own), [file("c")]), { custom: "" });
  assert.deepEqual(sentFiles({ option: "a" }, [file("c")]), [], "she picked an option instead");
  assert.deepEqual(questionsOf(questions).map(({ takesFiles }) => takesFiles), [true, true, false], "a secret takes none");
});
