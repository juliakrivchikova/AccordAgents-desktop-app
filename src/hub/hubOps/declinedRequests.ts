import { inDraft, type PaperAt, withLocks } from "../../main/services/artifacts/paperMoves";
import { pieceOfLock, withoutAsks } from "../../shared/askedPiece";
import { answerOf } from "../../shared/decisionCards";
import { askedDecisions, askedLockOf, type AskedLock, madeChangeAnswer } from "../../shared/lockedChange";
import type { ArtifactDecision, ArtifactLock, ChatMessage, DecisionComment, DeclinedRequest, LockedPieceAsked } from "../../shared/types";

/** A request she declines, as it stands now: her message keeps it, for the next version of the paper has it no more. */
export const declinedRequest = ({ id: lockId, asks = [], asked }: AskedLock): DeclinedRequest => ({ lockId, asked, index: Math.max(0, asks.findIndex(({ id }) => id === asked.id)) });

/** Those a message declines again (the next Send all takes in what its member has not read), as the messages before it kept them. */
export const declinedBefore = (messages: readonly ChatMessage[], answers: readonly DecisionComment[]): Record<string, DeclinedRequest> => Object.fromEntries(answers.flatMap(({ id }) => {
  const kept = messages.find(({ metadata }) => metadata?.declinedRequests?.[id])?.metadata!.declinedRequests![id];
  return kept ? [[id, kept]] : [];
}));

/** The locks with a request that is gone asked again, in its old place among the others; nothing where its words are not there any more, or something else is asked about them since. */
function askedAgain(content: string, locks: readonly ArtifactLock[], { lockId, asked, index }: DeclinedRequest): ArtifactLock[] | undefined {
  if (asked.from === undefined) {
    const whole = locks.find(({ id }) => id === lockId);
    return whole && !whole.asked && !whole.asks?.length ? locks.map((one) => (one === whole ? { ...whole, asked } : one)) : undefined;
  }
  const found = pieceOfLock(content, locks, { oldText: asked.from, newText: asked.to });
  if ("problem" in found || found.lock.asked || found.others.length < (found.lock.asks?.length ?? 0)) return undefined;
  const { lock, passage, others } = found;
  const ask: LockedPieceAsked = { ...asked, from: asked.from, passage };
  return locks.map((one) => (one === lock ? { ...withoutAsks(one), asks: [...others.slice(0, index), ask, ...others.slice(index)] } : one));
}

/** The paper with the requests asked again that `answers` declined and it has no more, each declined still and not sent: her message with them left the queue. `at` itself when there is none. */
export function withRequestsBack(at: PaperAt, answers: readonly DecisionComment[], kept: Record<string, DeclinedRequest>, now: string): PaperAt {
  const { content } = at.head;
  const back: ArtifactDecision[] = [];
  const declined = answers.flatMap((answer) => (kept[answer.id] ? [{ answer, request: kept[answer.id]! }] : [])).sort((one, other) => one.request.index - other.request.index);
  const locks = declined.reduce<readonly ArtifactLock[]>((before, { answer, request }) => {
    // One she let through since, on a card of a task, is done.
    const next = askedLockOf(before, answer.place) || madeChangeAnswer(before, answer.place) ? undefined : askedAgain(content, before, request);
    if (next) back.push({ id: answer.place.decisionId, question: answer.place.question, answer: { ...answerOf(answer, ""), unsent: true } });
    return next ?? before;
  }, at.record.locks ?? []);
  if (back.length === 0) return at;
  const draft = inDraft(at, declined[0]!.request.asked.by, now);
  return withLocks(draft, locks, askedDecisions(content, locks, [...draft.record.decisions ?? [], ...back]));
}
