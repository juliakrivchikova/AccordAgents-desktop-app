import { createHash } from "node:crypto";
import type { SavedMessageRow } from "../../main/services/storage";
import { recordClosedAccords } from "../../shared/accordProgress";
import type { HubFeedEntry, HubOpResult } from "../../shared/hubOps";
import type { ChatMessage, Conversation } from "../../shared/types";
import { CACHE_MESSAGE_LIMIT } from "./constants";
import type { HubOpsDependencies } from "./dependencies";

const CACHE_BYTES_LIMIT = 32 * 1024 * 1024;

interface CachedRowMeta {
  createdAt: string;
  hash: string;
  bytes: number;
}

/** Chats kept in memory between operations. */
export class ChatCache {
  readonly cache = new Map<string, { conversation: Conversation; token: string; bytes: number }>();
  private readonly rows = new WeakMap<ChatMessage, CachedRowMeta>();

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
    // The Accords folded into the chat, from its lines, for the phone's list:
    // written on every save, whichever operation brought the lines.
    recordClosedAccords(conversation);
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

  private rowsFor(conversation: Conversation): { rows: SavedMessageRow[]; bytes: number } {
    let bytes = 0;
    const rows = conversation.messages.map((message, index): SavedMessageRow => {
      const cached = this.rows.get(message);
      if (cached) {
        bytes += cached.bytes;
        return { index, id: message.id, createdAt: cached.createdAt, hash: cached.hash };
      }
      const json = JSON.stringify(message);
      const rowBytes = Buffer.byteLength(json);
      const meta: CachedRowMeta = {
        createdAt: message.createdAt,
        hash: createHash("sha1").update(json).digest("hex"),
        bytes: rowBytes
      };
      this.rows.set(message, meta);
      bytes += rowBytes;
      return { index, id: message.id, createdAt: meta.createdAt, json, hash: meta.hash };
    });
    return { rows, bytes };
  }

  private remember(conversation: Conversation, token: string, bytes: number): void {
    this.cache.delete(conversation.id);
    this.cache.set(conversation.id, { conversation, token, bytes });
    let messages = 0;
    let totalBytes = 0;
    for (const cached of this.cache.values()) {
      messages += cached.conversation.messages.length;
      totalBytes += cached.bytes;
    }
    while ((messages > CACHE_MESSAGE_LIMIT || totalBytes > CACHE_BYTES_LIMIT) && this.cache.size > 1) {
      const [oldest] = this.cache.keys();
      const entry = this.cache.get(oldest);
      messages -= entry?.conversation.messages.length ?? 0;
      totalBytes -= entry?.bytes ?? 0;
      this.cache.delete(oldest);
    }
  }
}
