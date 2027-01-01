import { answerText } from "../../shared/decisionCards";
import { askedLocks, lockedChangeAnswer } from "../../shared/lockedChange";
import type { ArtifactDecision, ArtifactLock, ArtifactReadResult, ArtifactResult, AskLockedChangeRequest, PaperEdit } from "../../shared/types";
import type { ArtifactOperations } from "./artifactClient";

const textOf = (value: unknown): string | undefined => (typeof value === "string" ? value : undefined);
const idOf = (value: unknown): string | undefined => textOf(value)?.trim() || undefined;

/** How a question of a paper stands, as a member reads it: with an answer she has picked and not sent, also the one she sent before it. */
export const questionState = ({ answer, sent }: Pick<ArtifactDecision, "answer" | "sent">): Record<string, unknown> => ({
  state: answer ? "decided" : "open",
  ...(answer ? { answer: answer.option ?? answer.words, ...(answer.why ? { why: answer.why } : {}), inHerOwnWords: answer.option === undefined, decidedAt: answer.at } : {}),
  ...(answer?.unsent ? { sent: false, ...(sent ? { sentBefore: answerText(sent) } : {}) } : {})
});

/** What members ask to change in locked text, as they read it. */
export const changesAsked = (locks: readonly ArtifactLock[] | undefined, decisions: Parameters<typeof lockedChangeAnswer>[1]): Record<string, unknown>[] =>
  askedLocks(locks).map((lock) => {
    const { id, from, to, why, by } = lock.asked;
    return { requestId: id, lockedTextId: lock.id, ...(from === undefined ? {} : { oldText: from }), newText: to, ...(why ? { reason: why } : {}), askedBy: by, ...questionState({ answer: lockedChangeAnswer(lock, decisions) }) };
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
  if (args.edits !== undefined) return piecesAsked(artifacts, member, paper, args);
  const [oldText, newText] = [textOf(args.oldText), textOf(args.newText)];
  if (lockId && oldText === undefined) return artifacts.askLockedChange(member, { ...paper, lockId, to: newText, why });
  const asked = await artifacts.askLockedChange(member, { ...paper, lockId: lockId ?? "", piece: { oldText: oldText ?? "", newText: newText as string }, why });
  if (asked.ok) return requestsMade(asked, [{ oldText: oldText ?? "", newText: newText ?? "" }]);
  if (!OLDER_SERVER.test(asked.error.message)) return asked;
  return { ok: false, error: { ...asked.error, message: "The User's server is older than requests about a piece of locked text. Ask about all of it: pass lockedTextId and, as newText, the whole locked text as it would read after the change, without oldText. Once she allows it, make the change yourself with a new version: with this server the app does not." } };
}

/** Several places at once, each a request of its own that she answers by itself. */
async function piecesAsked(
  artifacts: Pick<ArtifactOperations, "askLockedChange">, member: string, paper: Pick<AskLockedChangeRequest, "conversationId" | "artifactId" | "name">, args: Record<string, unknown>
): Promise<ArtifactResult<unknown>> {
  const invalid = (message: string): ArtifactResult<never> => ({ ok: false, error: { code: "invalid_request", message } });
  if (args.oldText !== undefined || args.newText !== undefined || args.lockedTextId !== undefined) return invalid("Pass edits (several places) or oldText and newText (one place), not both.");
  const given = Array.isArray(args.edits) ? args.edits.map((edit) => (edit ?? {}) as Record<string, unknown>) : [];
  if (given.length === 0) return invalid("edits is a list of places, each with oldText (the locked words as they are written) and newText (what comes in their place).");
  const pieces = given.map(({ oldText, newText, reason }) => ({ oldText: oldText as string, newText: newText as string, ...(textOf(reason ?? args.reason) ? { why: textOf(reason ?? args.reason) } : {}) }));
  const asked = await artifacts.askLockedChange(member, { ...paper, lockId: "", pieces });
  if (asked.ok) return requestsMade(asked, pieces);
  return OLDER_SERVER.test(asked.error.message) ? invalid("The User's server is older than several requests in one call: ask about each place with a call of its own.") : asked;
}

/** The requests a call made, by their ids; how the rest of the paper stands, its member knows. */
function requestsMade(asked: ArtifactResult<ArtifactReadResult>, pieces: readonly PaperEdit[]): ArtifactResult<unknown> {
  if (!asked.ok || asked.value.lifecycle !== "published") return asked;
  const { summary, version, locks } = asked.value;
  const open = askedLocks(locks).map(({ asked: one }) => one);
  const isDraft = summary.paper?.status === "draft";
  return { ok: true, value: {
    artifactId: summary.id, ...(isDraft ? { status: "Draft" } : { version: version.version }), versionEventId: version.versionEventId,
    requests: pieces.flatMap(({ oldText, newText }) => open.filter(({ from, to }) => from === oldText && to === newText).slice(-1).map(({ id }) => ({ requestId: id, oldText, newText }))),
    next: "Each place is a card in the paper, and User answers each by itself: do not ask her in the chat too. What she allows, the app writes into the text itself. Go on with the changes that need no permission."
  } };
}
