import type { ChatMessage } from "../../../../shared/types";
import { letsPieceChange } from "../../../../shared/lockedChange";
import type { ChatServerLink } from "../../chatServerOps";
import type { ChatDependencies } from "../dependencies";

const PAPERS_WAIT_MS = 10_000;

/**
 * The User's message lets locked text change: the server makes the change as
 * it takes the message in, and says on its copy of the message what came of
 * it. The member is told that, and finds the new version here: the papers of
 * a message come right after it in the server's order (`seq`).
 */
export async function takeLockedChangeOutcomes(
  conversationId: string, message: ChatMessage, seq: number | undefined, link: Pick<ChatServerLink, "readThrough">, storage: Pick<ChatDependencies["storage"], "conversationMessageById">
): Promise<void> {
  if (seq === undefined || !message.metadata?.comments?.some(letsPieceChange)) return;
  await link.readThrough?.(seq + 1, PAPERS_WAIT_MS);
  const lockedChanges = (await storage.conversationMessageById(conversationId, message.id).catch(() => undefined))?.metadata?.lockedChanges;
  if (lockedChanges) message.metadata = { ...message.metadata, lockedChanges };
}
