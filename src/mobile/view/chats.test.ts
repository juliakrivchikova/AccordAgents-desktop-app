import assert from "node:assert/strict";
import test from "node:test";
import { mobileChatGroupLabel, mobileSnippet } from "../../shared/mobileChatRow";
import type { Card } from "../protocol/cards";
import type { Chat } from "../protocol/chats";
import type { QueueEntry } from "../queue/entry";
import { pinChat, sendMessage, startChat } from "../queue/operations";
import { chatsOnScreen, filterChats, listChats, previewOf, searchChats, sectionsOf, signalOf } from "./chats";

const at = (minute: number): string => new Date(Date.UTC(2026, 11, 25, 10, minute)).toISOString();
const chat = (id: string, more: Partial<Chat> = {}): Chat => ({ id, title: id, group: "site", snippet: "Done.", updatedAt: at(1), running: false, participants: [], ...more });
const card = (id: string, minute: number, more: Partial<Card> = {}): Card => ({ id, kind: "permission", status: "pending", title: "Run npm test", createdAt: at(minute), ...more }) as Card;
const answer = (cardId: string, status: QueueEntry["status"]) => ({ eventId: `answer-${cardId}`, kind: "card.answer", conversationId: "c", status, order: 1, createdAt: at(29), updatedAt: at(29), payload: { cardId } }) as unknown as QueueEntry;
const alert = (id: string, minute: number) => ({ id, role: "participant", content: "Down", createdAt: at(minute), urgentAlert: { id, state: "waiting", message: "Down", calls: [], phone: true, createdAt: at(minute) } }) as unknown as NonNullable<Chat["activity"]>[number];
const pin = (conversationId: string, pinned: boolean) => ({ eventId: "pin", kind: "conversation.pin", conversationId, status: "refused", order: 1, updatedAt: at(5), payload: { pinned }, lastError: "It is gone." }) as unknown as QueueEntry;
const list = (chats: Chat[], entries: QueueEntry[] = [], unread: string[] = []) => listChats(chats, entries, unread, "", Date.parse(at(30)));

const held = { running: true, waitsForUser: true as const, pendingCards: [card("a", 1)] };
const SIGNALS: Array<{ name: string; chat: Partial<Chat>; entries?: QueueEntry[]; unread?: string[]; signal: string | undefined; waits: boolean }> = [
  { name: "work that only she holds up waits", chat: held, unread: ["c"], signal: "waiting", waits: true },
  { name: "it goes on once she has answered here", chat: held, entries: [answer("a", "queued")], signal: "running", waits: false },
  { name: "and waits again when her server refused the answer", chat: held, entries: [answer("a", "refused")], signal: "waiting", waits: true },
  { name: "or gave the card back", chat: { ...held, pendingCards: [card("a", 1, { refusedAnswers: [{ operationId: "answer-a" }] } as Partial<Card>)] }, entries: [answer("a", "acked")], signal: "waiting", waits: true },
  { name: "somebody works on beside the request", chat: { running: true, pendingCards: [card("a", 1)] }, signal: "running", waits: true },
  { name: "a request this app cannot draw", chat: { waitingChoice: true }, signal: "waiting", waits: true },
  { name: "news", chat: {}, unread: ["c"], signal: "unread", waits: false },
  { name: "nothing", chat: {}, signal: undefined, waits: false }
];
for (const { name, chat: more, entries, unread, signal, waits } of SIGNALS) {
  test(`mark: ${name}`, () => {
    const [listed] = list([chat("c", more)], entries, unread);
    assert.deepEqual([signalOf(listed!), listed!.waits], [signal, waits]);
  });
}

test("Recents are what of the ten latest does not stand above already, and a project holds all of its chats", () => {
  const chats = [
    chat("late pin", { pinned: true, pinnedAt: at(9), updatedAt: at(59) }), chat("asks", { updatedAt: at(58), pendingCards: [card("a", 2)] }),
    chat("asked before", { updatedAt: at(57), pendingCards: [card("b", 1)] }), ...Array.from({ length: 12 }, (_, index) => chat(`n${index}`, { updatedAt: at(40 - index), group: index ? "site" : "api" })),
    chat("early pin", { pinned: true, pinnedAt: at(3), updatedAt: at(2) })
  ];
  const names = Object.fromEntries(sectionsOf(list(chats), []).map(({ name, chats: held }) => [name, held.map((one) => one.chat.id)]));
  assert.deepEqual(Object.keys(names), ["Pinned", "Recents", "site", "api"]);
  assert.deepEqual([names.Pinned, names.Recents, names.site!.length], [["early pin", "late pin"], ["asked before", ...Array.from({ length: 7 }, (_, index) => `n${index}`)], 15]);
  assert.deepEqual(filterChats(list(chats), "waiting").map((one) => one.chat.id), ["asks", "asked before"]);
});

test("a chat stands under the folder of its project, one without a project under the app's own name", () => {
  assert.deepEqual([undefined, "/Users/me/site", "C:\\work\\api\\", "/"].map(mobileChatGroupLabel), ["AccordAgents", "site", "api", "AccordAgents"]);
});

test("pins stand in the order they were made, those without a time last", () => {
  const pinned = (id: string, pinnedAt?: string) => chat(id, { pinned: true, ...(pinnedAt ? { pinnedAt } : {}) });
  const [pins] = sectionsOf(list([pinned("b"), pinned("late", "2026-12-25T12:00:00+02:00"), pinned("a"), pinned("later", "2026-12-25T10:01:00Z")]), []);
  assert.deepEqual(pins!.chats.map((one) => one.chat.id), ["late", "later", "a", "b"]);
});

test("an urgent alert goes before every request, by its own time", () => {
  const chats = [chat("asks", { pendingCards: [card("a", 20)] }), chat("alarm", { activity: [alert("u1", 2)], pendingCards: [card("b", 25)] }), chat("new alarm", { activity: [alert("u2", 3)] })];
  assert.deepEqual(filterChats(list(chats), "waiting").map((one) => [one.chat.id, signalOf(one), one.alerts.length]), [["new alarm", "urgent", 1], ["alarm", "urgent", 1], ["asks", "waiting", 0]]);
});

test("a refused pin is told once, in the first section she has open", () => {
  const listed = list([chat("c")], [pin("c", false)]);
  const told = (folded: string[]) => sectionsOf(listed, folded).filter(({ key }) => !folded.includes(key)).map(({ chats }) => chats[0]!.pinRefused);
  assert.deepEqual([told([]), told(["\u0000recents"])], [["Your server did not unpin this chat. It is gone.", undefined], ["Your server did not unpin this chat. It is gone."]]);
});

const sessions = { mainSessionParticipantId: "m", members: [{ id: "m", handle: "main" }, { id: "d", handle: "drew", taskTitle: "Check the forms" }] as Chat["members"] };
const PREVIEWS: Array<{ name: string; chat: Partial<Chat>; preview: { who?: string; text: string } }> = [
  { name: "hers", chat: { who: "you:", snippet: "user choice: mine" }, preview: { who: "You", text: "user choice: mine" } },
  { name: "a question after its sentence", chat: { who: "drew:", snippet: "Which **one**? user choice: - a - b" }, preview: { who: "drew", text: "Which one?" } },
  { name: "a question alone", chat: { who: "drew:", snippet: "user choice: - a - b" }, preview: { who: "drew", text: "Asked you a question" } },
  { name: "no handle beside a main session", chat: { ...sessions, who: "main:", snippet: "@drew is on it." }, preview: { text: "Check the forms is on it." } },
  { name: "nor in the app's own line", chat: { ...sessions, who: "system:", snippet: "@drew revised Plan" }, preview: { text: "“Check the forms” revised Plan" } },
  { name: "a document by its name", chat: { who: "system:", snippet: mobileSnippet("@drew signed [Plan](#artifact:a-1) v1 (1/2 signed)") }, preview: { text: "@drew signed Plan v1 (1/2 signed)" } },
  { name: "also where the server cut its link", chat: { who: "system:", snippet: mobileSnippet("@drew revised [Retry plan for failed charges](#artifact:0b5a1d8e-5f0c-4b1e-9d57-2f6f3a1c9e11) · v2") }, preview: { text: "@drew revised Retry plan for failed charges" } }
];
for (const { name, chat: more, preview } of PREVIEWS) test(`last words: ${name}`, () => assert.deepEqual(previewOf(chat("c", more)), preview));

test("a search looks through titles, projects and last words, and names a pinned chat once", () => {
  const listed = list([chat("Release", { pinned: true }), chat("Login", { group: "api", who: "taylor:" }), chat("Cart", { snippet: "The release is out." })]);
  const found = (query: string) => searchChats(listed, query).flatMap(({ name, chats }) => chats.map((one) => `${name} ${one.chat.id}`));
  assert.deepEqual([found(" RELEASE "), found("api"), found("taylor"), found("nothing")], [["site Release", "site Cart"], ["api Login"], ["api Login"], []]);
  const worded = list([chat("c", { ...sessions, who: "drew:", snippet: "Which one? user choice: - SQLite" })]);
  assert.deepEqual(["drew", "sqlite"].map((query) => searchChats(worded, query).length), [1, 1], "also by what its row does not show");
});

const site: Chat = { id: "c", title: "Site", group: "", snippet: "", updatedAt: at(1), running: false, participants: [] };
const read = (askedAt?: string) => ({ chats: [site], load: { state: "idle" as const }, ...(askedAt ? { askedAt } : {}) });
let order = 0;
const queued = (entries: ReturnType<typeof startChat>, status: QueueEntry["status"], minute: number): QueueEntry[] =>
  entries.map((entry) => ({ ...entry, createdAt: at(minute), updatedAt: at(minute), order: ++order, status, attempts: 0, hub: true, ops: 3 }));

test("chats started here stand first, the newest on top, each with the words it began with, however the queue lies", () => {
  const one = queued(startChat({ title: "One", participants: [] }, { content: "first" }), "queued", 5);
  const id = one[0]?.conversationId ?? "";
  const more = queued(sendMessage({ id, members: [] }, [], { content: "and more" }), "queued", 6);
  const two = queued(startChat({ title: "Two", participants: [] }, { content: "second" }), "queued", 7);
  const shown = chatsOnScreen(read(at(2)), [...more, ...one, ...two], at(0)).map(({ title, snippet }) => [title, snippet]);
  assert.deepEqual(shown, [["Two", "second"], ["One", "first"], ["Site", ""]]);
});

test("a list of an unknown time is not changed by what the server took in an earlier visit", () => {
  const pin = queued(pinChat("c", true), "acked", 5);
  const pinned = (openedAt: string) => chatsOnScreen(read(), pin, openedAt)[0]?.pinned;
  assert.deepEqual([pinned(at(6)), pinned(at(4))], [undefined, true]);
});
