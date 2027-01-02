import assert from "node:assert/strict";
import test from "node:test";
import { lockedChangeCards } from "../../shared/lockedChange";
import type { ArtifactDecision, DecisionCard, DecisionPlace, PhoneConfirmation } from "../../shared/types";
import type { Draft } from "../data/drafts";
import type { Chat } from "../protocol/chats";
import type { NewEntry, QueueEntry } from "../queue/entry";
import { sendMessage } from "../queue/operations";
import { addresseeOf, allowedChanges, answersMessages, applyingNow, decisionsIn, unreadAnswers, withDecision } from "./decisions";

const at = (minute: number): string => new Date(Date.UTC(2026, 11, 31, 10, minute)).toISOString();
const FORMAT: DecisionCard = { id: "format", question: "Which format?", options: [{ label: "Markdown", description: "Reads anywhere" }, { label: "HTML" }], recommended: 0 };
const STEPS: DecisionCard = { id: "steps", question: "Keep the steps?", options: [{ label: "Yes" }, { label: "No" }] };
const PAPER = { artifactId: "a", name: "Plan", version: 2 };
const open = [FORMAT, STEPS].map(({ id, question }): ArtifactDecision => ({ id, question }));

const picked = (draft: Draft | undefined, card: DecisionCard, change: Parameters<typeof withDecision>[2]): Draft =>
  ({ ...draft, ...withDecision(draft, decisionsIn([card], undefined, draft, [])[0]!, change) });
const sent = (draft: Draft, status: QueueEntry["status"], minute: number): QueueEntry => {
  const [entry] = sendMessage({ id: "c", members: [] }, [], answersMessages(decisionsIn([FORMAT, STEPS], open, draft, []), PAPER, () => "p-1")[0]!) as [NewEntry & { kind: "message.created" }];
  const comments = entry.payload.comments!.map((comment) => ({ ...comment, createdAt: at(minute) }));
  return { ...entry, payload: { ...entry.payload, comments }, createdAt: at(minute), updatedAt: at(minute), order: minute, status, attempts: 0, hub: true, ops: 3 };
};

test("all she picked goes as one message to the member, each answer with the question it is to", () => {
  const draft = picked(picked(undefined, FORMAT, { options: ["Markdown"] }), STEPS, { options: [], isOwn: true, own: " Only the failed ones " });
  const [entry] = sendMessage({ id: "c", members: [] }, [], answersMessages(decisionsIn([FORMAT, STEPS], open, draft, []), PAPER, () => "p-1")[0]!);
  const message = entry?.op?.kind === "message.create" ? entry.op.message : undefined;
  assert.deepEqual(entry?.hubDelivery?.targets, ["p-1"]);
  assert.deepEqual(message?.metadata?.comments?.map(({ text, place }) => [text, place]), [
    ["Markdown", { kind: "decision", ...PAPER, decisionId: "format", question: "Which format?", option: FORMAT.options[0] }],
    ["Only the failed ones", { kind: "decision", ...PAPER, decisionId: "steps", question: "Keep the steps?" }]
  ]);
  assert.match(message!.content, /Which format\?[^]*Markdown[^]*Keep the steps\?[^]*Only the failed ones/);
});

test("her answers go to the document's owner; when it is not in the chat, to the main session, and without one to the first member", () => {
  const members = ["ann", "drew", "main"].map((handle) => ({ id: `${handle}-id`, handle, mentionHandle: handle, kind: "claude-code" }));
  const to = (owner: string, chat: object = { mainSessionParticipantId: "main-id" }) => addresseeOf({ owner }, { id: "c", members, ...chat } as unknown as Chat);
  assert.deepEqual([to("drew"), to("gone"), to("user"), to("gone", {})], ["drew-id", "main-id", "main-id", "ann-id"]);
});

test("a pick is for the question as it was asked: put otherwise, or without that option, the card waits again", () => {
  const draft = picked(undefined, STEPS, { options: ["Yes"] });
  const given = (card: DecisionCard) => decisionsIn([card], undefined, draft, [])[0]!.given;
  assert.deepEqual(given(STEPS), { option: "Yes" });
  assert.equal(given({ ...STEPS, question: "Drop the steps?" }), undefined);
  assert.equal(given({ ...STEPS, options: [{ label: "All" }, { label: "None" }] }), undefined);
});

test("what she sent stands on its card before the document has it, unless her server refused it", () => {
  const draft = picked(undefined, FORMAT, { options: ["HTML"] });
  const made = (status: QueueEntry["status"], known = open, readAt = at(5)) =>
    (({ made: answer, isOnItsWay }) => [answer?.option, isOnItsWay])(decisionsIn([FORMAT], known, undefined, unreadAnswers([sent(draft, status, 10)], "a", readAt))[0]!);
  assert.deepEqual(made("queued"), ["HTML", true]);
  assert.deepEqual(made("acked"), ["HTML", undefined]);
  assert.deepEqual(made("refused"), [undefined, undefined]);
  // Read since: the document says itself what stands, also that the message was taken back.
  assert.deepEqual(made("acked", open, at(11)), [undefined, undefined]);
  const later = [{ ...open[0]!, answer: { option: "Markdown", at: at(12), messageId: "m" } }];
  assert.deepEqual(made("acked", later), ["Markdown", undefined], "decided on another device after that");
});

test("a decision is changed by another pick; the same one again leaves nothing to send", () => {
  const known = [{ ...open[1]!, answer: { words: "Only the failed ones", at: at(1), messageId: "m" } }];
  const given = (change: Parameters<typeof withDecision>[2]) => {
    const [decision] = decisionsIn([STEPS], known, undefined, []);
    assert.deepEqual([decision!.pick.isOwn, decision!.pick.own, decision!.given], [true, "Only the failed ones", undefined]);
    return decisionsIn([STEPS], known, withDecision(undefined, decision!, change), [])[0]!.given;
  };
  assert.deepEqual(given({ options: ["No"], isOwn: false }), { option: "No" });
  assert.deepEqual(given({ own: "Only the failed ones " }), undefined);
  assert.deepEqual(given({ own: "" }), undefined);
  assert.deepEqual(given({ own: "None" }), { words: "None" });
});

test("a change of locked text goes to the member who asked for it, with the phone's word on it alone", () => {
  const lock = { id: "l", setAt: "", passage: { from: 0, to: 3, quote: "One", before: "", after: "" }, asked: { id: "a1", to: "Two", by: "drew", at: "" } };
  const [change] = lockedChangeCards([lock], "Face ID") as [DecisionCard];
  const draft = picked(picked(undefined, FORMAT, { options: ["HTML"] }), change, { options: ["Allow this change"] });
  const decisions = decisionsIn([FORMAT, change], undefined, draft, []);
  assert.deepEqual(allowedChanges(decisions), [lock.asked]);
  const messages = answersMessages(decisions, PAPER, (card) => card.lock ? "drew-id" : "p-1", { deviceId: "phone" } as PhoneConfirmation);
  assert.deepEqual(messages.map(({ targetParticipantIds, comments }) => [targetParticipantIds, comments?.map(({ text, confirmation }) => [text, confirmation?.deviceId])]),
    [[["p-1"], [["HTML", undefined]]], [["drew-id"], [["Allow this change", "phone"]]]]);
  assert.equal((messages[1]!.comments![0]!.place as DecisionPlace).wording, "Two");
  const kept = decisionsIn([change], undefined, picked(undefined, change, { options: ["Keep as it is"] }), []);
  assert.deepEqual(allowedChanges(kept), [], "nothing to confirm");
});

test("two pieces of one locked text are two cards: one is allowed, with both wordings in the answer, the other kept", () => {
  const passage = { from: 0, to: 9, quote: "One, five", before: "", after: "" };
  const asks = [{ id: "a1", from: "One", to: "Two", by: "drew", at: "", passage: { ...passage, to: 3, quote: "One" } }, { id: "a2", from: "five", to: "", by: "drew", at: "", passage: { ...passage, from: 5, quote: "five" } }];
  const cards = lockedChangeCards([{ id: "l", setAt: "", passage, asks }], "Face ID") as [DecisionCard, DecisionCard];
  const decisions = decisionsIn(cards, undefined, picked(picked(undefined, cards[0], { options: ["Allow this change"] }), cards[1], { options: ["Keep as it is"] }), []);
  assert.deepEqual(allowedChanges(decisions), [asks[0]]);
  const [message] = answersMessages(decisions, PAPER, () => "drew-id", { deviceId: "phone" } as PhoneConfirmation);
  assert.deepEqual(message!.comments!.map(({ place, confirmation }) => [(place as DecisionPlace).replaces, (place as DecisionPlace).wording, confirmation?.deviceId]), [["One", "Two", "phone"], ["five", "", undefined]]);
});

test("what is wrong with a change she keeps out goes with the refusal; an empty field is the plain one, and allowing it leaves the words behind", () => {
  const asked = { id: "a1", to: "Two", by: "drew", at: "" };
  const [change] = lockedChangeCards([{ id: "l", setAt: "", passage: { from: 0, to: 3, quote: "One", before: "", after: "" }, asked }]) as [DecisionCard];
  const KEEP = { options: ["Keep as it is"], isOwn: false };
  const text = (draft: Draft, known?: ArtifactDecision[]) => answersMessages(decisionsIn([change], known, draft, []), PAPER, () => "drew-id")[0]?.comments![0]!.text;
  const why = picked(picked(undefined, change, KEEP), change, { own: " Too long " });
  assert.deepEqual([text(picked(undefined, change, KEEP)), text(why), text(picked(why, change, { options: ["Allow this change"] }))], ["Keep as it is", "Keep as it is:\n\nToo long", "Allow this change"]);
  // Applied at once: it goes so whatever is picked, and the pick is not touched.
  const [refused] = decisionsIn([change], undefined, why, []);
  assert.deepEqual([allowedChanges([applyingNow(refused!)]), answersMessages([applyingNow(refused!)], PAPER, () => "drew-id")[0]!.comments![0]!.text, refused!.given], [[asked], "Allow this change", { option: "Keep as it is", why: "Too long" }]);
  // Begun in the app of before, in words of her own; without words nothing was answered.
  assert.deepEqual([text(picked(undefined, change, { options: [], isOwn: true, own: "Too long" })), text(picked(undefined, change, { options: [], isOwn: true }))], ["Keep as it is:\n\nToo long", undefined]);
  // Decided: the same words leave nothing to send, others do, also where she gave them as her own answer before.
  for (const answer of [{ option: "Keep as it is", why: "Too long" }, { words: "Too long" }]) {
    const known = [{ id: change.id, question: change.question, answer: { ...answer, at: at(1), messageId: "m" } }];
    const [decision] = decisionsIn([change], known, undefined, []);
    assert.deepEqual([decision!.pick.options, decision!.pick.own, decision!.given], [["Keep as it is"], "Too long", undefined]);
    assert.deepEqual([text(why, known), text(picked(undefined, change, { ...KEEP, own: "" }), known)], [undefined, "Keep as it is"]);
  }
});
