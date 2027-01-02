import { createHash } from "node:crypto";
import type { SavedMessageRow } from "../../main/services/storage";
import { recordClosedAccords } from "../../shared/accordProgress";
import { recordSentComments } from "../../shared/chatComments";
import type { HubFeedEntry, HubOpResult } from "../../shared/hubOps";
import type { ChatMessage, Conversation } from "../../shared/types";
import { CACHE_MESSAGE_LIMIT } from "./constants";
import type { HubOpsDependencies } from "./dependencies";

/** Chats kept in memory between operations, by the bytes of their messages'
 *  JSON. A chat larger than this alone is not kept at all: it is read again
 *  for each operation rather than pushing every other chat out. */
export const CACHE_BYTES_LIMIT = 32 * 1024 * 1024;

/** What is kept of a message the server already hashed: not its JSON, which
 *  storage serializes again from the message if it must write the row. */
interface CachedMessageRow {
  createdAt: string;
  hash: string;
  bytes: number;
}

/** Chats kept in memory between operations. */
export class ChatCache {
  readonly cache = new Map<string, { conversation: Conversation; token: string; bytes: number }>();
  private readonly rows = new WeakMap<ChatMessage, CachedMessageRow>();

  constructor(private readonly deps: Pick<HubOpsDependencies, "storage">) {}

  // --- storage -------------------------------------------------------------

  async load(conversationId: string): Promise<Conversation | undefined> {
    const cached = this.cache.get(conversationId);
    if (cached && await this.deps.storage.isConversationSaveOwned(conversationId, cached.token)) return cached.conversation;
    this.cache.delete(conversationId);
    const conversation = await this.deps.storage.getConversation(conversationId);
    return conversation?.kind === "chat" ? conversation : undefined;
  }

  async save(
    conversation: Conversation,
    done: { result: HubOpResult; entry: HubFeedEntry },
    also?: (condition?: string) => string
  ): Promise<void> {
    const store = this.deps.storage.hubOps();
    const record = { ...done.entry, kind: done.entry.effect.kind, result: done.result };
    // The Accords folded into the chat, from its lines, for the phone's list,
    // and her comments nobody has taken off, for how far she is with a paper:
    // written on every save, whichever operation brought the messages.
    recordClosedAccords(conversation);
    recordSentComments(conversation);
    const { rows, bytes } = this.rowsFor(conversation);
    const token = await this.deps.storage.saveConversation(conversation, {
      rows,
      alsoCommit: {
        sql: `${store.insertSql(record)} ${also?.() ?? ""}`,
        onlyIfSql: (condition) => `${store.insertSql(record, condition)} ${also?.(condition) ?? ""}`
      }
    });
    this.remember(conversation, token, bytes);
  }

  /** The rows storage writes, and the bytes of the messages' JSON. A message
   *  serialized here carries its JSON into this save only. */
  private rowsFor(conversation: Conversation): { rows: SavedMessageRow[]; bytes: number } {
    let bytes = 0;
    const rows = conversation.messages.map((message, index): SavedMessageRow => {
      const cached = this.rows.get(message);
      if (cached) {
        bytes += cached.bytes;
        return { index, id: message.id, createdAt: cached.createdAt, hash: cached.hash };
      }
      const json = JSON.stringify(message);
      const row: CachedMessageRow = {
        createdAt: message.createdAt,
        hash: createHash("sha1").update(json).digest("hex"),
        bytes: Buffer.byteLength(json)
      };
      this.rows.set(message, row);
      bytes += row.bytes;
      return { index, id: message.id, createdAt: row.createdAt, json, hash: row.hash };
    });
    return { rows, bytes };
  }

  private remember(conversation: Conversation, token: string, bytes: number): void {
    this.cache.delete(conversation.id);
    if (bytes > CACHE_BYTES_LIMIT) return;
    this.cache.set(conversation.id, { conversation, token, bytes });
    let messages = 0;
    let totalBytes = 0;
    for (const cached of this.cache.values()) {
      messages += cached.conversation.messages.length;
      totalBytes += cached.bytes;
    }
    while ((messages > CACHE_MESSAGE_LIMIT || totalBytes > CACHE_BYTES_LIMIT) && this.cache.size > 1) {
      const [oldest] = this.cache.keys();
      const evicted = this.cache.get(oldest);
      messages -= evicted?.conversation.messages.length ?? 0;
      totalBytes -= evicted?.bytes ?? 0;
      this.cache.delete(oldest);
    }
  }
}
