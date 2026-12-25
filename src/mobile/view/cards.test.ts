import assert from "node:assert/strict";
import test from "node:test";
import type { ChatPage } from "../data/page";
import type { Card } from "../protocol/cards";
import type { Chat } from "../protocol/chats";
import type { QueueEntry } from "../queue/entry";
import { cardsOf, recordsOf, standingOf, startingOption, textOf, type Standing } from "./cards";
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

const STANDINGS: Array<{ name: string; card?: Card; entries: QueueEntry[]; minute?: number; stands: Standing }> = [
  { name: "nobody answered", entries: [], stands: { kind: "open" } },
  { name: "her answer on its way", entries: [answer()], minute: 9, stands: { kind: "sent", answer: "Allow" } },
  { name: "nobody took it for ten minutes", entries: [answer()], minute: 10, stands: { kind: "open", failure: "Answer sent, but not applied yet. You can answer again." } },
  { name: "her server took it: an hour", entries: [answer({ status: "acked", updatedAt: at(20) })], minute: 79, stands: { kind: "sent", answer: "Allow" } },
  { name: "her server refused it", entries: [answer({ status: "refused", lastError: "Not now." })], stands: { kind: "open", failure: "Not taken by your server: Not now. You can answer again." } },
  { name: "the member's device refused it", card: card({ refusedAnswers }), entries: [answer({ status: "acked" })], stands: { kind: "open", failure: "Selected option was not found." } },
  { name: "a refusal of an answer before this one", card: card({ refusedAnswers }), entries: [answer({ status: "acked" }), answer({ eventId: "second", order: 2 })], stands: { kind: "sent", answer: "Allow" } },
  { name: "answered elsewhere before her answer came", card: card({ ...waiting, outcome: "Denied. Waiting for it to be applied." }), entries: [answer()], stands: { kind: "waiting", words: "Denied. Waiting for it to be applied." } },
  { name: "used", card: card({ status: "answered" }), entries: [answer()], stands: { kind: "over" } }
];
for (const { name, card: asked = card(), entries, minute = 1, stands } of STANDINGS) {
  test(`a card: ${name}`, () => assert.deepEqual(standingOf(asked, entries, Date.parse(at(minute))), stands));
}

test("the later of the list and the page says which cards ask, and a list without cards says nothing", () => {
  const used = card({ id: "used", status: "answered" });
  const page = { cards: [used, card({ id: "gone" })], askedAt: at(5) } as unknown as ChatPage;
  const ids = (pendingCards: Card[] | undefined, askedAt: string): string[] =>
    cardsOf("chat", { chats: [{ id: "chat", pendingCards } as Chat], askedAt, load: { state: "idle" } }, page).map(({ id }) => id);
  assert.deepEqual([ids([card({ id: "new" })], at(6)), ids([card({ id: "new" })], at(4)), ids(undefined, at(6))], [["used", "new"], ["used", "gone"], ["used", "gone"]]);
});

test("a record stands under its message, unless the turn holds it among its steps", () => {
  const records = [card({ id: "own", kind: "choice", status: "answered", sourceMessageId: "m1" }), card({ id: "step", used: {}, status: "answered", sourceMessageId: "m1" }),
    card({ id: "asks", kind: "choice", sourceMessageId: "m1" }), card({ id: "other", kind: "choice", status: "answered", sourceMessageId: "m2" })];
  assert.deepEqual(recordsOf({ id: "m1", workedOrder: [{ card: "step" }] } as unknown as Row, records).map(({ id }) => id), ["own"]);
});

const chat = { id: "chat", mainSessionParticipantId: "main", members: [
  { id: "main", handle: "lead", mentionHandle: "lead", kind: "claude-code" }, { id: "drew", handle: "drew", mentionHandle: "drew", kind: "codex-cli", taskTitle: "Fix the login" }
] } as unknown as Chat;

test("a tool's request shows the command alone, every other field, a cut, and its reason once", () => {
  const cut = `${"x".repeat(2_000)}...`;
  const request = (reason: string) => ({ kind: "toolPermission", agentMode: "default", toolName: "Bash", reason, toolInput: { description: "Run tests", timeout: 5, command: cut } });
  const fields = [{ text: cut, cut: true }, { name: "description", text: "Run tests" }, { name: "timeout", text: "5" }];
  const heading = "Claude Code wants to use Bash";
  assert.deepEqual(textOf(card({ requesterParticipantId: "main", draftOverride: request("Run tests") }), chat), { heading, fields, after: undefined });
  assert.equal(textOf(card({ requesterParticipantId: "main", draftOverride: request("It writes") }), chat).after, "It writes");
});

test("a CLI's command is told from its words, and no handle is shown beside a main session", () => {
  const asks = card({ requesterParticipantId: "drew", title: "@drew needs approval before Codex can continue", summary: "Codex wants to run: git push @origin", details: "Reason: to share", optionAnswers: {} });
  assert.deepEqual(textOf(asks, chat), { heading: "“Fix the login” needs approval before Codex can continue", fields: [{ text: "git push @origin" }], after: "Reason: to share" });
});

test("only the answer a provider starts with stands out", () => {
  const plan = { intro: "", text: "", isPlan: true, question: "", feedbackOptionId: "no", feedbackPlaceholder: "" };
  const starts = [card(), card({ primaryOptionId: "deny" }), card({ options: [{ id: "deny", label: "Deny" }] }), card({ draftOverride: { kind: "participant_removal" } }),
    card({ plan, options: [{ id: "no", label: "No, keep planning" }] }), card({ plan, options: [{ id: "auto", label: "Yes" }, { id: "no", label: "No" }] })].map(startingOption);
  assert.deepEqual(starts, ["allow", "deny", undefined, undefined, undefined, "auto"]);
});
