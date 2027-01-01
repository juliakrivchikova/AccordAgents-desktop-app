import assert from "node:assert/strict";
import test from "node:test";
import type { PhoneLivePiece } from "../../shared/liveReplyOrder";
import type { AccordRecord } from "../../shared/types";
import type { Card } from "../protocol/cards";
import type { Chat, Member } from "../protocol/chats";
import { keepSame } from "../data/store";
import type { Row } from "./rows";
import { mainItems, memberItems, splitAnswer, type SessionItem } from "./session-items";
import { documentsOf } from "./documents";
import { accordsListed, sessionHolding, sessionState, sessionsOf } from "./sessions";

const at = (minute: number): string => new Date(Date.UTC(2026, 11, 25, 10, minute)).toISOString();
const member = (handle: string, kind: Member["kind"]): Member => ({ id: `${handle}-id`, handle, kind, mentionHandle: `@${handle}`, displayName: handle, roleLabel: "" });
const [MAIN, DREW, TAYLOR] = [member("main", "claude-code"), member("drew", "claude-code"), member("taylor", "codex-cli")];
const CHAT = { id: "c", title: "Login", mainSessionParticipantId: MAIN.id, members: [MAIN, DREW, TAYLOR] } as Partial<Chat> as Chat;

/** As the server sends them: a message no run wrote has its own id for one. */
const mine = (minute: number, content: string, to = MAIN): Row => ({ id: `u${minute}`, runId: `u${minute}`, role: "you", content, status: "done", createdAt: at(minute), addressees: [to.id] });
const reply = (minute: number, who: Member, content: string, more: Partial<Row> = {}): Row =>
  ({ id: `m${minute}`, runId: `run-${minute}`, role: "participant", participantId: who.id, participantLabel: `@${who.handle}`, content, status: "done", createdAt: at(minute), ...more });
type Task = NonNullable<Row["participantRequest"]>["items"][number];
const task = (minute: number, who: Member, title: string, more: Partial<Task> = {}): Task =>
  ({ targetParticipantId: who.id, targetHandle: who.handle, prompt: title, title, titled: true, status: "running", createdAt: at(minute), ...more });
const asks = (minute: number, who: Member, items: Task[], more: Partial<Row> = {}): Row =>
  reply(minute, who, items.map((item) => `@${item.targetHandle} ${item.prompt}`).join("\n"),
    { runId: `m${minute}`, participantRequest: { id: `b${minute}`, requesterParticipantId: who.id, requesterHandle: who.handle, resumeRequester: true, items }, ...more });
const card = (who: Member, minute: number): Card => ({ id: "card", kind: "permission", status: "pending", requesterParticipantId: who.id, holdsTurn: true, createdAt: at(minute) }) as Card;
const used = (who: Member, minute: number, sourceMessageId: string): Card => ({ ...card(who, minute), id: `used${minute}`, status: "answered", used: {}, sourceMessageId });
const open = (rows: Row[], cards: Card[] = [], chat = CHAT) => sessionsOf(chat, rows, cards)!;
const short = (item: SessionItem): string => [item.is, item.id, "head" in item && item.head?.is, "tasks" in item && item.tasks?.map((row) => `${row.title}: ${row.status}`).join(), "replied" in item && item.replied?.line].filter(Boolean).join(" ");

const STEP: NonNullable<Row["activity"]>[number] = { kind: "shell", text: "Running npm test" };
const REPLIES: Array<{ name: string; rows: Row[]; cards?: Card[]; expected: string[] }> = [
  { name: "tasks stand in the reply of their turn, a finished one's beside its time", expected: ["row u1", "turn m2 worked Restyle: running"],
    rows: [mine(1, "Go"), reply(2, MAIN, "Given out", { sourceMessageId: "u1", workedMs: 5 }), asks(3, MAIN, [task(3, DREW, "Restyle")], { sourceMessageId: "u1" })] },
  { name: "a task given in a turn does not end it: it still waits for her", cards: [card(MAIN, 4)], expected: ["row u1", "turn m2 waiting Restyle: running"],
    rows: [mine(1, "Go"), reply(2, MAIN, "", { sourceMessageId: "u1", status: "pending" }), asks(3, MAIN, [task(3, DREW, "Restyle")], { sourceMessageId: "u1" })] },
  { name: "a card from before the turn holds nothing", cards: [card(MAIN, 1)], expected: ["row u2", "turn m3 working"],
    rows: [mine(2, "Go"), reply(3, MAIN, "", { sourceMessageId: "u2", status: "pending" })] },
  { name: "a turn her next message joined has no time of its own, and no row where it said nothing", expected: ["row u1", "turn m2", "row u4", "turn m5 worked"],
    rows: [mine(1, "Go"), reply(2, MAIN, "Looking", { turnContinues: true }), reply(3, MAIN, "", { turnContinues: true }), mine(4, "And this"), reply(5, MAIN, "Done", { workedMs: 5 })] },
  { name: "a member's messages are not in the chat, and of an answer to a member its first line", expected: ["turn m3 worked Blue", "turn m5 worked Green"],
    rows: [asks(2, DREW, [task(2, MAIN, "Which shade?")]), reply(3, MAIN, "Blue\nas before", { sourceMessageId: "m2" }), reply(4, DREW, "Thanks"),
      reply(5, MAIN, "Green", { sourceMessageId: "m2", workedMs: 5, activity: [STEP] })] },
  { name: "a task whose turn has no row stands by itself", expected: ["row u1", "tasks m3 Restyle: running"],
    rows: [mine(1, "Go"), reply(2, MAIN, "", { sourceMessageId: "u1", hidden: true }), asks(3, MAIN, [task(3, DREW, "Restyle")], { sourceMessageId: "u1" })] },
  { name: "what a member asked her stands in the chat too, where it was asked, also while that turn goes on", cards: [used(DREW, 3, "m2"), used(MAIN, 5, "m5"), card(DREW, 3)],
    expected: ["tasks m1 Restyle: waiting", "asked used3", "row u4", "turn m5 worked"],
    rows: [asks(1, MAIN, [task(1, DREW, "Restyle")]), reply(2, DREW, "", { sourceMessageId: "m1", status: "pending" }), mine(4, "And?"), reply(5, MAIN, "Soon", { sourceMessageId: "u4", workedMs: 5 })] },
  { name: "where its machine stands is said before the first step, and never as words", expected: ["turn m1 said", "turn m2 working"],
    rows: [reply(1, MAIN, "Preparing the workspace", { status: "pending", liveStatus: true, runId: "a" }), reply(2, MAIN, "@main is running...", { status: "pending", liveStatus: true, runId: "a" })] }
];
for (const { name, rows, cards, expected } of REPLIES) test(name, () => assert.deepEqual(mainItems(open(rows, cards?.filter(({ status }) => status === "pending")), cards ?? []).map(short), expected));

test("an Accord she starts with the main session stays one: its first line is not her mention", () => {
  const launch = "@main /accord\n\nSubject:\nWhich schedule?\n\nSelected accord members: drew, taylor.\nRun the accord skill for exactly those selected members and this subject. Use app_chat_request_participants for those members only. The app has enabled them.";
  assert.deepEqual(mainItems(open([mine(1, launch), mine(2, "@main go on")]), []).map((item) => item.row.content), [launch, "go on"]);
});

test("the sheet lists every Accord that goes on, also one she closed or one without a document yet, and none her stop ended", () => {
  const launch = (minute: number, lead: Member): Row => mine(minute, `@${lead.handle} /accord\n\nSubject:\nWhich schedule?\n\nSelected accord members: main.\nRun the accord skill for exactly those selected members and this subject. Use app_chat_request_participants for those members only. The app has enabled them.`, lead);
  const note = (minute: number, content: string): Row => ({ id: `s${minute}`, role: "system", content, status: "done", createdAt: at(minute), accordLaunchMessageId: "u1" });
  const listed = (rows: Row[], closed: string[] = [], accords: AccordRecord[] = []) => accordsListed(open(rows), documentsOf(rows, closed, { accords })).map(({ launchId }) => launchId);
  const both = [launch(1, DREW), launch(2, TAYLOR), note(4, "@drew created draft collection [Plan](#artifact:a) · Drafts 0/2")];
  const working = (more: Partial<Row> = {}): Row => reply(3, TAYLOR, "", { sourceMessageId: "u2", threadId: "u2", status: "pending", ...more });
  assert.deepEqual(listed([...both, working()], ["u1"]), ["u2", "u1"]);
  assert.deepEqual(listed([...both, working({ status: "done", goesOnCompacted: true })]), ["u2", "u1"]);
  assert.deepEqual(listed([...both, working({ status: "error", stopped: true })]), ["u1"]);
  const signed = [launch(1, DREW), note(4, "@drew published [Plan](#artifact:a) · v1"), note(5, "@drew signed [Plan](#artifact:a) v1 (fully approved)")];
  assert.deepEqual([listed(signed), listed(signed, ["u1"])], [["u1"], []]);
  // Its messages are above what the phone holds.
  const far: AccordRecord = { launchMessageId: "u0", artifactId: "f", name: "Far", owner: "drew", createdAt: at(0), draftAuthors: ["drew", "main"], submitted: ["drew"], requiredSigners: [], signed: [] };
  assert.deepEqual([listed(signed, [], [far]), listed(signed, [], [{ ...far, archived: true }])], [["u1", "u0"], ["u1"]]);
  // As the phone holds them: what changed is an object of its own wherever it stands.
  const held = keepSame(documentsOf(signed.slice(0, 2)), documentsOf(signed));
  assert.deepEqual(accordsListed(open(signed), held).map(({ launchId }) => launchId), ["u1"], "just signed, it stays");
});

test("a line of the app names nobody by handle, and a document's note stays the sentence its row is made of", () => {
  const line = (minute: number, content: string): Row => ({ id: `s${minute}`, role: "system", content, status: "done", createdAt: at(minute) });
  const note = "@main created artifact [Plan](#artifact:a) · v1";
  assert.deepEqual(mainItems(open([line(1, note), line(2, "@main moved · to another machine")]), []).map((item) => "row" in item && item.row.content), [note, "Moved, to another machine"]);
});

test("a task above the newest page ends as its member's own answer says, and not by what the member asked or said meanwhile", () => {
  const itemAfter = (...rows: Row[]) => mainItems(open([asks(1, MAIN, [task(1, DREW, "Restyle")]), ...rows]), [])[0]!;
  const stateAfter = (...rows: Row[]) => short(itemAfter(...rows));
  assert.equal(stateAfter(reply(2, DREW, "Restyled", { sourceMessageId: "m1" })), "tasks m1 Restyle: done");
  const failed = itemAfter(reply(2, DREW, "No quota", { sourceMessageId: "m1", status: "error" }));
  assert.deepEqual([short(failed), "tasks" in failed && failed.tasks?.[0]?.line], ["tasks m1 Restyle: failed", "No quota"]);
  assert.equal(stateAfter(reply(2, DREW, "Half", { sourceMessageId: "m1", status: "error", stopped: true })), "tasks m1 Restyle: stopped");
  assert.equal(stateAfter(asks(2, DREW, [task(2, MAIN, "Which shade?")], { sourceMessageId: "m1" })), "tasks m1 Restyle: running");
  assert.equal(stateAfter(reply(2, DREW, "I asked", { sourceMessageId: "m1", requestAnswer: { requestMessageId: "m1", state: "interim", waitingOn: ["m3"] } })), "tasks m1 Restyle: running");
  assert.equal(stateAfter(reply(2, DREW, "Half of it", { sourceMessageId: "m1", turnContinues: true })), "tasks m1 Restyle: running", "nor by the part before her message joined the turn");
});

test("nor by the reply it waited for others with, once it has given its answer", () => {
  const marked = (minute: number, state: "interim" | "final" | "ended" | "follow-up", more: Partial<Row> = {}): Row => reply(minute, DREW, state, { sourceMessageId: `line${minute}`, requestAnswer: { requestMessageId: "m1", state }, ...more });
  const taskAfter = (...rows: Row[]) => {
    const [item] = mainItems(open([asks(1, MAIN, [task(1, DREW, "Restyle", { replyMessageId: "m2" })]), marked(2, "interim", { sourceMessageId: "m1" }), ...rows]), []);
    const [row] = item && "tasks" in item && item.tasks ? item.tasks : [];
    return [row?.status, row?.messageId];
  };
  assert.deepEqual([taskAfter(), taskAfter(marked(4, "final"), marked(5, "follow-up")), taskAfter(marked(4, "ended"))], [["waiting", "m2"], ["done", "m4"], ["stopped", "m4"]]);
});

test("a tap on a task leads to its answer once that has a row, and her Stop of the task is not there for an answer to its member", () => {
  const rowsOf = (more?: Partial<Row>) => mainItems(open([asks(1, MAIN, [task(1, DREW, "Restyle", { replyMessageId: "m2" })]),
    ...(more ? [reply(2, DREW, "", { sourceMessageId: "m1", ...more })] : []), asks(3, DREW, [task(3, MAIN, "Which shade?")]), reply(4, MAIN, "Bl", { sourceMessageId: "m3", status: "pending" })]), [])
    .flatMap((item) => [...("tasks" in item && item.tasks ? item.tasks : []), ...("replied" in item && item.replied ? [item.replied] : [])]);
  const landing = (more?: Partial<Row>) => rowsOf(more)[0]?.messageId;
  assert.deepEqual([landing({ status: "pending" }), landing({ status: "pending", queued: true }), landing({ hidden: true }), landing()], ["m2", "m1", "m1", "m2"]);
  assert.deepEqual(rowsOf({ status: "pending" }).map((row) => [row.status, row.canStop]), [["running", true], ["running", undefined]]);
});

test("what the main session only wrote to a member says to whom and how it begins; she cannot stop the member by it, and one from a server that does not tell it apart stays a task", () => {
  const rowOf = (more: Partial<Task>) => {
    const [item] = mainItems(open([asks(1, MAIN, [task(1, DREW, "Restyle")]), asks(2, MAIN, [task(2, DREW, "The colour is settled", more)]), reply(3, DREW, "", { sourceMessageId: "m2", status: "pending" })]), []).slice(1);
    const [row] = item && "tasks" in item && item.tasks ? item.tasks : [];
    return [row?.title, row?.messageText, row?.since !== undefined, row?.canStop];
  };
  assert.deepEqual(rowOf({ titled: false }), ["Restyle", "The colour is settled", false, false]);
  assert.deepEqual(rowOf({}), ["The colour is settled", undefined, true, true]);
  // The server sends a request's first line beside its whole text.
  const [named] = mainItems(open([asks(1, MAIN, [task(1, DREW, "Restyle")]), asks(2, MAIN, [task(2, DREW, "@drew", { titled: false })], { content: "@drew @drew\nThe colour is settled." })]), []).slice(1);
  assert.equal(named && "tasks" in named && named.tasks?.[0]?.messageText, "The colour is settled.");
});

test("a member's session has its first task and every later request whole and named after its asker, what it asked without the main session's name, and the answer by the main session's mark", () => {
  const sessions = open([asks(1, MAIN, [task(1, DREW, "Restyle"), task(1, TAYLOR, "Test")]), mine(2, "Keep the colour", DREW), asks(3, DREW, [task(3, MAIN, "Which shade?")]),
    reply(4, MAIN, "Blue", { sourceMessageId: "m3" }), asks(5, TAYLOR, [task(5, DREW, "Is it done?", { titled: false })]), reply(6, DREW, "Yes", { sourceMessageId: "m5" })]);
  assert.deepEqual(memberItems(sessions, DREW.id).map((item) => [item.is, item.row.content, "by" in item ? item.by : undefined]), [
    ["row", "Message from the main session:\n\nRestyle", undefined], ["row", "Keep the colour", undefined], ["turn", "Which shade?", undefined],
    ["turn", "Blue", "claude-code"], ["row", "Message from “Test”:\n\nIs it done?", undefined], ["turn", "Yes", undefined]
  ]);
  assert.equal(sessions.members.get(DREW.id)?.title, "Restyle", "a task without a title of its own does not rename it");
  assert.deepEqual(["u2", "m3", "m4", "m1", "nowhere"].map((id) => sessionHolding(sessions, id)), [DREW.id, DREW.id, DREW.id, undefined, undefined]);
});

test("each member reads its own part of a task given to several, and all of it where the parts cannot be told apart", () => {
  const given = (content: string) => (who: Member) => memberItems(open([asks(1, MAIN, [task(1, DREW, "Restyle it"), task(1, TAYLOR, "Test it")], { content })]), who.id)[0]?.row.content.split(":\n\n")[1];
  const text = "@drew Restyle it\n@taylor will test it.\n@taylor Test it\non two phones";
  assert.deepEqual([DREW, TAYLOR].map(given(text)), ["Restyle it\n@taylor will test it.", "Test it\non two phones"]);
  assert.equal(given("@drew Restyle it, and @taylor tests")(DREW), "Restyle it, and @taylor tests");
});

test("a member that left keeps its name and mark; one that waits for its own request says for whom", () => {
  const left = open([asks(1, MAIN, [task(1, TAYLOR, "Test", { targetKind: "codex-cli", status: "answered" })])], [], { ...CHAT, members: [MAIN, DREW] }).members.get(TAYLOR.id)!;
  assert.deepEqual([left.title, left.kind, left.member], ["Test", "codex-cli", undefined]);
  const waits = open([asks(1, MAIN, [task(1, TAYLOR, "Test", { replyMessageId: "m2" })]), reply(2, TAYLOR, "I asked", { sourceMessageId: "m1", requestAnswer: { requestMessageId: "m1", state: "interim", waitingOn: ["m3"] } }),
    asks(3, TAYLOR, [task(3, DREW, "Which shade?")], { participantRequest: { id: "b3", requesterParticipantId: TAYLOR.id, requesterHandle: "taylor", resumeRequester: true, servesRequestId: "m1", items: [task(3, DREW, "Which shade?")] } as Row["participantRequest"] })]);
  assert.equal(sessionState(waits, waits.members.get(TAYLOR.id)!).words, "Waiting for “Which shade?”");
  const over = open([reply(1, TAYLOR, "", { status: "pending" }), reply(2, TAYLOR, "Done")]);
  assert.equal(sessionState(over, over.members.get(TAYLOR.id)!).status, "idle", "a reply left running from before its later turn");
});

test("of an answer being written only what follows its newest step is the answer", () => {
  const written = "Looking.\n\nUse blue.";
  const steps: PhoneLivePiece = { key: 1, steps: 1, rows: [STEP] };
  const row = (pieces: PhoneLivePiece[], more: Partial<Row> = {}) => reply(1, MAIN, written, { status: "pending", activityOrder: { len: written.length, pieces }, ...more });
  const parts = (split: ReturnType<typeof splitAnswer>) => [split.before.content, split.answer];
  assert.deepEqual(parts(splitAnswer(row([{ text: [0, 10] }, steps, { text: [10, 19] }]))), ["Looking.\n\n", "Use blue."]);
  assert.deepEqual(parts(splitAnswer(row([{ text: [0, 19] }, steps]))), [written, ""]);
  assert.deepEqual(parts(splitAnswer(row([], { status: "done" }))), ["", written]);
});
