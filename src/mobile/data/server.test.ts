import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { HubUnreachableError } from "../../shared/hubDeviceClient";
import type { PageAnswer } from "../protocol/answers";
import type { Card } from "../protocol/cards";
import type { Chat } from "../protocol/chats";
import type { TimelineEvent } from "../protocol/timeline";
import { memoryDatabase, memoryLocal, settled } from "../storage/memory.test-helpers";
import { cardsOf } from "../view/cards";
import { openChatOf } from "../view/chats";
import { createServerData } from "./server";

const at = (minute: number): string => new Date(Date.UTC(2026, 11, 25, 10, minute)).toISOString();
const answer = (id: string, minute: number, status: TimelineEvent["status"] = "done"): TimelineEvent => ({ id, role: "participant", content: id, status, createdAt: at(minute) });
const chat = (id: string, more: Partial<Chat> = {}): Chat => ({ id, title: id, group: "g", snippet: "", updatedAt: at(1), running: false, participants: [], ...more });
const offline = (): Error => new HubUnreachableError("offline");

/** A server that answers when the test says so: `reply` answers the oldest request still open to `path`. */
const open = (local = memoryLocal(), isUnsent = (_id: string) => false, database = memoryDatabase()) => {
  const asked: Array<{ path: string; resolve(value: unknown): void; reject(error: Error): void }> = [];
  const ask = (path: string) => new Promise<never>((resolve, reject) => asked.push({ path, resolve: resolve as (value: unknown) => void, reject }));
  const data = createServerData({
    database, local, isVisible: () => true, isUnsent, onList: () => undefined,
    server: { chats: () => ask("list"), newestPage: (id) => ask(id), pageBefore: (id) => ask(`before ${id}`), message: (_, id) => ask(`message ${id}`) }
  });
  const reply = async (path: string, value: unknown): Promise<void> => {
    await settled();
    const [request] = asked.splice(asked.findIndex((item) => item.path === path), 1);
    assert.equal(request?.path, path);
    if (value instanceof Error) request.reject(value);
    else request.resolve(value);
    await settled();
  };
  return { data, reply, open: () => asked.map((request) => request.path) };
};

const pass = async (t: TestContext, ms: number): Promise<void> => {
  t.mock.timers.tick(ms);
  await settled();
};

test("an answer above the newest page ends, whichever of the page and the list comes last", async () => {
  const running = chat("c", { activity: [answer("old", 1, "pending")] });
  const { data, reply, open: waiting } = open(memoryLocal({ chatList: [running] }));
  data.open("c");
  await reply("c", { events: [answer("old", 1, "pending"), answer("m2", 2)] } satisfies PageAnswer);
  data.readNewest("c");
  await reply("c", { events: [answer("m2", 2), answer("m3", 3)], before: "m2" } satisfies PageAnswer);
  assert.deepEqual(waiting(), [], "the list held still says it runs");
  data.readList();
  await reply("list", [chat("c", { activity: [answer("m3", 3)] })]);
  await reply("message old", { known: true, event: answer("old", 1) });
  assert.deepEqual(data.opened.get().c?.page?.events.map((event) => event.status), ["done", "done", "done"]);
});

const alert = (id: string, minute: number, state: "waiting" | "acknowledged" = "waiting"): TimelineEvent =>
  ({ ...answer(id, minute), urgentAlert: { id, state, createdAt: at(minute), calls: [], phone: true, callMode: "keypad", ...(state === "waiting" ? {} : { closedAt: at(minute) }) } });

test("an alert stays with its chat in the list, though its member has written since, until it is over", async () => {
  const { data, reply, open: waiting } = open(memoryLocal({ chatList: [chat("c", { activity: [alert("a", 1)] })] }));
  const listed = () => data.list.get().chats?.[0]?.activity?.map((event) => event.id);
  data.readList();
  await reply("list", [chat("c", { activity: [answer("m2", 2)] })]);
  assert.deepEqual([listed(), waiting()], [["a", "m2"], ["message a"]]);
  await reply("message a", { known: true, event: alert("a", 1) });
  assert.deepEqual(listed(), ["a", "m2"]);
  data.readList();
  await reply("list", [chat("c", { activity: [answer("m2", 2)] })]);
  await reply("message a", { known: true, event: alert("a", 1, "acknowledged") });
  data.readList();
  await reply("list", [chat("c", { activity: [answer("m2", 2)] })]);
  assert.deepEqual([listed(), waiting()], [["m2"], []]);
});

test("an alert above the newest page is over there and in the list, wherever she answered it", async () => {
  const { data, reply } = open(memoryLocal({ chatList: [chat("c")] }));
  data.open("c");
  await reply("c", { events: [alert("a", 1), answer("m2", 2)] } satisfies PageAnswer);
  assert.equal(data.list.get().chats?.[0]?.activity?.[0]?.id, "a", "the list did not name it");
  data.readNewest("c");
  await reply("c", { events: [answer("m2", 2), answer("m3", 3)], before: "m2" } satisfies PageAnswer);
  await reply("message a", { known: true, event: alert("a", 1, "acknowledged") });
  assert.deepEqual([data.opened.get().c?.page?.events[0]?.urgentAlert?.state, data.list.get().chats?.[0]?.activity?.[0]?.urgentAlert?.state], ["acknowledged", "acknowledged"]);
});

test("an alert answered elsewhere is over in the list once a page of its chat says so, and stays so on this phone", async () => {
  const local = memoryLocal({ chatList: [chat("c", { activity: [alert("a", 1)] })] });
  const { data, reply } = open(local);
  data.open("c");
  await reply("c", { events: [alert("a", 1, "acknowledged")] } satisfies PageAnswer);
  assert.deepEqual([data, open(local).data].map(({ list }) => list.get().chats?.[0]?.activity?.map((event) => event.urgentAlert?.state)), [["acknowledged"], ["acknowledged"]]);
});

test("an answer that ended while its earlier page was on the way is read by itself", async () => {
  const { data, reply, open: waiting } = open(memoryLocal({ chatList: [chat("c")] }));
  data.open("c");
  await reply("c", { events: [answer("m2", 2)], before: "m2" } satisfies PageAnswer);
  data.readEarlier("c");
  await reply("before c", { events: [answer("m1", 1, "pending")] } satisfies PageAnswer);
  assert.deepEqual(waiting(), ["message m1"]);
});

test("a read that failed is repeated after a pause, and only the latest says where it stands", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { data, reply, open: waiting } = open();
  data.readList();
  data.readList();
  await reply("list", offline());
  assert.equal(data.list.get().load.state, "reading");
  await reply("list", offline());
  assert.equal(data.list.get().load.state, "failed");
  await pass(t, 2_000);
  assert.deepEqual(waiting(), ["list"], "one goes on, not both");
  data.readList();
  await settled();
  const [, latest] = waiting();
  assert.equal(latest, "list");
  await reply("list", [chat("c")]);
  data.stop();
  await reply("list", offline());
  assert.deepEqual([data.list.get().chats?.length, data.list.get().load.state], [1, "failed"]);
  await pass(t, 60_000);
  assert.deepEqual(waiting(), [], "a closed app asks no more");
});

test("a chat the server has not made yet is not asked for", async () => {
  const { data, open: waiting } = open(memoryLocal(), (id) => id === "new");
  data.open("new");
  await settled();
  assert.deepEqual(waiting(), []);
});

test("an open chat that leaves the list keeps its row beside its page, at rest", async () => {
  const { data, reply } = open(memoryLocal({ chatList: [chat("c", { title: "Site", running: true })] }));
  data.open("c");
  await reply("c", { events: [answer("m1", 1)] } satisfies PageAnswer);
  data.readList();
  await reply("list", [chat("other")]);
  const shown = openChatOf("c", data.list.get().chats ?? [], data.opened.get().c?.page, []);
  assert.deepEqual([shown?.title, shown?.running], ["Site", false]);
});

test("an archived chat that today's app kept beside the list is not in it", () => {
  const { data } = open(memoryLocal({ chatList: [{ ...chat("open"), unlisted: true }, chat("c")] }));
  assert.deepEqual(data.list.get().chats?.map(({ id }) => id), ["c"]);
});

test("the list is kept together with the moment it was asked for", async () => {
  const local = memoryLocal();
  const { data, reply } = open(local);
  data.readList();
  await reply("list", [chat("c")]);
  assert.equal(open(local).data.list.get().askedAt, data.list.get().askedAt);
  assert.ok(data.list.get().askedAt);
});

test("a chat and a list that say the same as before are not written again", async () => {
  const local = memoryLocal();
  const database = memoryDatabase();
  const written: string[] = [];
  const { data, reply } = open({ ...local, write: (name, value) => { written.push(name); return local.write(name, value); } }, undefined, {
    ...database, write: (stores, work) => { written.push(...stores); return database.write(stores, work); }
  });
  const read = async (...events: TimelineEvent[]): Promise<string[]> => {
    data.readList();
    await reply("list", [chat("c", { snippet: events.at(-1)?.id })]);
    void data.readNewest("c");
    await reply("c", { events } satisfies PageAnswer);
    return written.splice(0);
  };
  assert.deepEqual([await read(answer("m1", 1)), await read(answer("m1", 1)), await read(answer("m1", 1), answer("m2", 2))],
    [["chatList", "chatListAt", "pages"], ["chatListAt"], ["chatList", "chatListAt", "pages"]]);
});

test("what comes after the app was closed is not kept: the phone may have another server by then", async () => {
  const local = memoryLocal();
  const database = memoryDatabase();
  const { data, reply } = open(local, undefined, database);
  data.readList();
  data.open("c");
  data.stop();
  await reply("list", [chat("c")]);
  await reply("c", { events: [answer("m1", 1)] } satisfies PageAnswer);
  assert.deepEqual([local.kept, database.rows("pages").size], [{}, 0]);
});

test("a card closed on another device is not offered from what the phone kept", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse(at(1)) });
  const local = memoryLocal();
  const database = memoryDatabase();
  const card = { id: "card", conversationId: "c", kind: "permission", status: "pending" } as Card;
  // Approved, and its member's computer sleeps: the list names only what waits for her.
  const approved = { ...card, id: "approved", status: "answered", waiting: true } as Card;
  const before = open(local, undefined, database);
  before.data.open("c");
  await before.reply("c", { events: [answer("m1", 1)], cards: [card, approved] } satisfies PageAnswer);
  before.data.open(undefined);
  t.mock.timers.tick(1_000);
  before.data.readList();
  await before.reply("list", [chat("c", { pendingCards: [] })]);
  before.data.open("c");
  const cards = ({ list, opened }: typeof before.data) => cardsOf("c", list.get(), opened.get().c?.page)?.cards;
  assert.deepEqual(cards(before.data), [approved]);
  const { data } = open(local, undefined, database);
  data.open("c");
  await settled();
  assert.deepEqual(cards(data), [approved]);
});

test("earlier messages kept on the phone stay when the server answers before the database does", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse(at(1)) });
  const database = memoryDatabase();
  const before = open(undefined, undefined, database);
  before.data.open("c");
  await before.reply("c", { events: [answer("m2", 2)], before: "m2" } satisfies PageAnswer);
  before.data.readEarlier("c");
  await before.reply("before c", { events: [answer("m1", 1)] } satisfies PageAnswer);
  t.mock.timers.tick(1_000);
  let answerNow = (): void => assert.fail();
  const late = new Promise<void>((resolve) => { answerNow = resolve; });
  const { data, reply } = open(undefined, undefined, { ...database, read: async (stores, work) => {
    const found = await database.read(stores, work);
    await late;
    return found;
  } });
  data.open("c");
  await reply("c", { events: [answer("m2", 2), answer("m3", 3)], before: "m2" } satisfies PageAnswer);
  answerNow();
  await settled();
  const ids = (page: { events: TimelineEvent[] } | undefined) => page?.events.map((event) => event.id);
  assert.deepEqual([ids(data.opened.get().c?.page), ids(database.rows("pages").get("c") as never)], [["m1", "m2", "m3"], ["m1", "m2", "m3"]]);
});
