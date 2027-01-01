import { askedLocks, lockedChangeAnswer } from "../../shared/lockedChange";
import type { ArtifactLock, ArtifactResult, AskLockedChangeRequest, DecisionAnswer } from "../../shared/types";
import type { ArtifactOperations } from "./artifactClient";

const textOf = (value: unknown): string | undefined => (typeof value === "string" ? value : undefined);
const idOf = (value: unknown): string | undefined => textOf(value)?.trim() || undefined;

/** How a question of a paper stands, as a member reads it. */
export const questionState = (answer: DecisionAnswer | undefined): Record<string, unknown> => ({
  state: answer ? "decided" : "open", ...(answer ? { answer: answer.option ?? answer.words, ...(answer.why ? { why: answer.why } : {}), inHerOwnWords: answer.option === undefined, decidedAt: answer.at } : {})
});

/** What members ask to change in locked text, as they read it. */
export const changesAsked = (locks: readonly ArtifactLock[] | undefined, decisions: Parameters<typeof lockedChangeAnswer>[1]): Record<string, unknown>[] =>
  askedLocks(locks).map((lock) => {
    const { id, from, to, why, by } = lock.asked;
    return { requestId: id, lockedTextId: lock.id, ...(from === undefined ? {} : { oldText: from }), newText: to, ...(why ? { reason: why } : {}), askedBy: by, ...questionState(lockedChangeAnswer(lock, decisions)) };
  });

/** What a server of before requests about pieces answers to one, with the id of the locked text and without it. */
const OLDER_SERVER = /^Pass newText: the whole locked text|has no locked text with the id/;

/**
 * A member asks the User to let a piece of locked text change, or takes a
 * request back. With a server from before requests about pieces it asks about
 * all of the locked text (`lockedTextId` with the whole new text), and makes
 * the change itself once she allows it.
 */
export async function askedChangeFromTool(
  artifacts: Pick<ArtifactOperations, "read" | "askLockedChange">, member: string, paper: Pick<AskLockedChangeRequest, "conversationId" | "artifactId" | "name">, args: Record<string, unknown>
): Promise<ArtifactResult<unknown>> {
  const [lockId, askedId, why] = [idOf(args.lockedTextId), idOf(args.requestId), textOf(args.reason)];
  if (args.withdraw === true) {
    // An older server knows a request by its locked text alone.
    const read = askedId && !lockId ? await artifacts.read(member, paper) : undefined;
    const locks = read?.ok && read.value.lifecycle === "published" ? read.value.locks : undefined;
    const held = askedLocks(locks).find(({ asked }) => asked.id === askedId)?.id;
    return artifacts.askLockedChange(member, { ...paper, lockId: lockId ?? held ?? "", ...(askedId ? { askedId } : {}), withdraw: true });
  }
  const [oldText, newText] = [textOf(args.oldText), textOf(args.newText)];
  if (lockId && oldText === undefined) return artifacts.askLockedChange(member, { ...paper, lockId, to: newText, why });
  const asked = await artifacts.askLockedChange(member, { ...paper, lockId: lockId ?? "", piece: { oldText: oldText ?? "", newText: newText as string }, why });
  if (asked.ok || !OLDER_SERVER.test(asked.error.message)) return asked;
  return { ok: false, error: { ...asked.error, message: "The User's server is older than requests about a piece of locked text. Ask about all of it: pass lockedTextId and, as newText, the whole locked text as it would read after the change, without oldText. Once she allows it, make the change yourself with a new version: with this server the app does not." } };
}
