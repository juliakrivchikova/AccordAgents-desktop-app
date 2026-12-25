import type { ChatPage } from "../data/page";
import type { StoredDraft } from "../data/drafts";
import type { HubDeviceIdentity } from "../../shared/hubDeviceClient";
import type { QueueEntry } from "../queue/entry";
import type { SendFailure } from "../queue/send-log";

/**
 * This phone's database, described once: the page and the push worker are two
 * programs over it, and either can be a version ahead of the other.
 *
 * An upgrade only adds. A store dropped here would be missing for the version
 * before, which must still find its queue after a way back.
 */
const DATABASE_NAME = "accordagents-mobile-control";
export const DATABASE_VERSION = 8;
/** The phone's database can stop answering for good; every request to the server has a limit of its own. */
const STUCK_MS = 120_000;

interface StoreShape {
  key: string;
  counted?: true;
  indexes?: readonly string[];
}

const STORES = {
  /** What she did here, until a week after her server answered. The only data on the phone the server does not have. */
  outbox: { key: "eventId", indexes: ["status", "createdAt"] },
  meta: { key: "key" },
  sendFailures: { key: "id", counted: true },
  /** Each opened chat as last read, for a start without a connection. */
  pages: { key: "conversationId" },
  drafts: { key: "key" },
  // The app before this one kept these; nothing here reads them.
  timeline: { key: "id", indexes: ["createdAt", "conversationId"] },
  sealedEnvelopes: { key: "eventId" },
  events: { key: "eventId" },
  machineEvents: { key: "eventId" },
  machineOutbox: { key: "eventId" },
  machineBlobs: { key: "key" }
} as const satisfies Record<string, StoreShape>;

/** The records of `meta`, by key: what the push worker needs, which cannot read localStorage. */
export interface MetaRecords {
  "hub-identity": HubDeviceIdentity;
  "hub-pairing": { hubUrl: string; hubId: string; deviceId: string };
  chatTitles: { titles: Record<string, string> };
  unreadConversations: { ids: string[] };
}

type MetaRecord = { [K in keyof MetaRecords]: MetaRecords[K] & { key: K } }[keyof MetaRecords];

interface StoredRecords {
  outbox: QueueEntry;
  meta: MetaRecord;
  sendFailures: SendFailure;
  pages: ChatPage;
  drafts: StoredDraft;
}

export type StoreName = keyof StoredRecords;

/** One transaction. Wait inside it only for its own reads: anything else lets it end early. */
export interface Transaction {
  get<S extends StoreName>(store: S, key: string): Promise<StoredRecords[S] | undefined>;
  all<S extends StoreName>(store: S): Promise<Array<StoredRecords[S]>>;
  keys(store: StoreName): Promise<IDBValidKey[]>;
  put<S extends StoreName>(store: S, record: StoredRecords[S]): void;
  remove(store: StoreName, key: IDBValidKey): void;
}

export interface Database {
  read<T>(stores: StoreName[], work: (transaction: Transaction) => Promise<T>): Promise<T>;
  /** All of it is kept or none of it; resolves once it is on disk. */
  write<T>(stores: StoreName[], work: (transaction: Transaction) => Promise<T> | T): Promise<T>;
}

/** `needed`: the stores this program uses. The worker names only `meta`, so it works beside any version of the page. */
export const openDatabase = (factory: IDBFactory, needed: readonly StoreName[]): Database => {
  // A connection for each transaction: nothing long-lived holds back the other program's upgrade.
  const transact = async <T>(mode: IDBTransactionMode, stores: StoreName[], work: (transaction: Transaction) => Promise<T> | T): Promise<T> => {
    const connection = await connect(factory, needed);
    try {
      const transaction = connection.transaction(stores, mode);
      const [result] = await Promise.all([
        // Begun at once, or the transaction ends unused; what it throws at once ends it, too.
        (async () => work(transactionOver(transaction)))().catch((error: unknown) => {
          transaction.abort();
          throw error;
        }),
        ended(transaction)
      ]);
      return result;
    } finally {
      connection.close();
    }
  };
  return {
    read: (stores, work) => unlessStuck(transact("readonly", stores, work)),
    write: (stores, work) => unlessStuck(transact("readwrite", stores, work))
  };
};

const unlessStuck = <T>(work: Promise<T>): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stuck = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("The phone's database did not answer in two minutes.")), STUCK_MS);
  });
  return Promise.race([work, stuck]).finally(() => clearTimeout(timer));
};

export const readMeta = <K extends keyof MetaRecords>(database: Database, key: K): Promise<MetaRecords[K] | undefined> =>
  database.read(["meta"], async (transaction) => await transaction.get("meta", key) as (MetaRecords[K] & { key: K }) | undefined);

export const writeMeta = <K extends keyof MetaRecords>(database: Database, key: K, record: MetaRecords[K]): Promise<void> =>
  database.write(["meta"], (transaction) => transaction.put("meta", { ...record, key } as MetaRecord));

/** Never asks for a version below the one on disk: a program behind the other uses what is there. */
const connect = async (factory: IDBFactory, needed: readonly StoreName[]): Promise<IDBDatabase> => {
  const found = await opened(factory.open(DATABASE_NAME));
  const complete = needed.every((store) => found.objectStoreNames.contains(store));
  if (complete && found.version >= DATABASE_VERSION) return found;
  const version = Math.max(DATABASE_VERSION, complete ? 0 : found.version + 1);
  found.close();
  return opened(factory.open(DATABASE_NAME, version));
};

const opened = (request: IDBOpenDBRequest): Promise<IDBDatabase> => new Promise((resolve, reject) => {
  request.onupgradeneeded = () => {
    if (request.transaction) upgrade(request.result, request.transaction);
  };
  request.onsuccess = () => {
    const connection = request.result;
    connection.onversionchange = () => connection.close();
    resolve(connection);
  };
  request.onerror = () => reject(request.error);
  request.onblocked = () => reject(new Error("Another tab is holding this phone's database at an older version."));
});

const upgrade = (database: IDBDatabase, transaction: IDBTransaction): void => {
  for (const [name, shape] of Object.entries<StoreShape>(STORES)) {
    const store = database.objectStoreNames.contains(name)
      ? transaction.objectStore(name)
      : database.createObjectStore(name, { keyPath: shape.key, autoIncrement: shape.counted === true });
    for (const index of shape.indexes ?? []) {
      if (!store.indexNames.contains(index)) store.createIndex(index, index);
    }
  }
};

const ended = (transaction: IDBTransaction): Promise<void> => new Promise((resolve, reject) => {
  transaction.oncomplete = () => resolve();
  transaction.onabort = () => reject(transaction.error ?? new Error("This phone's database gave the write up."));
});

const answered = <T>(request: IDBRequest<T>): Promise<T> => new Promise((resolve, reject) => {
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
});

const transactionOver = (transaction: IDBTransaction): Transaction => ({
  get: (store, key) => answered(transaction.objectStore(store).get(key)),
  all: (store) => answered(transaction.objectStore(store).getAll()),
  keys: (store) => answered(transaction.objectStore(store).getAllKeys()),
  put: (store, record) => void transaction.objectStore(store).put(record),
  remove: (store, key) => void transaction.objectStore(store).delete(key)
});
