import assert from "node:assert/strict";
import test from "node:test";
import { runningReplyText } from "../../shared/runningReply";
import { readAlert, readChatList, readMachineStarts, readMessage, readNewChat, readNotices, readOpResults, readPage } from "./answers";

const AT = "2026-12-25T10:00:00.000Z";
const message = { id: "m1", role: "participant", content: "Done.", status: "done", createdAt: AT };
const chat = { id: "c1", title: "Site", group: "site", snippet: "Done.", updatedAt: AT, running: false, participants: ["@drew"] };
const card = { id: "k1", kind: "permission", conversationId: "c1", title: "Use Bash", summary: "Run npm test", options: [{ id: "allow", label: "Allow" }], allowsCustomAnswer: false, allowsCancel: false, status: "pending", createdAt: AT };
const assistant = { id: "a1", handle: "assistant", roleConfigId: "administrator", kind: "codex-cli" };

const alert = { id: "a1", state: "calling", createdAt: AT, phone: true, callMode: "keypad", calls: [{ attempt: 1, startedAt: AT, status: "ringing" }] };
const question = { id: "q1", question: "Which store?", options: [{ label: "SQLite" }], multiSelect: false, allowsOther: true };
const choice = { id: "k1", kind: "choice", conversationId: "c1", title: "Store", summary: "", options: [], allowsCustomAnswer: true, allowsCancel: false, status: "pending", createdAt: AT };
const unpublished = { launchMessageId: "m0", artifactId: "a1", name: "Store", owner: "taylor", createdAt: AT, draftAuthors: ["taylor", "drew"], submitted: ["taylor"], requiredSigners: ["drew"], signed: [] };
const accord = { ...unpublished, version: { number: 1, author: "taylor", note: "Ours" } };

const CASES: Array<{ name: string; read: (answer: unknown) => unknown; answer: unknown; expected: unknown }> = [
  // An older server.
  { name: "a chat without the fields that came later", read: readChatList, answer: { chats: [chat] }, expected: [chat] },
  { name: "a page without cards, notes and a place to go on from", read: readPage, answer: { events: [message] }, expected: { events: [message] } },
  { name: "a page that says only that there is more", read: readPage, answer: { events: [message], page: { hasMoreBefore: true } }, expected: { events: [message], before: "m1" } },
  { name: "where the chat's Accords stand", read: readPage, answer: { events: [], accords: [accord, { ...accord, launchMessageId: "" }, { ...accord, version: { number: 1 }, submitted: undefined }] },
    expected: { events: [], accords: [accord, { ...unpublished, submitted: [] }] } },
  { name: "a page in the place of one message", read: readMessage, answer: { events: [message] }, expected: { known: false } },
  { name: "one message the chat no longer has", read: readMessage, answer: { message: "m1", events: [] }, expected: { known: true } },
  { name: "a card without the fields that came later", read: readPage, answer: { events: [], cards: [card] }, expected: { events: [], cards: [card] } },
  { name: "what New chat offers, as a computer from before the main session wrote it", read: readNewChat, answer: { options: { assistant } },
    expected: { options: { assistant, projects: [], members: [] }, roles: {}, machines: {} } },
  { name: "machines that cannot be removed from the phone", read: readMachineStarts, answer: { requests: [] }, expected: { requests: [] } },
  // A newer one.
  { name: "a role and a state not known here", read: readPage, answer: { events: [{ ...message, role: "observer", status: "paused" }] }, expected: { events: [message] } },
  { name: "a step and a piece of an answer not known here", read: readPage,
    answer: { events: [{ ...message, activity: [{ kind: "dream", text: "Dreaming" }], workedOrder: [{ words: "First" }, { hologram: 1 }] }] },
    expected: { events: [{ ...message, activity: [{ kind: "tool", text: "Dreaming" }], workedOrder: [{ words: "First" }] }] } },
  { name: "a field not known here", read: readChatList, answer: { chats: [{ ...chat, mood: "good" }] }, expected: [chat] },
  { name: "a notice not known here", read: readNotices, answer: { head: 7, seen: 5, notices: [{ seq: 7, conversationId: "c1", kind: "digest", title: "Site", createdAt: AT }] },
    expected: { head: 7, seen: 5, notices: [{ seq: 7, conversationId: "c1", kind: "reply", title: "Site", body: "", createdAt: AT }] } },
  { name: "a card of a kind not known here", read: readPage, answer: { events: [], cards: [{ ...card, id: "k0", kind: "poll" }, card] }, expected: { events: [], cards: [card] } },
  // Something broken beside good ones.
  { name: "messages", read: readPage, answer: { events: [null, { ...message, id: "" }, { ...message, id: "m0", content: "  " }, message, "text"] }, expected: { events: [message] } },
  { name: "chats", read: readChatList, answer: { chats: [{ title: "No id" }, chat, { ...chat, id: "c2", updatedAt: 5, running: "yes", participants: [1, "@drew"] }] },
    expected: [chat, { ...chat, id: "c2", updatedAt: "" }] },
  { name: "a call of an alert", read: readPage, answer: { events: [{ ...message, urgentAlert: { ...alert, calls: [null, ...alert.calls] } }] }, expected: { events: [{ ...message, urgentAlert: alert }] } },
  { name: "a question of a card", read: readPage, answer: { events: [], cards: [{ ...choice, questions: [{ ...question, header: { en: "Store" } }] }, { ...choice, id: "k2", questions: [question, { id: "q2" }] }] },
    expected: { events: [], cards: [{ ...choice, questions: [question] }, { ...choice, id: "k2" }] } },
  { name: "words about operations", read: readOpResults, answer: { results: [{ status: "accepted" }, { opId: "o1", status: "accepted", seq: 3 }, { opId: "o2", status: "later" }, { opId: "o3", status: "rejected" }] },
    expected: [{ opId: "o1", status: "accepted", seq: 3 }, { opId: "o3", status: "rejected", reason: "No reason was given." }] },
  { name: "a refusal with the server's own name for it", read: readAlert, answer: { ok: false, error: { code: "access_denied", message: "No." } }, expected: { refused: "No.", code: "access_denied" } },
  { name: "a reply that worked and had nothing new to say", read: readPage, answer: { events: [{ ...message, content: "", workedMs: 5_000, handledMemberIds: ["p1"] }] },
    expected: { events: [{ ...message, content: "", workedMs: 5_000, handledMemberIds: ["p1"] }] } },
  // No answer at all.
  { name: "a page of something else", read: readPage, answer: "<!doctype html>", expected: undefined }
];

for (const { name, read, answer, expected } of CASES) test(name, () => assert.deepEqual(read(answer), expected));

test("a running answer without words says so, with words it does not", () => {
  const running = { ...message, status: "pending", participantLabel: "@drew" };
  const read = (content: string) => readPage({ events: [{ ...running, content }] })?.events[0]?.liveStatus;
  assert.deepEqual([read(runningReplyText("@drew")), read(runningReplyText()), read("Half an ans")], [true, true, undefined]);
});
