import { readChat, type Chat } from "../protocol/chats";
import { list, moment } from "../protocol/read";
import type { Server } from "../protocol/server";
import type { Database } from "../storage/database";
import type { LocalStore } from "../storage/local";
import { firstAnswer, IDLE, readInto, type Load } from "./load";
import { runningAbove, withEarlier, withListed, withMessage, withNewest, type ChatPage } from "./page";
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
  readEarlier(conversationId: string): void;
  stop(): void;
}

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
  const chatList = createStore<ChatList>({ chats: list(readChat)(deps.local.read("chatList")), askedAt: moment(deps.local.read("chatListAt")), load: IDLE });
  const opened = createStore<Readonly<Record<string, OpenedChat>>>({});
  const openId = createStore<string | undefined>(undefined);
  /** The messages being asked for one by one. */
  const asking = new Set<string>();
  let readsOneMessage = true;
  let stopped = false;

  const isShown = (): boolean => !stopped && deps.isVisible();
  const at = (conversationId: string): OpenedChat => opened.get()[conversationId] ?? UNREAD;
  const set = (conversationId: string, change: Partial<OpenedChat>): void =>
    opened.set({ ...opened.get(), [conversationId]: { ...at(conversationId), ...change } });
  const listed = (conversationId: string): Chat | undefined => chatList.get().chats?.find((chat) => chat.id === conversationId);

  const keep = (read: ChatPage): void => {
    // Closed: the phone may belong to another server by now.
    if (stopped) return;
    const chat = listed(read.conversationId);
    const page = chat ? keepSame(read, { ...read, chat: atRest(chat) }) : read;
    set(page.conversationId, { page });
    deps.database.write(["pages"], (transaction) => transaction.put("pages", page))
      .catch((error: unknown) => console.warn("The chat was not kept for a start without a connection.", error));
  };

  const asListed = (page: ChatPage): ChatPage => withListed(page, listed(page.conversationId)?.pendingCards, chatList.get().askedAt);

  /** What an opened chat showed the last time, until its server answers. */
  const recall = async (conversationId: string): Promise<void> => {
    const kept = await deps.database.read(["pages"], (transaction) => transaction.get("pages", conversationId));
    if (!kept) return;
    const { page } = at(conversationId);
    if (!page) return set(conversationId, { page: asListed(kept) });
    // A server quicker than the phone's own database: what she read earlier still stands above its page.
    keep(withNewest(kept, conversationId, page, page.askedAt));
    readEnds(conversationId);
  };

  /**
   * An answer above the newest page ends without a word of it there: each is
   * read by itself once the list does not name it running any more. Asked
   * after every page and every list, whichever comes first.
   */
  const readEnds = (conversationId: string): void => {
    const { page } = at(conversationId);
    if (!page || !readsOneMessage) return;
    const running = new Set(listed(conversationId)?.activity?.filter((event) => event.status === "pending").map((event) => event.id));
    for (const id of runningAbove(page).filter((item) => !running.has(item) && !asking.has(item))) {
      let load = IDLE;
      asking.add(id);
      void readInto({
        ask: () => deps.server.message(conversationId, id),
        take: (answer) => {
          readsOneMessage = answer.known;
          const now = at(conversationId).page;
          if (answer.known && now) keep(withMessage(now, id, answer.event));
        },
        load: () => load,
        show: (next) => {
          load = next;
        },
        isWanted: () => isShown() && openId.get() === conversationId
      }).finally(() => asking.delete(id));
    }
  };

  const readNewest = async (conversationId: string): Promise<void> => {
    if (deps.isUnsent(conversationId)) return;
    await firstAnswer({
      ask: () => deps.server.newestPage(conversationId),
      take: (answer, askedAt) => {
        keep(withNewest(at(conversationId).page, conversationId, answer, askedAt));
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
    const chats = keepSame(held.chats, answer);
    const open = openId.get();
    const { page } = at(open ?? "");
    // Its row goes with this list (archived, say): kept beside the page while it is still here.
    if (open && page && listed(open) && !chats.some((chat) => chat.id === open)) keep(page);
    chatList.set({ ...held, chats, askedAt });
    deps.onList(held.chats, chats);
    // The largest part goes first when the phone has no room; the list itself is what an offline start needs.
    if (deps.local.write("chatList", chats) || deps.local.write("chatList", chats.map(({ activity: _, ...chat }) => chat))) deps.local.write("chatListAt", askedAt);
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
      const { page } = at(conversationId);
      if (page) set(conversationId, { page: asListed(page) });
      else recall(conversationId).catch((error: unknown) => console.warn("The kept chat was not read.", error));
      void readNewest(conversationId);
    },
    readList: () => firstAnswer({
      ask: () => deps.server.chats(),
      take: takeList,
      load: () => chatList.get().load,
      show: (load) => chatList.set({ ...chatList.get(), load }),
      isWanted: isShown
    }),
    readEarlier: (conversationId) => {
      const { page, earlier } = at(conversationId);
      const before = page?.before;
      if (!before || earlier.state === "reading") return;
      void readInto({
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
const atRest = ({ activity: _activity, waitingChoice: _choice, waitsForUser: _waits, pendingCards: _cards, ...chat }: Chat): Chat => ({ ...chat, running: false });
