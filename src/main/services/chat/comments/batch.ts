import { randomUUID } from "node:crypto";
import { artifactAddressee, normalizeArtifactMember } from "../../../../shared/artifacts";
import { decisionKey, isDecisionComment, presentRecipient } from "../../../../shared/chatComments";
import { answersToSend, canTakeBack } from "../../../../shared/paperStatus";
import type { ArtifactSummary, ChatComment, ChatMessage, ChatParticipant } from "../../../../shared/types";
import { userQueueOf } from "../../../../shared/waitingMessages";

/** A paper with answers the User picked and has not sent, as this computer holds it. */
export type AnsweredPaper = Parameters<typeof answersToSend>[0] & Pick<ArtifactSummary, "owner">;

const keyOf = (comment: ChatComment): string => (isDecisionComment(comment) ? decisionKey(comment.place) : comment.id);

/** Her last sends of everything no member has taken yet: another one takes their place, so her members get one message with what she says now. */
export function queuedSends(messages: readonly ChatMessage[]): ChatMessage[] {
  const { queued } = userQueueOf(messages);
  return messages.filter((message) => message.metadata?.sentAll && queued.has(message.id) && canTakeBack(message));
}

/** What one press sends of the chat (of one paper alone with `onlyPaper`): the comments that wait, and the answers she picked. */
export function batchOf(
  waiting: readonly ChatComment[], papers: readonly AnsweredPaper[], members: readonly ChatParticipant[], onlyPaper?: string
): ChatComment[] {
  const isOf = (artifactId: string): boolean => onlyPaper === undefined || artifactId === onlyPaper;
  const named = (handle: string | undefined): string | undefined => handle && members.find((member) => normalizeArtifactMember(member.handle) === handle)?.id;
  const comments = waiting.filter(({ place }) => onlyPaper === undefined || ((place.kind === "artifact" || place.kind === "decision") && isOf(place.artifactId)));
  const answers = papers.filter(({ artifactId }) => isOf(artifactId)).flatMap((paper) =>
    answersToSend(paper, (asker) => presentRecipient(members, named(asker) ?? named(artifactAddressee(paper)))?.id, randomUUID));
  return merged(comments, answers);
}

/** The batch with what a message it takes the place of carried: her last word on each. An answer she took back to what its member knows is none. */
export function withQueued(batch: readonly ChatComment[], queued: readonly ChatMessage[]): ChatComment[] {
  const carried = new Map(queued.flatMap(({ metadata }) => metadata?.comments ?? []).map((comment) => [keyOf(comment), comment]));
  const now = batch.flatMap((comment): ChatComment[] => {
    const before = carried.get(keyOf(comment));
    if (!before || !isDecisionComment(before) || !isDecisionComment(comment)) return [comment];
    // Its member never read the answer that waited.
    const { before: _unread, ...place } = comment.place;
    const known = before.place.before;
    return [{ ...comment, place: { ...place, ...(known === undefined ? {} : { before: known }) } }];
  });
  return merged([...carried.values()], now).filter((comment) => !(isDecisionComment(comment) && comment.place.before === comment.text));
}

function merged(...lists: readonly (readonly ChatComment[])[]): ChatComment[] {
  return [...new Map(lists.flat().map((comment) => [keyOf(comment), comment])).values()];
}
