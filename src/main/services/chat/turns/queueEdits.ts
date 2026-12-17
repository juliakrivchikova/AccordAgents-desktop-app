import type { ChatMessage, EditQueuedMessageRequest, EditQueuedMessageResult } from "../../../../shared/types";
import { userQueueOf, waitingMessages } from "../../../../shared/waitingMessages";
import { chatParticipants } from "../members/identity";
import type { ChatModules } from "../modules";

/** How long a message stays held for an edit nobody ends (a window closed
 *  mid-edit): then it goes as it was. */
const EDIT_HOLD_MS = 10 * 60_000;

interface Hold {
  release: () => void;
  released: Promise<void>;
  timer: ReturnType<typeof setTimeout>;
}

/**
 * Her queued message being edited (the queue's pencil; the User, 2026-12-18:
 * while she edits it, it cannot go, nor can what was sent after it, and the
 * order never changes). Its run keeps its member's place and waits there
 * (waitWhileHeld), so every later turn of that member waits behind it; Save
 * puts the new text in the message, then the member takes it as it would
 * have. Only a message waiting in this app's own queue for members running
 * here can be held: one already handed to a Claude Code member's live CLI or
 * to a member on another device is not (its × still takes it back).
 */
export class QueueEdits {
  private readonly holds = new Map<string, Hold>();

  constructor(private readonly chat: Pick<ChatModules, "host" | "store" | "turnQueue">) {}

  async edit(request: EditQueuedMessageRequest): Promise<EditQueuedMessageResult> {
    const key = `${request.conversationId}:${request.messageId}`;
    if (request.action === "cancel") {
      this.release(key);
      return { ok: true };
    }
    const conversation = await this.chat.store.requireChat(request.conversationId);
    let result: EditQueuedMessageResult = { ok: false, reason: request.action === "hold" ? "This message was already taken." : "It was already taken as it was: your edit stays in the composer." };
    await this.chat.store.withChatMutation(conversation, async () => {
      const message = conversation.messages.find((item) => item.id === request.messageId);
      if (!message || message.role !== "user" || !userQueueOf(conversation.messages).queued.has(message.id)) return;
      if (request.action === "hold") {
        const refused = this.refusal(conversation.messages, message, chatParticipants(conversation));
        if (refused) {
          result = { ok: false, reason: refused };
          return;
        }
        this.hold(key);
        result = { ok: true, content: message.content };
        return;
      }
      if (!this.holds.has(key)) return;
      const content = request.content?.trim();
      if (content && content !== message.content) {
        message.content = content;
        message.metadata = { ...message.metadata, editedAt: new Date().toISOString() };
        conversation.updatedAt = new Date().toISOString();
        this.chat.store.queueSnapshot(conversation);
      }
      result = { ok: true };
    });
    if (request.action === "save") this.release(key);
    return result;
  }

  /** A run waits here while its message is held for an edit; then it goes
   *  with the text she saved. */
  async waitWhileHeld(conversationId: string, trigger: ChatMessage, signal: AbortSignal): Promise<void> {
    const hold = this.holds.get(`${conversationId}:${trigger.id}`);
    if (!hold) return;
    await new Promise<void>((resolve) => {
      signal.addEventListener("abort", () => resolve(), { once: true });
      void hold.released.then(resolve);
    });
    if (signal.aborted) return;
    const conversation = await this.chat.store.requireChat(conversationId).catch(() => undefined);
    const saved = conversation?.messages.find((item) => item.id === trigger.id)?.content;
    if (saved) trigger.content = saved;
  }

  private refusal(messages: readonly ChatMessage[], message: ChatMessage, members: ReturnType<typeof chatParticipants>): string | undefined {
    for (const member of members) {
      const waiting = waitingMessages(messages, member.id).get(message.id);
      if (!waiting) continue;
      if (!this.chat.host.runsHere(member) || !this.chat.turnQueue.waitsForPlace(waiting.runId)) {
        return "It is already with the agent, in its own queue: remove it from the queue and send it again instead.";
      }
    }
    return undefined;
  }

  /** Held again (a second window): the same hold, its time counted anew; letting it go here would let the run go with the old text. */
  private hold(key: string): void {
    const held = this.holds.get(key);
    if (held) clearTimeout(held.timer);
    let release = (): void => undefined;
    const released = held?.released ?? new Promise<void>((resolve) => { release = resolve; });
    const timer = setTimeout(() => this.release(key), EDIT_HOLD_MS);
    timer.unref?.();
    this.holds.set(key, { release: held?.release ?? release, released, timer });
  }

  private release(key: string): void {
    const hold = this.holds.get(key);
    if (!hold) return;
    this.holds.delete(key);
    clearTimeout(hold.timer);
    hold.release();
  }
}
