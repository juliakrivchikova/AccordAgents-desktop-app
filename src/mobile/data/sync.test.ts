import assert from "node:assert/strict";
import test from "node:test";
import { HubAnswerError } from "../../shared/hubDeviceClient";
import { HUB_PHONE_PROTOCOL_VERSION, type HubHealth } from "../../shared/hubProtocol";
import type { ChangesAnswer } from "../protocol/answers";
import type { Chat } from "../protocol/chats";
import type { QueueState } from "../queue/queue";
import { readMeta, writeMeta } from "../storage/database";
import { memoryDatabase, memoryLocal, settled } from "../storage/memory.test-helpers";
import { createServerData } from "./server";
import { createStore } from "./store";
import { createSync } from "./sync";
import { createUnread, type Unread } from "./unread";

// What the page listens to. Workers there are none, as in a browser inside another app.
Object.assign(globalThis, { document: new EventTarget(), window: new EventTarget() });
Object.defineProperty(navigator, "onLine", { value: true });

const never = new Promise<never>(() => undefined);
const changed = (seq: number): ChangesAnswer => ({ instance: "i", seq, reset: false, conversationIds: ["c"], retryAfterMs: 0 });

/** The app in front of her; the server answers its questions about changes with `changes`, one after another, then holds the next. */
const start = (changes: Array<ChangesAnswer | Error>, chats: () => Promise<Chat[]>, unread?: Unread) => {
  const waits: AbortSignal[] = [];
  let isVisible = true;
  const nothing = async () => assert.fail("not asked for");
  const queue = createStore<QueueState>({ entries: [] });
  const data = createServerData({ database: memoryDatabase(), local: memoryLocal(), isVisible: () => true, isUnsent: () => false, onList: () => undefined,
    server: { chats, newestPage: () => never, pageBefore: nothing, message: nothing } });
  const sync = createSync({
    data, isVisible: () => isVisible,
    queue: { state: queue, add: nothing, send: () => undefined },
    unread: unread ?? { ids: createStore<readonly string[]>([]), noteList: () => undefined, markRead: () => undefined, adoptWorkers: async () => undefined },
    server: {
      changes: async (stop) => {
        waits.push(stop);
        const answer = changes.shift() ?? await never;
        if (answer instanceof Error) throw answer;
        return answer;
      },
      health: async () => ({ protocol: HUB_PHONE_PROTOCOL_VERSION }) as HubHealth,
      notices: async () => ({ notices: [], head: 0, seen: 0 }),
      markSeen: nothing
    }
  });
  const show = (next: boolean): void => {
    isVisible = next;
    document.dispatchEvent(new Event("visibilitychange"));
  };
  return { data, queue, sync, show, held: () => waits.filter((stop) => !stop.aborted).length, stop: sync.start() };
};

test("a busy chat never has more than one list of changes on its way", async () => {
  const answers: Array<(chats: Chat[]) => void> = [];
  const { stop } = start(Array.from({ length: 6 }, (_, seq) => changed(seq)), () => new Promise((resolve) => answers.push(resolve)));
  await settled();
  // The one of the start, and the one for the first change.
  assert.equal(answers.length, 2);
  answers.forEach((answer) => answer([]));
  await settled();
  assert.equal(answers.length, 3);
  stop();
});

test("a phone taken off the server says so where the chats are", async () => {
  const removed = new HubAnswerError(401, `{"error":"This device is not on the hub's roster."}`);
  let lists = 0;
  const { data, stop } = start([changed(1), removed], async () => {
    lists += 1;
    if (lists > 1) throw removed;
    return [];
  });
  await settled();
  const { load } = data.list.get();
  assert.equal(load.state === "failed" && load.failure.cause, "revoked");
  stop();
});

test("a send that did not get through is said until one does, whatever else gets through", async () => {
  const { queue, sync, stop } = start([changed(1), changed(2)], async () => []);
  queue.set({ entries: [], failure: { cause: "timeout", reason: "" } });
  const before = sync.connected.get();
  await settled();
  const after = sync.connected.get();
  queue.set({ entries: [] });
  assert.deepEqual([before, after, sync.connected.get()], [false, false, true]);
  stop();
});

test("what the worker counted while she was away stays marked when she returns to an open chat", async () => {
  const database = memoryDatabase();
  await writeMeta(database, "unreadConversations", { ids: ["c", "other"] });
  const unread = createUnread({ database, local: memoryLocal({ unread: ["c"] }), reading: () => "c", startedHere: () => false, badge: () => undefined });
  const { data, show, stop } = start([], async () => [], unread);
  data.open("c");
  show(true);
  await settled();
  stop();
  assert.deepEqual([unread.ids.get(), (await readMeta(database, "unreadConversations"))?.ids], [["other"], ["other"]]);
});

test("the server holds one request while she looks, and none once the app is put away: a phone it holds one for does not ring", async () => {
  const { show, held, stop } = start([changed(0)], async () => []);
  await settled();
  show(true);
  await settled();
  const returned = held();
  show(false);
  assert.deepEqual([returned, held()], [1, 0]);
  stop();
});
