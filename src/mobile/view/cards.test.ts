import assert from "node:assert/strict";
import test from "node:test";
import type { ChatPage } from "../data/page";
import type { Card } from "../protocol/cards";
import type { Chat } from "../protocol/chats";
import type { QueueEntry } from "../queue/entry";
import { answerLabel, askedLabel, askedOnce, askerOf, cardsOf, isDone, openCards, recordsOf, recordsUnder, signRequestsOf, standingAs, standingOf, startingOption, textOf, type Standing } from "./cards";
import { namesIn } from "./names";
import type { Row } from "./rows";

const at = (minute: number): string => new Date(Date.UTC(2026, 0, 1, 12, minute)).toISOString();
const card = (more: Partial<Card> = {}): Card => ({
  id: "card", kind: "permission", conversationId: "chat", title: "", summary: "", allowsCustomAnswer: false, allowsCancel: false, status: "pending", createdAt: at(0),
  options: [{ id: "allow", label: "Allow" }, { id: "deny", label: "Deny" }], ...more
});
const answer = (more: Partial<QueueEntry> = {}): QueueEntry => ({
  kind: "card.answer", payload: { cardId: "card", cardKind: "permission", answer: {}, label: "Allow" }, eventId: "event", conversationId: "chat",
  createdAt: at(0), updatedAt: at(0), order: 1, status: "queued", ...more
} as QueueEntry);
const refusedAnswers = [{ operationId: "event", reason: "Selected option was not found." }];
const waiting: Partial<Card> = { status: "answered", waiting: true, options: [] };

/** `why`: a part of the reason it asks again. */
const STANDINGS: Array<{ name: string; card?: Card; entries: QueueEntry[]; minute?: number; kind: Standing["kind"]; why?: RegExp }> = [
  { name: "nobody answered", entries: [], kind: "open" },
  { name: "her answer on its way", entries: [answer()], minute: 9, kind: "sent" },
  { name: "nobody took it for ten minutes", entries: [answer()], minute: 10, kind: "open", why: /not applied/ },
  { name: "her server took it: an hour", entries: [answer({ status: "acked", updatedAt: at(20) })], minute: 79, kind: "sent" },
  { name: "nobody applied it in that hour", entries: [answer({ status: "acked", updatedAt: at(20) })], minute: 80, kind: "open", why: /not applied/ },
  { name: "her server refused it", entries: [answer({ status: "refused", lastError: "Not now." })], kind: "open", why: /Not now\./ },
  { name: "her server refused it without a full stop", entries: [answer({ status: "refused", lastError: "Not now" })], kind: "open", why: /Not now\. You/ },
  { name: "the member's device refused it", card: card({ refusedAnswers }), entries: [answer({ status: "acked" })], kind: "open", why: /Selected option was not found\./ },
  { name: "a refusal of an answer before this one", card: card({ refusedAnswers }), entries: [answer({ status: "acked" }), answer({ eventId: "second", order: 2 })], kind: "sent" },
  { name: "answered elsewhere before her answer came", card: card(waiting), entries: [answer()], kind: "waiting" },
  { name: "used", card: card({ status: "answered" }), entries: [answer()], kind: "over" }
];
for (const { name, card: asked = card(), entries, minute = 1, kind, why } of STANDINGS) {
  test(`a card: ${name}`, () => {
    const standing = standingOf(asked, entries, Date.parse(at(minute)));
    assert.equal(standing.kind, kind);
    assert.match(standing.kind === "open" ? standing.failure ?? "" : "", why ?? /^$/);
  });
}

const inPaper = (decisionId: string, artifactId = "plan", conversationId?: string): Card => {
  const paper = { artifactId, name: artifactId, decisionId };
  return card({ id: decisionId, blocksTask: { taskId: "t", title: "T", participantId: "main", handle: "lead", ...(conversationId ? { otherChatPaper: { ...paper, conversationId } } : { paper }) } });
};
const CHATS = [{ id: "chat" }, { id: "other" }] as Chat[];

test("the questions of another chat's paper are one thing too, read in that chat; where this phone does not know the chat, each is answered on its card", () => {
  const cards = [inPaper("day", "plan", "other"), inPaper("size"), inPaper("place", "plan", "other")];
  const asked = (chats: Chat[]) => askedOnce(cards, chats).map((one) => [askedLabel(one, undefined), one.paper?.chatId]);
  assert.deepEqual(asked(CHATS), [["plan: 3 decisions needed", "other"]]);
  assert.deepEqual(askedOnce(cards, [CHATS[0]!]).map(({ id, paper }) => [id, paper?.asks]), [["day", undefined], ["size", "1 decision needed"], ["place", undefined]]);
});

test("the questions of one paper are asked once, without those she answered in it", () => {
  const ofAnotherTask = { ...inPaper("day"), id: "day of another task" };
  const cards = [card(), inPaper("day"), inPaper("size", "draft"), inPaper("place"), ofAnotherTask];
  const said = (more: Partial<QueueEntry> = {}): QueueEntry[] => [{
    ...answer(), kind: "message.created", createdAt: at(1), updatedAt: at(1), ...more,
    payload: { content: "", comments: [{ id: "c", to: "main", text: "Yes", createdAt: at(1), place: { kind: "decision", artifactId: "plan", name: "plan", version: 1, decisionId: "day", question: "?" } }] }
  } as unknown as QueueEntry];
  const asked = (entries: QueueEntry[], minute = 2): string[] => askedOnce(openCards(cards, entries, Date.parse(at(minute))), CHATS).map((one) => one.paper ? askedLabel(one, undefined) : one.id);
  const all = ["card", "plan: 2 decisions needed", "draft: 1 decision needed"];
  assert.deepEqual(asked([]), all);
  for (const status of ["queued", "acked"] as const) assert.deepEqual(asked(said({ status })), ["card", "draft: 1 decision needed", "plan: 1 decision needed"]);
  assert.deepEqual(asked(said({ status: "refused" })), all, "her server did not take it");
  assert.deepEqual(asked(said({ createdAt: at(-1) })), all, "asked again since");
});

/** What the server names once a choice of the message `m1` is applied. */
const applied = card({ id: "choice-1", kind: "choice", sourceMessageId: "m1", status: "answered", outcome: "Green" });
const asking = { ...applied, id: "choice:m1", status: "pending" } as const;
const toChoice = (status: QueueEntry["status"]): QueueEntry[] => [answer({ status, payload: { cardId: "choice:m1", cardKind: "choice", answer: {}, label: "Blue" } } as Partial<QueueEntry>)];

/** `done`: what she typed for it can go. */
const NAMED: Array<{ name: string; cards: Card[]; entries: QueueEntry[]; kind: Standing["kind"]; done: boolean }> = [
  { name: "asks", cards: [asking], entries: [], kind: "open", done: false },
  { name: "is answered and can be refused still", cards: [{ ...asking, status: "answered" }], entries: toChoice("acked"), kind: "over", done: false },
  { name: "is applied, with another answer than hers", cards: [applied], entries: toChoice("acked"), kind: "over", done: true },
  { name: "is named no more, and hers has not gone", cards: [], entries: toChoice("queued"), kind: "sent", done: false },
  { name: "is named no more, and hers was taken", cards: [], entries: toChoice("acked"), kind: "gone", done: false },
  { name: "is named no more beside a used permission of its message", cards: [card({ status: "answered", used: {}, sourceMessageId: "m1" })], entries: toChoice("acked"), kind: "gone", done: false },
  { name: "is named no more, and hers was refused", cards: [], entries: toChoice("refused"), kind: "gone", done: true },
  { name: "is named no more, and she had not answered", cards: [], entries: [], kind: "gone", done: true }
];
for (const { name, cards, entries, kind, done } of NAMED) {
  test(`a choice that ${name}`, () => assert.deepEqual([standingAs("choice:m1", cards, entries, Date.parse(at(1))).kind, isDone("choice:m1", cards, entries)], [kind, done]));
}

test("a permission that waits to be applied can come back, a used one cannot", () => {
  assert.deepEqual([isDone("card", [card(waiting)], []), isDone("card", [card({ status: "answered", used: {} })], [])], [false, true]);
});

test("the later of the list and the page says which cards ask, and a list without cards says nothing", () => {
  const used = card({ id: "used", status: "answered" });
  const page = { cards: [used, card({ id: "gone" })], askedAt: at(5) } as unknown as ChatPage;
  const ids = (pendingCards: Card[] | undefined, askedAt: string, held?: ChatPage): string[] | undefined =>
    cardsOf("chat", { chats: [{ id: "chat", pendingCards } as Chat], askedAt, load: { state: "idle" } }, held)?.cards.map(({ id }) => id);
  assert.deepEqual([ids([card({ id: "new" })], at(6), page), ids([card({ id: "new" })], at(4), page), ids(undefined, at(6), page), ids(undefined, at(6))], [["used", "new"], ["used", "gone"], ["used", "gone"], undefined]);
});

test("a request to sign is the same one on a task and in the chat; the later of the list and the page says whether it still stands", () => {
  const request = { artifactId: "plan", name: "Plan", request: { id: "s", version: 2, versionEventId: "v", by: "lead", at: at(1) } };
  const list = { chats: [{ id: "chat", signRequests: [request] } as unknown as Chat], askedAt: at(4), load: { state: "idle" } } as const;
  const standing = (askedAt: string, signRequests?: (typeof request)[]): number | undefined => signRequestsOf("chat", list, { askedAt, signRequests } as unknown as ChatPage, [])?.length;
  assert.deepEqual([standing(at(3)), standing(at(5), [request]), standing(at(5))], [1, 1, 0]);

  const signs = { requestId: "s", artifactId: "plan", name: "Plan", version: 2, conversationId: "other" };
  const asks = card({ id: "sign", blocksTask: { taskId: "t", title: "T", participantId: "main", handle: "lead", signs } });
  const asked = (chats: Chat[], chat?: Chat) => askedOnce([asks], chats, chat).map((one) => one.sign?.chatId ?? one.id);
  assert.deepEqual(asked(CHATS, { ...CHATS[1]!, signRequests: [request] }), ["other"]);
  assert.deepEqual(asked([CHATS[0]!]), ["sign"], "where this phone does not know the paper's chat, it is answered on its card");
});

test("a record stands under its message, unless the turn holds it among its steps", () => {
  const records = recordsOf([card({ id: "own", kind: "choice", status: "answered", sourceMessageId: "m1" }), card({ id: "step", used: {}, status: "answered", sourceMessageId: "m1" }),
    card({ id: "asks", kind: "choice", sourceMessageId: "m1" }), card({ id: "other", kind: "choice", status: "answered", sourceMessageId: "m2" })]);
  for (const turn of [{ workedOrder: [{ card: "step" }] }, { status: "pending", activityOrder: { pieces: [{ card: "step" }] } }]) {
    assert.deepEqual(recordsUnder({ id: "m1", ...turn } as unknown as Row, records).map(({ id }) => id), ["own"]);
  }
});

const chat = { id: "chat", mainSessionParticipantId: "main", members: [
  { id: "main", handle: "lead", mentionHandle: "lead", kind: "claude-code" }, { id: "drew", handle: "drew", mentionHandle: "drew", kind: "codex-cli", taskTitle: "Fix the login" }
] } as unknown as Chat;
const names = namesIn(chat);

test("a tool's request shows the command alone, every other field, a cut, and its reason once", () => {
  const cut = `${"x".repeat(2_000)}...`;
  const request = (toolName: string, toolInput: object, reason: string) => textOf(card({ requesterParticipantId: "main", draftOverride: { kind: "toolPermission", agentMode: "default", toolName, reason, toolInput } }), chat, names);
  const input = { description: "Run tests", timeout: 5, command: cut };
  const { command, fields, after } = request("Bash", input, "Run tests");
  assert.deepEqual([command, fields, after], [{ text: cut, cut: true }, [{ name: "description", text: "Run tests" }, { name: "timeout", text: "5" }], undefined]);
  assert.equal(request("Bash", input, "It writes").after, "It writes");
  assert.deepEqual(request("Browser", { url: cut }, "").command, { text: cut, cut: true });
  assert.deepEqual(request("MultiEdit", { edits: [{ new_string: cut }], more: ["a"] }, "").fields.map((field) => [field.name, field.cut]), [["edits", true], ["more", undefined]]);
});

const cli = (more: Partial<Card>): Card => card({ requesterParticipantId: "drew", title: "@drew needs approval before it can continue", optionAnswers: {}, ...more });
const long = "x".repeat(2_000);
const COMMANDS: Array<{ name: string; card: Card; shows: [command: unknown, note: string | undefined, after: string | undefined] }> = [
  { name: "in the summary", card: cli({ summary: "Grok wants to: Execute git push @drew", command: "git push @drew", details: "Reason: to share" }), shows: [{ text: "git push @drew" }, undefined, "Reason: to share"] },
  { name: "in the details", card: cli({ summary: "Grok wants to: Execute date", command: "echo `date`", details: "echo `date`\nWorking directory: /tmp" }), shows: [{ text: "echo `date`" }, "Grok wants to: Execute date", "Working directory: /tmp"] },
  { name: "cut", card: cli({ summary: `Codex wants to run: ${long}`, command: long }), shows: [{ text: long, cut: true }, undefined, undefined] },
  { name: "from an older server", card: cli({ summary: "Codex wants to run: git push @drew" }), shows: [{ text: "git push @drew" }, undefined, undefined] },
  { name: "that turns its text around: as it runs, and nothing hidden in the words beside it", card: cli({ command: "rm \u202Etxt.a", details: "Reason: \u202Eb" }), shows: [{ text: "rm \u202Etxt.a" }, undefined, "Reason: \\u202Eb"] },
  { name: "of an approval that runs none", card: cli({ summary: "Codex asks for permission.", details: "Network target: a.example" }), shows: [undefined, "Codex asks for permission.", undefined] }
];
for (const { name, card: asked, shows } of COMMANDS) {
  test(`a CLI's command ${name}`, () => {
    const { command, note, after } = textOf(asked, chat, names);
    assert.deepEqual([command, note, after], shows);
  });
}

test("no handle is shown beside a main session, except in a CLI's own words", () => {
  const removal = card({ requesterParticipantId: "main", title: "@lead wants to remove @drew from this chat" });
  const said = [textOf(cli({}), chat, names).heading, textOf(removal, chat, names).heading, answerLabel(removal, "Yes, remove @drew", names), answerLabel(cli({}), "Allow @drew", names), askerOf(cli({}), chat, names), askerOf(removal, chat, names)];
  assert.deepEqual(said.map((words) => words?.includes("@")), [false, false, false, true, false, undefined]);
});

test("only the answer a provider starts with stands out", () => {
  const plan = { intro: "", text: "", isPlan: true, question: "", feedbackOptionId: "no", feedbackPlaceholder: "" };
  const starts = [card(), card({ primaryOptionId: "deny" }), card({ options: [{ id: "deny", label: "Deny" }] }), card({ draftOverride: { kind: "participant_removal" } }),
    card({ plan, options: [{ id: "no", label: "No, keep planning" }] }), card({ plan, options: [{ id: "auto", label: "Yes" }, { id: "no", label: "No" }] })].map(startingOption);
  assert.deepEqual(starts, ["allow", "deny", undefined, undefined, undefined, "auto"]);
});
