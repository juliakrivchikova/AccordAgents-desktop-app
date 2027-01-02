import { readChat, type Chat } from "../protocol/chats";
import { isRecord, list, moment, type Reader } from "../protocol/read";
import type { Server } from "../protocol/server";
import type { TimelineEvent } from "../protocol/timeline";
import type { Database } from "../storage/database";
import type { LocalStore } from "../storage/local";
import { createWrites } from "../storage/writes";
import { alertsIn, openAlerts, withReadAlerts, type AlertEvent } from "../view/alerts";
import { firstAnswer, IDLE, readInto, type Load } from "./load";
import { aboveNewest, isRunning, withEarlier, withEvent, withMessage, withNewest, type ChatPage } from "./page";
import { createStore, keepSame, type ReadableStore } from "./store";

export interface ChatList {
  /** Absent until the first list ever is read. */
  chats?: readonly Chat[];
  /** When that list was asked for, by this phone's clock; the one kept from the last time brings its own. */
  askedAt?: string;
  load: Load;
}

export interface OpenedChat {
  /** Absent until the chat is read for the first time. */
  page?: ChatPage;
  newest: Load;
  earlier: Load;
}

export interface ServerData {
  list: ReadableStore<ChatList>;
  /** Every chat opened since the app started, by id. */
  opened: ReadableStore<Readonly<Record<string, OpenedChat>>>;
  /** The chat on screen, under whatever stands over it. */
  openId: ReadableStore<string | undefined>;
  open(conversationId: string | undefined): void;
  /** These two resolve once the server answered or could not: a read that failed is repeated by itself. */
  readList(): Promise<void>;
  readNewest(conversationId: string): Promise<void>;
  readEarlier(conversationId: string): Promise<void>;
  stop(): void;
}

/** The old app keeps an open chat that no list names any more among the listed ones, marked so. */
const readKept: Reader<Chat> = (value) => isRecord(value) && value.unlisted === true ? undefined : readChat(value);

const UNREAD: OpenedChat = { newest: IDLE, earlier: IDLE };

export const createServerData = (deps: {
  server: Pick<Server, "chats" | "newestPage" | "pageBefore" | "message">;
  database: Database;
  local: LocalStore;
  isVisible(): boolean;
  /** Started here, and the server has not made it: there is nothing to read. */
  isUnsent(conversationId: string): boolean;
  onList(previous: readonly Chat[] | undefined, next: readonly Chat[]): void;
}): ServerData => {
  const chatList = createStore<ChatList>({ chats: list(readKept)(deps.local.read("chatList")), askedAt: moment(deps.local.read("chatListAt")), load: IDLE });
  const opened = createStore<Readonly<Record<string, OpenedChat>>>({});
  const openId = createStore<string | undefined>(undefined);
  /** The messages being asked for one by one. */
  const asking = new Set<string>();
  /** The list as it lies on the phone. */
  let keptList = chatList.get().chats;
  let readsOneMessage = true;
  let stopped = false;

  const isShown = (): boolean => !stopped && deps.isVisible();
  const at = (conversationId: string): OpenedChat => opened.get()[conversationId] ?? UNREAD;
  const set = (conversationId: string, change: Partial<OpenedChat>): void =>
    opened.set({ ...opened.get(), [conversationId]: { ...at(conversationId), ...change } });
  const listed = (conversationId: string): Chat | undefined => chatList.get().chats?.find((chat) => chat.id === conversationId);

  /** The pages as they lie on the phone. A page asked for again and found the same is not written again. */
  const written = new Map<string, ChatPage>();
  const write = createWrites<string>(async (ids) => {
    const pages = ids.flatMap((id) => at(id).page ?? []).filter((page) => {
      const last = written.get(page.conversationId);
      return !last || keepSame(last, { ...page, askedAt: last.askedAt }) !== last;
    });
    // Closed: the phone may belong to another server by now.
    if (stopped || pages.length === 0) return;
    await deps.database.write(["pages"], (transaction) => pages.forEach((page) => transaction.put("pages", page)));
    pages.forEach((page) => written.set(page.conversationId, page));
  }, "The chat was not kept for a start without a connection.");

  const keep = (read: ChatPage): void => {
    if (stopped) return;
    const chat = listed(read.conversationId);
    const page = chat ? keepSame(read, { ...read, chat: atRest(chat) }) : read;
    set(page.conversationId, { page });
    write(page.conversationId);
  };

  /** What an opened chat showed the last time, until its server answers. */
  const recall = async (conversationId: string): Promise<void> => {
    const kept = await deps.database.read(["pages"], (transaction) => transaction.get("pages", conversationId));
    if (!kept) return;
    if (!written.has(conversationId)) written.set(conversationId, kept);
    const { page } = at(conversationId);
    if (!page) return set(conversationId, { page: kept });
    // A server quicker than the phone's own database: what she read earlier still stands above its page.
    keep(withNewest(kept, conversationId, page, page.askedAt));
    readEnds(conversationId);
  };

  /**
   * Alerts that are not over and that a chat of the list does not name: of
   * each member it has only the last words. They stay with the chat until
   * their own message says that they are over.
   */
  const unnamedAlerts = ({ id, activity = [] }: Chat): AlertEvent[] => {
    if (!readsOneMessage) return [];
    const named = new Set(activity.map((event) => event.id));
    return openAlerts(alertsIn([...listed(id)?.activity ?? [], ...at(id).page?.events ?? []])).filter((event) => !named.has(event.id));
  };
  const withAlerts = (chat: Chat): Chat => {
    const unnamed = unnamedAlerts(chat);
    return unnamed.length > 0 ? { ...chat, activity: [...unnamed, ...chat.activity ?? []] } : chat;
  };
  const keepList = (chats: readonly Chat[]): void => {
    // The largest part goes first when the phone has no room; the list itself is what an offline start needs.
    if (chats !== keptList && (deps.local.write("chatList", chats) || deps.local.write("chatList", chats.map(({ activity: _, ...chat }) => chat)))) keptList = chats;
  };
  const setListed = (conversationId: string, change: (chat: Chat) => Chat): void => {
    const held = chatList.get();
    const chats = keepSame(held.chats, held.chats?.map((chat) => chat.id === conversationId ? change(chat) : chat));
    if (stopped || !chats || chats === held.chats) return;
    chatList.set({ ...held, chats });
    keepList(chats);
  };

  const takeMessage = (conversationId: string, id: string, event: TimelineEvent | undefined): void => {
    const { page } = at(conversationId);
    const read = page && withMessage(page, id, event);
    if (read && read !== page) keep(read);
    setListed(conversationId, (chat) => chat.activity ? { ...chat, activity: withEvent(chat.activity, id, event) } : chat);
  };

  /** One message by itself, where no page and no list tells of its change. */
  const readMessage = (conversationId: string, id: string): void => {
    if (!readsOneMessage || asking.has(id)) return;
    let load = IDLE;
    asking.add(id);
    void readInto({
      ask: () => deps.server.message(conversationId, id),
      take: (answer) => {
        readsOneMessage = answer.known;
        if (answer.known) takeMessage(conversationId, id, answer.event);
      },
      load: () => load,
      show: (next) => {
        load = next;
      },
      isWanted: isShown
    }).finally(() => asking.delete(id));
  };

  /**
   * An answer above the newest page ends, and an alert there is over, without
   * a word of it in that page: each is read by itself, an answer once the list
   * does not name it running any more. Asked after every page and every list,
   * whichever comes first.
   */
  const readEnds = (conversationId: string): void => {
    const { page } = at(conversationId);
    if (!page) return;
    const running = new Set(listed(conversationId)?.activity?.filter((event) => event.status === "pending").map((event) => event.id));
    const above = aboveNewest(page);
    const unsettled = [...above.filter((event) => isRunning(event) && !running.has(event.id)), ...openAlerts(above)];
    unsettled.forEach(({ id }) => readMessage(conversationId, id));
  };

  const readNewest = async (conversationId: string): Promise<void> => {
    if (deps.isUnsent(conversationId)) return;
    await firstAnswer({
      ask: () => deps.server.newestPage(conversationId),
      take: (answer, askedAt) => {
        keep(withNewest(at(conversationId).page, conversationId, answer, askedAt));
        setListed(conversationId, (chat) => withAlerts(chat.activity ? { ...chat, activity: withReadAlerts(chat.activity, answer.events) } : chat));
        readEnds(conversationId);
      },
      load: () => at(conversationId).newest,
      show: (newest) => set(conversationId, { newest }),
      isWanted: () => isShown() && openId.get() === conversationId
    });
  };

  const takeList = (answer: Chat[], askedAt: string): void => {
    const held = chatList.get();
    if (stopped || (held.askedAt && held.askedAt > askedAt)) return;
    const unnamed = answer.flatMap((chat) => unnamedAlerts(chat).map((event) => ({ chatId: chat.id, id: event.id })));
    const chats = keepSame(held.chats, answer.map(withAlerts));
    const open = openId.get();
    const { page } = at(open ?? "");
    // Its row goes with this list (archived, say): kept beside the page while it is still here.
    if (open && page && listed(open) && !chats.some((chat) => chat.id === open)) keep(page);
    chatList.set({ ...held, chats, askedAt });
    deps.onList(held.chats, chats);
    keepList(chats);
    if (chats === keptList) deps.local.write("chatListAt", askedAt);
    unnamed.forEach(({ chatId, id }) => readMessage(chatId, id));
    if (open) readEnds(open);
  };

  return {
    list: chatList,
    opened,
    openId,
    readNewest,
    open: (conversationId) => {
      openId.set(conversationId);
      if (!conversationId) return;
      if (!at(conversationId).page) recall(conversationId).catch((error: unknown) => console.warn("The kept chat was not read.", error));
      void readNewest(conversationId);
    },
    readList: () => firstAnswer({
      ask: () => deps.server.chats(),
      take: takeList,
      load: () => chatList.get().load,
      show: (load) => chatList.set({ ...chatList.get(), load }),
      isWanted: isShown
    }),
    readEarlier: async (conversationId) => {
      const { page, earlier } = at(conversationId);
      const before = page?.before;
      if (!before || earlier.state === "reading") return;
      await firstAnswer({
        ask: () => deps.server.pageBefore(conversationId, before),
        take: (answer) => {
          keep(withEarlier(at(conversationId).page ?? page, answer, before));
          readEnds(conversationId);
        },
        load: () => at(conversationId).earlier,
        show: (next) => set(conversationId, { earlier: next }),
        // She asks again by scrolling.
        isWanted: () => false
      });
    },
    stop: () => {
      stopped = true;
    }
  };
};

/** Nothing of a chat that left the list is known to run or to wait any more. */
const atRest = ({ activity: _activity, waitingChoice: _choice, waitsForUser: _waits, pendingCards: _cards, signRequests: _signs, ...chat }: Chat): Chat => ({ ...chat, running: false });
