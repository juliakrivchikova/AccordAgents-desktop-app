import type { TaskCardsAsked, TaskResult } from "../../shared/tasks";

/** Between two chats the server asks: their main sessions do not all start at once. */
const NEXT_CHAT_MS = 30_000;
/** A server that did not answer, or one not updated yet, is told again. */
const AGAIN_MS = 10 * 60_000;

/**
 * Tells the User's server that this device's members have app_tasks_block
 * (shared/taskCards.ts). Once per device it then asks the main sessions here
 * about their tasks blocked from before without a card, one chat per call.
 * Ends when the server has no chat left to ask, or the link went away.
 */
export async function announceTaskCards(ready: () => Promise<TaskResult<TaskCardsAsked>>, linked: () => boolean, log: (event: string, payload: Record<string, unknown>) => void): Promise<void> {
  while (linked()) {
    const result = await ready();
    if (result.ok && (result.value.asked || result.value.left)) log("server.tasks.cards-asked", { ...result.value });
    if (result.ok && !result.value.left) return;
    await new Promise<void>((resolve) => { setTimeout(resolve, result.ok ? NEXT_CHAT_MS : AGAIN_MS).unref?.(); });
  }
}
