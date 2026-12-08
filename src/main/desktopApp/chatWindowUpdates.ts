import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { ChatMessage, ChatWindowPacket, Conversation, ConversationOpenResult, ConversationUpdate } from "../../shared/types";

interface Base {
  windowRevision: number;
  lastSent: number;
  metadata: Conversation["metadata"];
  hashes: Record<string, string>;
}

interface Pending {
  update: ConversationUpdate;
  changed: Map<string, ChatMessage>;
  removed: Set<string>;
  send: (packet: ConversationUpdate | ChatWindowPacket) => void;
}

/** Baselines describe only what was emitted. Mutations may arrive between a window read and its acknowledgement. */
export class ChatWindowUpdates {
  private sequence = 0;
  private selected?: { id: string; revision: number; ready: boolean };
  private readonly bases = new Map<string, Base>();
  private readonly opening = new Map<string, number>();
  readonly lastUpdate = new Map<string, number>();
  private readonly pending = new Map<string, Pending>();
  private readonly holds = new Map<string, number>();
  private timer?: ReturnType<typeof setTimeout>;

  /** A held read keeps the chat's updates that come meanwhile until its
   *  window is made: they go after it, on top of a window they may postdate. */
  begin(id: string, hold = false): number {
    this.flush(id);
    this.opening.set(id, (this.opening.get(id) ?? 0) + 1);
    if (hold) this.holds.set(id, (this.holds.get(id) ?? 0) + 1);
    return this.sequence;
  }
  end(id: string, hold = false): void {
    const count = this.opening.get(id) ?? 0;
    if (count > 1) this.opening.set(id, count - 1);
    else { this.opening.delete(id); this.lastUpdate.delete(id); }
    if (!hold) return;
    const held = this.holds.get(id) ?? 0;
    if (held > 1) this.holds.set(id, held - 1);
    else { this.holds.delete(id); this.flush(id); }
  }

  window(result: ConversationOpenResult): ConversationOpenResult {
    const { conversation } = result;
    const held = this.holds.has(conversation.id);
    if (!held) this.flush(conversation.id);
    const rowHashes = Object.fromEntries(conversation.messages.map(message =>
      [message.id, createHash("sha1").update(JSON.stringify(message)).digest("hex")]));
    const revision = ++this.sequence;
    this.selected = { id: conversation.id, revision, ready: false };
    this.remember(conversation.id, { windowRevision: revision, lastSent: revision, metadata: structuredClone(conversation.metadata), hashes: rowHashes });
    // Updates held during the read get revisions above the window, so the
    // renderer applies them on top of it as early updates.
    if (held) this.flush(conversation.id, true);
    return { ...result, revision, rowHashes };
  }

  acknowledge(id: string, revision: number): void {
    if (this.selected?.id === id && this.selected.revision === revision) this.selected.ready = true;
  }

  sentRevision(id: string): number | undefined { return this.bases.get(id)?.lastSent; }
  forget(id: string, revision: number | undefined): void {
    if (this.sentRevision(id) === revision) this.bases.delete(id);
  }

  private remember(id: string, base: Base): void {
    this.bases.delete(id);
    this.bases.set(id, base);
    if (this.bases.size > 32) this.bases.delete(this.bases.keys().next().value!);
  }

  queue(snapshot: Conversation, update: ConversationUpdate, send: Pending["send"]): void {
    if (this.opening.has(update.id)) this.lastUpdate.set(update.id, ++this.sequence);
    const old = this.pending.get(update.id);
    const delta = update.messageDelta;
    const merged = old ?? { update, changed: new Map<string, ChatMessage>(), removed: new Set<string>(), send };
    merged.update = old && (!old.update.messageDelta || !delta?.changedIds) ? snapshot : update;
    if (merged.update.messageDelta) {
      for (const id of delta!.removedIds) { merged.changed.delete(id); merged.removed.add(id); }
      const changed = new Set(delta!.changedIds ?? update.messages.map(row => row.id));
      for (const row of update.messages) if (changed.has(row.id)) { merged.changed.set(row.id, row); merged.removed.delete(row.id); }
    }
    this.pending.set(update.id, merged);
    if (!this.timer) {
      this.timer = setTimeout(() => {
        this.timer = undefined;
        for (const id of this.pending.keys()) this.flush(id);
      }, 16);
      this.timer.unref();
    }
  }

  flush(id: string, force = false): void {
    const batch = this.pending.get(id);
    if (!batch || (!force && this.holds.has(id))) return;
    this.pending.delete(id);
    const { update, changed, removed } = batch;
    const delta = update.messageDelta;
    if (!delta) { batch.send(this.encode(update)); return; }
    const tail = update.messages.slice(update.messages.length - delta.tailCount);
    const tailIds = new Set(tail.map(row => row.id));
    const older = [...changed.values()].filter(row => !tailIds.has(row.id));
    batch.send(this.encode({ ...update, messages: [...older, ...tail], messageDelta: {
      ...delta, changedIds: [...changed.keys()], removedIds: [...removed]
    } }));
  }

  encode(update: ConversationUpdate): ConversationUpdate | ChatWindowPacket {
    const revision = ++this.sequence;
    if (this.opening.has(update.id)) this.lastUpdate.set(update.id, revision);
    const base = this.bases.get(update.id);
    const delta = update.messageDelta;
    const windowRevision = this.selected?.id === update.id ? this.selected.revision : 0;
    const tail = delta ? update.messages.slice(update.messages.length - delta.tailCount) : update.messages.slice(-80);
    const hashes = Object.fromEntries(tail.map(row =>
      [row.id, delta?.rowHashes?.[row.id] ?? createHash("sha1").update(JSON.stringify(row)).digest("hex")]));
    this.remember(update.id, { windowRevision, lastSent: revision, hashes, metadata: update.metadata });
    if (!base || base.windowRevision !== windowRevision || !delta || (windowRevision && !this.selected?.ready)) return { ...update, revision };
    const messages = [...update.messages.slice(0, update.messages.length - tail.length), ...tail.filter(row => base.hashes[row.id] !== hashes[row.id])];
    const metadata = Object.fromEntries(Object.entries(update.metadata).filter(([key, value]) => !isDeepStrictEqual(value, base.metadata[key])));
    const { changedIds: _changed, ...descriptor } = delta;
    return {
      previousRevision: base.lastSent, id: update.id, windowRevision, tailIds: tail.map(row => row.id),
      metadataRemoved: Object.keys(base.metadata).filter(key => !Object.hasOwn(update.metadata, key)),
      update: { ...update, revision, metadata, messages, messageDelta: { ...descriptor,
        rowHashes: Object.fromEntries(messages.map(row => [row.id, delta.rowHashes?.[row.id] ?? createHash("sha1").update(JSON.stringify(row)).digest("hex")])) } }
    };
  }
}
