import type { ChatMessage } from "../../../../shared/types";
import { isPieceChange, letsPieceChange } from "../../../../shared/lockedChange";
import type { ChatServerLink } from "../../chatServerOps";
import type { ChatDependencies } from "../dependencies";

const PAPERS_WAIT_MS = 10_000;

/**
 * The User's message answers a change of locked text: the server makes one
 * she lets through as it takes the message in, and says on its copy of the
 * message what came of it, also when an answer before this one had let it
 * through. The member is told that, and finds the new version here: the
 * papers of a message come right after it in the server's order (`seq`).
 */
export async function takeLockedChangeOutcomes(
  conversationId: string, message: ChatMessage, seq: number | undefined, link: Pick<ChatServerLink, "readThrough">, storage: Pick<ChatDependencies["storage"], "conversationMessageById">
): Promise<void> {
  const answers = message.metadata?.comments?.filter(isPieceChange) ?? [];
  if (seq === undefined || answers.length === 0) return;
  await link.readThrough?.(answers.some(letsPieceChange) ? seq + 1 : seq, PAPERS_WAIT_MS);
  const lockedChanges = (await storage.conversationMessageById(conversationId, message.id).catch(() => undefined))?.metadata?.lockedChanges;
  if (lockedChanges) message.metadata = { ...message.metadata, lockedChanges };
}
