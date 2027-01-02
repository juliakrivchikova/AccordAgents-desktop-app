import type { ChatMessage } from "../../../../shared/types";
import { papersAnsweredIn } from "../../../../shared/chatComments";
import { isPieceChange, letsPieceChange } from "../../../../shared/lockedChange";
import type { ChatServerLink } from "../../chatServerOps";
import type { ChatDependencies } from "../dependencies";

const PAPERS_WAIT_MS = 10_000;
/** A server not reached by then is waited for by the turn itself. */
const PAPERS_FIRST_MS = 3_000;
/** What her window takes to read a changed paper and show it. */
const PAPERS_READ_MS = 1_000;

/** The place the papers of her message are read by, the message itself at `seq`. */
const papersRead = ({ metadata }: ChatMessage, seq: number): number =>
  (metadata?.papersSent?.length || metadata?.comments?.some((answer) => isPieceChange(answer) && letsPieceChange(answer)) ? seq + 1 : seq);

/**
 * The User's message answers a change of locked text, or publishes a paper:
 * the server does it as it takes the message in, and says on its copy of the
 * message what came of it (of a change also when an answer before this one
 * had let it through). The member is told that, and finds the new version
 * here: the papers of a message come right after it in the server's order
 * (`seq`).
 */
export async function takePaperOutcomes(
  conversationId: string, message: ChatMessage, seq: number | undefined, link: Pick<ChatServerLink, "readThrough">, storage: Pick<ChatDependencies["storage"], "conversationMessageById">
): Promise<void> {
  if (seq === undefined || !(message.metadata?.papersSent?.length || message.metadata?.comments?.some(isPieceChange))) return;
  await link.readThrough?.(papersRead(message, seq), PAPERS_WAIT_MS);
  const { lockedChanges, paperOutcomes } = (await storage.conversationMessageById(conversationId, message.id).catch(() => undefined))?.metadata ?? {};
  if (lockedChanges || paperOutcomes) message.metadata = { ...message.metadata, ...(lockedChanges ? { lockedChanges } : {}), ...(paperOutcomes ? { paperOutcomes } : {}) };
}

/**
 * What her message changes in papers comes on her screen before its members'
 * turns are got ready: that copies the whole chat, writes its history and the
 * replies' places into it, which holds this process for a second in a long
 * one, and the change would wait behind it.
 */
export class PapersFirst {
  /** By the chat: what she sends meanwhile keeps its place behind. */
  private readonly going = new Map<string, Promise<void>>();

  /**
   * `papers`: until they are on the screen; undefined, none is waited for. A Stop (`signal`) ends the wait.
   * `turn`: until the message may take its place among its members' turns. Where they are at work (`queues`) it waits in
   * their queue from the start, for her next answer to take it along (ChatComments.answerAlone): only what goes before it holds it.
   */
  wait(
    conversationId: string, message: ChatMessage, link: Pick<ChatServerLink, "messageAccepted" | "readThrough"> | undefined, signal: AbortSignal, queues: boolean
  ): { papers?: Promise<unknown>; turn?: Promise<unknown> } {
    const before = this.going.get(conversationId);
    const changes = papersAnsweredIn(message).length > 0 || Boolean(message.metadata?.papersSent?.length);
    const stopped = new Promise<void>((resolve) => { signal.addEventListener("abort", () => resolve(), { once: true }); });
    const held = before && Promise.race([before, stopped]);
    if (!link || message.role !== "user" || !changes) return { papers: held, turn: held };
    const papers = Promise.race([Promise.all([before, shown(conversationId, message, link, signal)]), stopped]).then(() => {
      if (this.going.get(conversationId) === papers) this.going.delete(conversationId);
    });
    if (queues) return { papers, turn: held };
    this.going.set(conversationId, papers);
    return { papers, turn: papers };
  }
}

async function shown(conversationId: string, message: ChatMessage, link: Pick<ChatServerLink, "messageAccepted" | "readThrough">, signal: AbortSignal): Promise<void> {
  const pause = (ms: number): Promise<void> => new Promise((resolve) => { setTimeout(resolve, ms); });
  const read = async (): Promise<void> => {
    const answer = await link.messageAccepted(conversationId, message.id, signal);
    if (answer?.status === "accepted" && await link.readThrough?.(papersRead(message, answer.seq), PAPERS_FIRST_MS)) await pause(PAPERS_READ_MS);
  };
  await Promise.race([read().catch(() => undefined), pause(PAPERS_FIRST_MS)]);
}
