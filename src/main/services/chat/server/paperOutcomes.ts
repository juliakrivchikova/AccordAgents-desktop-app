import type { ChatMessage } from "../../../../shared/types";
import { isPieceChange, letsPieceChange } from "../../../../shared/lockedChange";
import type { ChatServerLink } from "../../chatServerOps";
import type { ChatDependencies } from "../dependencies";

const PAPERS_WAIT_MS = 10_000;

/**
 * The User's message answers questions of a paper, lets its locked text
 * change, publishes it, or comments on it, which takes down the card that asks
 * her to sign: the server does it as it takes the message in, and says on its
 * copy of the message what came of it (of a change also when an answer before
 * this one had let it through). The member is told that, and finds the new version
 * here: the papers of a message come right after it in the server's order
 * (`seq`).
 */
export async function takePaperOutcomes(
  conversationId: string, message: ChatMessage, seq: number | undefined, link: Pick<ChatServerLink, "readThrough">, storage: Pick<ChatDependencies["storage"], "conversationMessageById">
): Promise<void> {
  const answers = message.metadata?.comments?.filter(isPieceChange) ?? [];
  const publishes = Boolean(message.metadata?.papersSent?.length);
  const isOnPaper = message.metadata?.comments?.some(({ place }) => place.kind === "artifact" || place.kind === "decision");
  if (seq === undefined || (answers.length === 0 && !publishes && !isOnPaper)) return;
  await link.readThrough?.(publishes || answers.some(letsPieceChange) ? seq + 1 : seq, PAPERS_WAIT_MS);
  const { lockedChanges, paperOutcomes, signCardsGone, laterChanges } = (await storage.conversationMessageById(conversationId, message.id).catch(() => undefined))?.metadata ?? {};
  if (!lockedChanges && !paperOutcomes && !signCardsGone && !laterChanges) return;
  message.metadata = { ...message.metadata, ...(lockedChanges ? { lockedChanges } : {}), ...(paperOutcomes ? { paperOutcomes } : {}), ...(signCardsGone ? { signCardsGone } : {}),
    ...(laterChanges ? { laterChanges } : {}) };
}
