import assert from "node:assert/strict";
import test from "node:test";
import { ALLOW_LOCKED_CHANGE, KEEP_LOCKED_TEXT } from "../../shared/lockedChangeWords";
import { sendsAndSigns } from "../../shared/paperStatus";
import type { ArtifactDecision, DecisionAnswer, DecisionCard, DecisionPlace, PaperSummary } from "../../shared/types";
import type { Draft, Pick as Picked } from "../data/drafts";
import type { NewEntry, QueueEntry } from "../queue/entry";
import { actOnPaper, sendMessage } from "../queue/operations";
import { answersMessages, questionKey } from "./decisions";
import { answersNow, answersOf, decisionsNow, footOf, inOneMessage, leftOver, owedByButton, owedOf, pressOnItsWay, toSave } from "./paper";

const at = (minute: number): string => new Date(Date.UTC(2027, 0, 1, 10, minute)).toISOString();
const DAY: DecisionCard = { id: "day", question: "Which day?", options: [{ label: "Friday" }, { label: "Saturday" }] };
const TEXT = "# Meeting\n\n```decision\nid: day\nquestion: Which day?\noption: Friday\noption: Saturday\n```\n";
const sentAnswer = (option: string): DecisionAnswer => ({ option, at: at(1), messageId: "m" });
const picked = (pick: Picked): Draft => ({ picks: { [questionKey(DAY)]: pick } });

let order = 0;
const kept = ([entry]: NewEntry[], status: QueueEntry["status"] = "queued"): QueueEntry =>
  ({ ...entry!, updatedAt: at(5), order: (order += 1), status, attempts: 0, hub: true, ops: 3 });
const answered = (answer: { option?: string; words?: string } | null, status?: QueueEntry["status"]) =>
  kept(actOnPaper("c", { op: "artifact.answer", artifactId: "a", request: { decisionId: "day", question: "Which day?", answer } }), status);
const now = (known: ArtifactDecision[], ...entries: QueueEntry[]) => answersNow([DAY], known, entries, "a", at(4));
const shown = (known: ArtifactDecision[], draft: Draft | undefined, ...entries: QueueEntry[]) => decisionsNow([DAY], now(known, ...entries), draft)[0]!;

test("an answer picked here stands beside the one she sent, and picking that one again leaves nothing to send", () => {
  const known = [{ id: "day", question: "Which day?", answer: sentAnswer("Friday") }];
  const other = shown(known, undefined, answered({ option: "Saturday" }));
  assert.deepEqual([other.made?.option, other.given?.option], ["Friday", "Saturday"]);
  for (const back of [{ option: "Friday" }, null]) {
    const { made, given } = shown(known, undefined, answered({ option: "Saturday" }), answered(back));
    assert.deepEqual([made?.option, given], ["Friday", undefined]);
  }
  assert.equal(shown(known, undefined, answered({ option: "Saturday" }, "refused")).given, undefined, "one her server refused is no answer");
});

test("once her message with the answer is on its way nothing is left to send, and a later pick is the next one", () => {
  const decisions = decisionsNow([DAY], now([], answered({ option: "Friday" })), undefined);
  const message = kept(sendMessage({ id: "c", members: [] }, [], answersMessages(decisions, { artifactId: "a", name: "Meeting", version: 1 }, () => "p")[0]!));
  const sent = shown([], undefined, answered({ option: "Friday" }), message);
  assert.deepEqual([sent.made?.option, sent.isOnItsWay, sent.given], ["Friday", true, undefined]);
  assert.equal(shown([], undefined, message, answered({ option: "Saturday" })).given?.option, "Saturday");
});

test("what she types holds until the paper has it; then an answer from another device takes its place", () => {
  const typing = picked({ options: [], isOwn: true, own: "Sunday " });
  const elsewhere = [{ id: "day", question: "Which day?", answer: { option: "Friday", at: at(2), messageId: "", unsent: true as const } }];
  assert.equal(shown(elsewhere, typing).given?.words, "Sunday");
  const { saved, answer } = toSave(DAY, typing.picks![questionKey(DAY)]!, now(elsewhere)[0]!);
  assert.deepEqual([saved, answer], ["Sunday", { words: "Sunday" }]);
  const held = picked({ options: [], isOwn: true, own: "Sunday ", saved });
  assert.equal(shown(elsewhere, held, answered(answer!)).pick.own, "Sunday ", "the field keeps what she typed");
  assert.equal(shown(elsewhere, held).given?.option, "Friday");
});

test("her own answer without words yet takes the picked option back, once", () => {
  const empty: Picked = { options: [], isOwn: true };
  const before = now([], answered({ option: "Friday" }));
  assert.deepEqual(toSave(DAY, empty, before[0]!), { saved: "", answer: null });
  assert.deepEqual(toSave(DAY, empty, now([])[0]!), { saved: "" });
});

test("a pick the app closed on is saved unless the paper got another answer since, and one of an older app is only shown", () => {
  const friday = now([{ id: "day", question: "Which day?", answer: sentAnswer("Friday") }])[0]!;
  const none = now([])[0]!;
  const left = (over: string | undefined, paper: typeof none): string => leftOver(DAY, { options: ["Saturday"], ...(over === undefined ? {} : { over }) }, paper);
  assert.deepEqual([left("", none), left("Friday", friday), left("", friday), left(undefined, friday), left(undefined, none)], ["save", "save", "drop", "drop", "keep"]);
});

test("words kept for a change of locked text are saved as what she would change instead", () => {
  const asked = { id: "l", by: "writer", to: "New", at: at(0) };
  const card = { id: "l", question: "Change?", options: [{ label: ALLOW_LOCKED_CHANGE }, { label: KEEP_LOCKED_TEXT }], lock: { asked } } as unknown as DecisionCard;
  assert.deepEqual(toSave(card, { options: [], isOwn: true, own: "Keep the old date" }, { id: "l", question: "Change?" }).answer, { option: KEEP_LOCKED_TEXT, why: "Keep the old date" });
});

test("one button: what it does follows the paper and her answers", () => {
  const paper = (status: PaperSummary["status"], more: Partial<PaperSummary> = {}): PaperSummary => ({ status, signable: true, inForce: { version: status === "draft" ? 1 : 2, versionEventId: "", approval: { state: "partially-signed", requiredSigners: [], signedCurrent: [] } }, ...more });
  const foot = (summary: PaperSummary, known: ArtifactDecision[], signed?: { content: string }, draft?: Draft, version = 2) =>
    footOf({ paper: summary, version, headVersion: 2, content: TEXT, decisions: decisionsNow([DAY], now(known), draft) }, signed);
  const open = [{ id: "day", question: "Which day?" }];
  const made = [{ ...open[0]!, answer: sentAnswer("Friday") }];
  const signedBefore = { signedByUser: { version: 1, versionEventId: "v1", at: "" } };
  const saturday = picked({ options: ["Saturday"] });

  assert.deepEqual(foot(paper("draft"), open), { act: "publish", missing: [{ kind: "question", id: "day", question: "Which day?" }] });
  assert.deepEqual(foot(paper("draft"), open, undefined, saturday), { act: "send" });
  assert.deepEqual(foot(paper("draft"), made), { act: "publish", missing: [] });
  assert.deepEqual(foot(paper("draft", signedBefore), made, { content: TEXT }, saturday), { act: "send-and-sign" });
  assert.deepEqual(foot(paper("draft", signedBefore), made, { content: `${TEXT}\nMore.` }, saturday), { act: "send" });
  assert.deepEqual(foot(paper("published", signedBefore), made), { act: "sign" });
  assert.equal(foot(paper("signed", { signedByUser: { version: 2, versionEventId: "v2", at: "" } }), made), undefined);
  assert.equal(foot(paper("published", { signable: false }), made), undefined);
  assert.deepEqual(foot(paper("draft"), made, undefined, undefined, 1), { act: "sign" }, "the version in force, beside the next Draft");
  assert.equal(foot(paper("published"), made, undefined, undefined, 1), undefined, "the next one is out");
  assert.equal(answersOf(decisionsNow([DAY], now(made), saturday))[0]?.sent?.option, "Friday");
});

test("an answer to a request sent from its card takes along those sent so before, leaves Send all alone, and is no press of the button under the paper", () => {
  const saying = (id: string, option: string, more = {}) => ({
    content: option, targetParticipantIds: ["p"], ...more,
    comments: [{ id, to: "p", text: option, createdAt: at(1), place: { kind: "decision" as const, artifactId: "a", name: "Meeting", version: 1, decisionId: `lock ${id}`, question: "Change locked text?", option: { label: option }, wording: "New", replaces: "Old" } }]
  });
  const sent = (message: ReturnType<typeof saying>) => kept(sendMessage({ id: "c", members: [] }, [], message), "acked");
  // The second took the first along, and the first has not left the queue yet.
  const [one, two] = [saying("1", ALLOW_LOCKED_CHANGE), saying("2", KEEP_LOCKED_TEXT)];
  const entries = [sent(one), sent({ ...two, comments: [...one.comments, ...two.comments] }), sent(saying("3", KEEP_LOCKED_TEXT, { sentAll: true }))];
  const turnsOf = ({ eventId }: QueueEntry) => [{ runId: eventId, messageId: eventId, participantId: "p" }];
  const { message, replaces } = inOneMessage(saying("4", ALLOW_LOCKED_CHANGE), entries, turnsOf);
  assert.deepEqual([message?.comments?.map(({ id }) => id), replaces.map(({ messageId }) => messageId)], [["1", "2", "4"], entries.slice(0, 2).map(({ eventId }) => eventId)]);
  const alone = kept(sendMessage({ id: "c", members: [] }, [], saying("5", ALLOW_LOCKED_CHANGE)));
  assert.deepEqual([pressOnItsWay([alone], "a", at(0)), owedByButton([alone], "a").length, owedOf([alone], "a").length], [undefined, 0, 1]);
});

test("signed again with the answer to a new question, wherever it stands; not once anything else changed", () => {
  const card = TEXT.slice(TEXT.indexOf("```")).trim();
  const signs = (signed: string, draft: string): boolean => sendsAndSigns({
    content: draft, signable: true, decisions: [{ id: "day", question: "Which day?", answer: { ...sentAnswer("Friday"), messageId: "", unsent: true } }]
  }, { content: signed }, []);
  for (const around of ["\n", "\n\n"]) {
    for (const signed of ["Led by Ann.\nAway: Bob.", "Led by Ann.\n\nAway: Bob."]) assert.ok(signs(signed, `Led by Ann.${around}${card}${around}Away: Bob.`));
  }
  assert.ok(signs("Led by Ann.", `Led by Ann.\n\n${card}\n`) && signs("Led by Ann.", `${card}\n\nLed by Ann.`) && signs(`Led by Ann.\n${card}`, `Led by Ann.\n\n${card}`));
  assert.ok(signs("Led by Ann.\r\nAway: Bob.  ", `Led by Ann.\r\nAway: Bob.\r\n\r\n${card.replace(/\n/g, "\r\n")}\r\n`));
  for (const other of ["Led by Bob.", "Led by Ann.\nAway: Bob.\nTea.", "Led by Ann.\n\nAway: Bob."]) assert.ok(!signs("Led by Ann.\nAway: Bob.", `${other}\n\n${card}`));
});

test("sent again while nobody has read the first message, it is one message with the last answer to each question, told against what the member knows", () => {
  const PLACE: DecisionCard = { id: "place", question: "Where?", options: [{ label: "Office" }, { label: "Cafe" }] };
  const saying = (before: string, ...picks: [DecisionCard, string][]) => {
    const message = answersMessages(picks.map(([card, option]) => ({ card, pick: { options: [option] }, given: { option } })), { artifactId: "a", name: "Meeting", version: 1 }, () => "p")[0]!;
    return { ...message, sentAll: true as const, comments: message.comments!.map((comment) => ({ ...comment, place: { ...comment.place, before } as DecisionPlace })) };
  };
  const first = kept(sendMessage({ id: "c", members: [] }, [], saying("Monday", [DAY, "Friday"], [PLACE, "Office"])), "acked");
  const turn = { runId: "r", messageId: first.eventId, participantId: "p" };
  const again = (day: string, waits = true) => {
    const { message, replaces } = inOneMessage(saying("Friday", [DAY, day]), [first], () => (waits ? [turn] : []));
    return [message?.comments?.map(({ text, place }) => `${(place as DecisionPlace).before} → ${text}`), replaces.length];
  };
  assert.deepEqual(again("Saturday"), [["Monday → Saturday", "Monday → Office"], 1]);
  assert.deepEqual(again("Monday"), [["Monday → Office"], 1], "back at what the member knows");
  assert.deepEqual(again("Saturday", false), [["Friday → Saturday"], 0], "read already, the first stays as it is");
  const other = saying("", [DAY, "Saturday"]);
  const elsewhere = { ...other, comments: other.comments!.map((comment) => ({ ...comment, place: { ...comment.place, artifactId: "b" } as DecisionPlace })) };
  assert.deepEqual([inOneMessage(elsewhere, [first], () => [turn])].map(({ message, replaces }) => [message?.comments?.length, replaces.length]), [[1, 0]], "what waits about another paper is a message of its own");
});
