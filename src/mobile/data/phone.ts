import type { Card } from "../protocol/cards";
import type { Chat } from "../protocol/chats";
import { createServer, type Server } from "../protocol/server";
import { isOwed, startOf } from "../queue/entry";
import { createQueue, type Queue } from "../queue/queue";
import { createSendLog, type SendLog } from "../queue/send-log";
import { openDatabase, writeMeta } from "../storage/database";
import { openLocalStore, type Pairing } from "../storage/local";
import { readPairing, signingIdentity } from "../storage/pairing";
import { answerTo, cardsOf } from "../view/cards";
import { chatsOnScreen, openChatOf } from "../view/chats";
import { rowsOf, type Row } from "../view/rows";
import { createCatalog, type Catalog } from "./catalog";
import { createDrafts, type Drafts } from "./drafts";
import { createFolds, type Folds } from "./folds";
import { createLive, type Live } from "./live";
import { createMachineStarts, type MachineStarts } from "./machine-starts";
import { createServerData, type ServerData } from "./server";
import { derive, type ReadableStore } from "./store";
import { createSync, type Sync } from "./sync";
import { createUnread, type Unread } from "./unread";
import { keepWayBack } from "./way-back";

/** Everything a screen reads and does, for the server this phone is paired with. */
export interface Phone {
  pairing: Pairing;
  server: Server;
  data: Omit<ServerData, "open" | "stop">;
  /** The chats as the list shows them. */
  chats: ReadableStore<readonly Chat[]>;
  /** The open chat, also one no list names any more, and its messages. */
  chat: ReadableStore<Chat | undefined>;
  rows: ReadableStore<readonly Row[]>;
  /** Its cards: those that ask her, those that wait to be applied, and the records of used ones. */
  cards: ReadableStore<readonly Card[]>;
  machineStarts: Omit<MachineStarts, "start">;
  folds: Folds;
  live: Live;
  /** False while nothing the phone tries reaches the server. */
  connected: Sync["connected"];
  unread: Unread;
  drafts: Drafts;
  catalog: Catalog;
  queue: Queue;
  sendLog: SendLog;
  /** Opens a chat, or none, and takes its mark off. */
  openChat(conversationId: string | undefined): void;
  stop(): void;
}

/** Undefined: this phone is not paired yet. */
export const openPhone = async (): Promise<Phone | undefined> => {
  const local = openLocalStore(localStorage);
  const pairing = readPairing(local);
  if (!pairing) return undefined;
  const database = openDatabase(indexedDB, ["outbox", "meta", "sendFailures", "pages", "drafts"]);
  const server = createServer({ hubUrl: pairing.hubUrl, identity: signingIdentity(database) });
  const isVisible = (): boolean => document.visibilityState !== "hidden";
  const entries = () => queue.state.get().entries;
  const chatOf = (conversationId: string): Chat | undefined => openChatOf(conversationId, chats.get(), data.opened.get()[conversationId]?.page, entries());

  const sendLog = createSendLog({ database, local, chatOf });
  const queue = createQueue({
    server,
    database,
    isVisible,
    log: sendLog,
    hubServer: `${pairing.hubId}@${new URL(pairing.hubUrl).origin}`,
    handlesOf: (conversationId, ids) => (chatOf(conversationId)?.members ?? []).filter((member) => ids.includes(member.id)).map((member) => member.handle)
  });
  const unread = createUnread({
    database,
    local,
    reading: () => isVisible() ? data.openId.get() : undefined,
    startedHere: (conversationId) => startOf(entries(), conversationId) !== undefined,
    badge: (count) => {
      // Refused without the permission to notify: then there is no number, as she chose.
      (count > 0 ? navigator.setAppBadge?.(count) : navigator.clearAppBadge?.())?.catch(() => undefined);
    }
  });
  const data: ServerData = createServerData({
    server,
    database,
    local,
    isVisible,
    isUnsent: (conversationId) => {
      const start = startOf(entries(), conversationId);
      return start !== undefined && isOwed(start);
    },
    onList: (previous, next) => {
      unread.noteList(previous, next);
      // The worker names a chat in its notifications by these.
      writeMeta(database, "chatTitles", { titles: Object.fromEntries(next.map((chat) => [chat.id, chat.title])) })
        .catch((error: unknown) => console.warn("The titles were not mirrored for the push worker.", error));
    }
  });
  const live = createLive({ server, isVisible, openPage: () => data.opened.get()[data.openId.get() ?? ""]?.page });
  const chats = derive([data.list, queue.state], () => chatsOnScreen(data.list.get(), entries()));
  const chat = derive([data.openId, data.opened, chats, queue.state], () => chatOf(data.openId.get() ?? ""));
  const rows = derive([data.openId, data.opened, live.answers, queue.state], () => {
    const id = data.openId.get() ?? "";
    return rowsOf(id, data.opened.get()[id]?.page, live.answers.get(), entries());
  });
  const cards = derive([data.openId, data.opened, data.list], () => {
    const id = data.openId.get() ?? "";
    return cardsOf(id, data.list.get(), data.opened.get()[id]?.page);
  });
  const machineStarts = createMachineStarts({ server, isVisible });
  const sync = createSync({ server, data, queue, unread, isVisible });
  const drafts = createDrafts(database);

  await Promise.all([queue.load(), sendLog.load(), drafts.load(), unread.adoptWorkers()]);
  const stops = [keepWayBack({ local, deviceId: pairing.deviceId, list: data.list, queue: queue.state }), live.start(), sync.start(), data.stop, queue.stop];
  // What she typed for a card that has ended goes, but not while the answer she gave with it is remembered: refused, it comes back with it.
  stops.push(cards.subscribe(() => {
    for (const { id, status } of cards.get()) if (status === "answered" && drafts.all.get()[`card:${id}`] && !answerTo(id, entries())) drafts.clear(`card:${id}`);
  }));
  // Only a phone paired for everything is asked about machines.
  if (pairing.scope.scope === "device") stops.push(machineStarts.start());
  return {
    pairing,
    server,
    data,
    chats,
    chat,
    rows,
    cards,
    machineStarts,
    folds: createFolds(),
    live,
    connected: sync.connected,
    unread,
    drafts,
    catalog: createCatalog(server, isVisible),
    queue,
    sendLog,
    openChat: (conversationId) => {
      data.open(conversationId);
      if (conversationId) unread.markRead(conversationId);
    },
    stop: () => stops.forEach((stop) => stop())
  };
};
