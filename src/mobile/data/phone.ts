import type { Card } from "../protocol/cards";
import type { Chat } from "../protocol/chats";
import { failureOf, type Failure } from "../protocol/failures";
import { createServer, type Server } from "../protocol/server";
import { isUnmade, startOf } from "../queue/entry";
import { handlesOf } from "../queue/message";
import { createQueue, type Queue } from "../queue/queue";
import { createSendLog, type SendLog } from "../queue/send-log";
import { writeMeta, type Database } from "../storage/database";
import type { LocalStore, Pairing } from "../storage/local";
import { readPairing, serverName, signingIdentity } from "../storage/pairing";
import { withClosedAlerts } from "../view/alerts";
import { cardsOf, isDone, openCards, recordsOf, signRequestsOf, type CardRecords, type HeardCards } from "../view/cards";
import { chatsOnScreen, openChatOf } from "../view/chats";
import { documentsOf, type ChatDocuments } from "../view/documents";
import { releaseOf, type QueueEdit } from "../view/queue-edit";
import { rowsOf, type Row } from "../view/rows";
import { sessionsOf, type Sessions } from "../view/sessions";
import { createAccount, type Account } from "./account";
import { createPresence, type Presence } from "./presence";
import { createAlerts, type Alerts } from "./alerts";
import { createAvatars, type Avatars } from "./avatars";
import { createCatalog, type Catalog } from "./catalog";
import { createDrafts, type DraftPlace, type Drafts } from "./drafts";
import { createFolds, type Folds } from "./folds";
import { onForeground } from "./foreground";
import { createLive, readLive } from "./live";
import { createMachineStarts, type MachineStarts } from "./machine-starts";
import { createMessageAlerts, type MessageAlerts } from "./message-alerts";
import { createPictures, type Pictures } from "./pictures";
import { createServerData, type ServerData } from "./server";
import { createStore, derive, type ReadableStore, type Store } from "./store";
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
  /** Its documents and Accords, as those messages tell of them. */
  documents: ReadableStore<ChatDocuments>;
  alerts: Alerts;
  /** Its main session, the other members and their tasks, as those messages and her open cards tell of them. Undefined for a chat without a main session. */
  sessions: ReadableStore<Sessions | undefined>;
  /** Its cards: those that ask her, those that wait to be applied, and the used ones. */
  cards: ReadableStore<readonly Card[]>;
  /** The used ones, where they stand in the chat. */
  records: ReadableStore<CardRecords>;
  machineStarts: Omit<MachineStarts, "start">;
  folds: Folds;
  /** False while the server is not reached, and from a send that did not reach it until one does. */
  connected: Sync["connected"];
  outdated: Sync["outdated"];
  unread: Unread;
  drafts: Drafts;
  catalog: Catalog;
  avatars: Avatars;
  pictures: Pictures;
  queue: Queue;
  /** Her edit of a message in her queue, one in the whole app. Leaving the chat ends it: the members wait for her until then. */
  queueEdit: Store<QueueEdit | undefined>;
  /** A new chat is being made of a member's session: one at a time, wherever it was started. */
  forking: Store<boolean>;
  sendLog: SendLog;
  /** The pushes of new messages to this phone. */
  messageAlerts: MessageAlerts;
  /** What Settings shows of her server: her machines, the number of her alert calls. */
  account: Account;
  /** Makes sure that it is she who holds the phone. */
  presence: Presence;
  /** The chat that is open now, or none, and which of its screens. In front of her it is read; behind Settings only kept as she left it. */
  openChat(conversationId: string | undefined, isInFront?: boolean, screen?: string): void;
  stop(): void;
}

/** Undefined: this phone is not paired yet. `onLost`: nothing gets through any more until it is paired anew; may be told more than once. */
export const openPhone = async ({ database, local }: { database: Database; local: LocalStore }, onLost: (failure: Failure) => void): Promise<Phone | undefined> => {
  const pairing = readPairing(local);
  if (!pairing) return undefined;
  const openedAt = new Date().toISOString();
  let isOver = false;
  const identity = signingIdentity(database);
  const server = createServer({ hubUrl: pairing.hubUrl, identity, onLost, isOver: () => isOver });
  const isVisible = (): boolean => document.visibilityState !== "hidden";
  const entries = () => queue.state.get().entries;
  const chatOf = (conversationId: string): Chat | undefined => openChatOf(conversationId, chats.get(), data.opened.get()[conversationId]?.page, entries());

  const sendLog = createSendLog({ database, local, chatOf });
  const queue = createQueue({
    server,
    database,
    isVisible,
    log: sendLog,
    hubServer: serverName(pairing),
    handlesOf: (conversationId, ids) => handlesOf(chatOf(conversationId)?.members, ids)
  });
  let isOpenInFront = true;
  let openScreen: string | undefined;
  const unread = createUnread({
    database,
    local,
    reading: () => isOpenInFront && isVisible() ? data.openId.get() : undefined,
    startedHere: (conversationId) => startOf(entries(), conversationId) !== undefined,
    badge: (count) => {
      // Refused without the permission to notify: then there is no number, as she chose.
      (count > 0 ? navigator.setAppBadge?.(count) : navigator.clearAppBadge?.())?.catch(() => undefined);
    }
  });
  let mirrored: readonly Chat[] | undefined;
  const data: ServerData = createServerData({
    server,
    database,
    local,
    isVisible,
    isUnsent: (conversationId) => isUnmade(entries(), conversationId),
    onList: (previous, next) => {
      unread.noteList(previous, next);
      if (next === mirrored) return;
      mirrored = next;
      // The worker names a chat in its notifications by these.
      writeMeta(database, "chatTitles", { titles: Object.fromEntries(next.map((chat) => [chat.id, chat.title])) })
        .catch((error: unknown) => console.warn("The titles were not mirrored for the push worker.", error));
    }
  });
  const live = createLive({ server, isVisible, kept: readLive(local.read("live")), openPage: () => data.opened.get()[data.openId.get() ?? ""]?.page });
  const alerts = createAlerts(server);
  const withSigns = (one: Chat): Chat => {
    const signRequests = signRequestsOf(one.id, data.list.get(), data.opened.get()[one.id]?.page, entries());
    return signRequests || one.signRequests ? { ...one, signRequests } : one;
  };
  const chats = derive([data.list, data.opened, queue.state, alerts.closed], () => chatsOnScreen(data.list.get(), entries(), openedAt).map((one) => {
    const page = data.opened.get()[one.id]?.page;
    return {
      ...withSigns(one),
      ...(one.activity ? { activity: withClosedAlerts(one.activity, alerts.closed.get()) } : {}),
      ...(page ? { pendingCards: cardsOf(one.id, data.list.get(), page)?.cards.filter(({ status }) => status === "pending") } : {})
    };
  }));
  const chat = derive([data.openId, data.opened, chats, queue.state], () => {
    const open = chatOf(data.openId.get() ?? "");
    return open && withSigns(open);
  });
  const rows = derive([data.openId, data.opened, live.answers, queue.state, alerts.closed], () => {
    const id = data.openId.get() ?? "";
    return withClosedAlerts(rowsOf(id, data.opened.get()[id]?.page, live.answers.get(), entries(), openedAt), alerts.closed.get());
  });
  const documents = derive([rows, chat, data.opened], () => documentsOf(rows.get(), chat.get()?.accordClosed, data.opened.get()[data.openId.get() ?? ""]?.page));
  const heardCards = (chatId: string): HeardCards | undefined => cardsOf(chatId, data.list.get(), data.opened.get()[chatId]?.page);
  const cards = derive([data.openId, data.opened, data.list], () => heardCards(data.openId.get() ?? "")?.cards ?? []);
  const records = derive([cards], () => recordsOf(cards.get()));
  const sessions = derive([chat, rows, documents, cards, queue.state], () => {
    const open = chat.get();
    return open && sessionsOf(open, rows.get(), openCards(cards.get(), entries(), Date.now()), documents.get().apart);
  });
  const machineStarts = createMachineStarts({ server, isVisible });
  const sync = createSync({ server, data, queue, unread, isVisible });
  const drafts = createDrafts(database);
  const messageAlerts = createMessageAlerts({ server, isVisible });
  const account = createAccount({ server, isVisible, ofOneChat: pairing.scope.scope === "conversation" });
  const queueEdit = createStore<QueueEdit | undefined>(undefined);

  await Promise.all([queue.load(), sendLog.load(), drafts.load(), unread.adoptWorkers()]);
  const stops = [keepWayBack({ local, deviceId: pairing.deviceId, openedAt, list: data.list, queue: queue.state }), live.start(), sync.start(), messageAlerts.start(), account.start(), data.stop, queue.stop];
  // So that half an answer is still there after a start without a connection.
  stops.push(onForeground(() => {
    const heard = live.answers.get();
    if (heard && !isVisible()) local.write("live", heard);
  }));
  // What she typed for a card goes with the card, in whichever chat it was asked.
  const dropDoneDrafts = (): void => {
    for (const [place, draft] of Object.entries(drafts.all.get())) {
      const heard = draft?.chatId === undefined ? undefined : heardCards(draft.chatId);
      // What was kept from the last time may be older than the card.
      if (heard?.askedAt && heard.askedAt >= openedAt && isDone(place.slice("card:".length), heard.cards, entries())) drafts.clear(place as DraftPlace);
    }
  };
  stops.push(data.list.subscribe(dropDoneDrafts), data.opened.subscribe(dropDoneDrafts));
  // Only a phone paired for everything is asked about machines.
  if (pairing.scope.scope === "device") stops.push(machineStarts.start());
  return {
    pairing,
    server,
    data,
    chats,
    chat,
    rows,
    documents,
    sessions,
    alerts,
    cards,
    records,
    machineStarts,
    folds: createFolds(local),
    connected: sync.connected,
    outdated: sync.outdated,
    unread,
    drafts,
    catalog: createCatalog(server, isVisible),
    avatars: createAvatars(server, sync.connected),
    pictures: createPictures(server, sync.connected),
    queue,
    queueEdit,
    forking: createStore(false),
    sendLog,
    messageAlerts,
    account,
    presence: createPresence({ local, identity }),
    openChat: (conversationId, isInFront = true, screen = conversationId) => {
      isOpenInFront = isInFront;
      if (conversationId !== data.openId.get()) data.open(conversationId);
      if (screen !== openScreen) {
        openScreen = screen;
        const release = releaseOf(queueEdit.get());
        queueEdit.set(undefined);
        if (release.length > 0) queue.add(release).catch((error: unknown) => release.forEach((entry) => sendLog.note(entry, failureOf(error))));
      }
      unread.markRead();
    },
    stop: () => {
      isOver = true;
      stops.forEach((stop) => stop());
    }
  };
};
