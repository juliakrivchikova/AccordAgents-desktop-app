import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { ChatWindowPacket, ConversationOpenResult, ConversationUpdate } from "../../shared/types";

/** The one window the desktop renderer actually holds. Unacknowledged
 * opens and background chats continue to receive standalone updates. */
export class ChatWindowUpdates {
  private sequence = 0;
  private opened?: ConversationOpenResult;
  private acknowledged = false;
  private lastSent = 0;
  private readonly opening = new Map<string, number>();

  begin(id: string): number {
    this.opening.set(id, (this.opening.get(id) ?? 0) + 1);
    return this.sequence;
  }

  end(id: string): void {
    const count = this.opening.get(id) ?? 0;
    if (count > 1) this.opening.set(id, count - 1);
    else { this.opening.delete(id); this.lastUpdate.delete(id); }
  }

  lastUpdate = new Map<string, number>();

  window(result: ConversationOpenResult): ConversationOpenResult {
    const rowHashes = Object.fromEntries(result.conversation.messages.map((message) =>
      [message.id, createHash("sha1").update(JSON.stringify(message)).digest("hex")]));
    this.opened = { ...result, revision: ++this.sequence, rowHashes };
    this.acknowledged = false;
    this.lastSent = this.opened.revision!;
    return this.opened;
  }

  acknowledge(id: string, revision: number): void {
    if (this.opened?.conversation.id === id && this.opened.revision === revision) this.acknowledged = true;
  }

  encode(update: ConversationUpdate): ConversationUpdate | ChatWindowPacket {
    const revision = ++this.sequence;
    if (this.opening.has(update.id)) this.lastUpdate.set(update.id, revision);
    const base = this.opened;
    const previousRevision = this.lastSent;
    if (base?.conversation.id === update.id) this.lastSent = revision;
    const delta = update.messageDelta;
    if (!this.acknowledged || !base?.revision || base.conversation.id !== update.id || !delta?.rowHashes) return { ...update, revision };
    const tailAt = Math.max(0, update.messages.length - delta.tailCount);
    const tail = update.messages.slice(tailAt);
    const messages = [...update.messages.slice(0, tailAt), ...tail.filter((message) => base.rowHashes?.[message.id] !== delta.rowHashes?.[message.id])];
    const metadata = Object.fromEntries(Object.entries(update.metadata).filter(([key, value]) => !isDeepStrictEqual(value, base.conversation.metadata[key])));
    return {
      previousRevision, id: update.id, windowRevision: base.revision, tailIds: tail.map((message) => message.id),
      metadataRemoved: Object.keys(base.conversation.metadata).filter((key) => !Object.hasOwn(update.metadata, key)),
      update: { ...update, revision, metadata, messages }
    };
  }
}
