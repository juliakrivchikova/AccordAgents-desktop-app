import { randomUUID } from "node:crypto";
import { artifactAddressee, normalizeArtifactMember } from "../../../../shared/artifacts";
import { batchKey, decisionKey, lastOfEach, presentRecipient, withoutOldAnswers, withUnread } from "../../../../shared/chatComments";
import { answersToSend, canTakeBack, isAnsweredAlone, withUnreadAnswers } from "../../../../shared/paperStatus";
import type { ArtifactSummary, ChatComment, ChatMessage, ChatParticipant, DecisionComment } from "../../../../shared/types";
import { userQueueOf } from "../../../../shared/waitingMessages";

/** A paper with answers the User picked and has not sent, as this computer holds it. */
export type AnsweredPaper = Parameters<typeof answersToSend>[0] & Pick<ArtifactSummary, "owner">;

/** Her last sends of this batch no member has taken yet: another one takes their place, so her members get one message of it with what she says now. */
export function queuedSends(messages: readonly ChatMessage[], batch: string): ChatMessage[] {
  const { queued } = userQueueOf(messages);
  return messages.filter((message) => message.metadata?.sentAll && queued.has(message.id) && canTakeBack(message) && message.metadata.comments?.some(({ place }) => batchKey(place) === batch));
}

/** Her answers sent alone, from their cards, that this member has not taken yet: the next one takes them along, and it is woken once. One she answered anew since with Send all goes before that, where it stands. */
export function queuedAnswers(messages: readonly ChatMessage[], to: string): ChatMessage[] {
  const { queued } = userQueueOf(messages);
  const alone = new Set(messages.filter((message) => queued.has(message.id) && isAnsweredAlone(message) && message.metadata!.comments!.every((comment) => comment.to === to)));
  const others = messages.filter((message) => !alone.has(message));
  return [...alone].filter(({ metadata }) => withoutOldAnswers(metadata!.comments!, others).length === metadata!.comments!.length);
}

/** What one press sends: the comments of the batch that wait, and the answers she picked in its paper. */
export function batchOf(waiting: readonly ChatComment[], papers: readonly AnsweredPaper[], members: readonly ChatParticipant[], batch: string): ChatComment[] {
  const named = (handle: string | undefined): string | undefined => handle && members.find((member) => normalizeArtifactMember(member.handle) === handle)?.id;
  const comments = waiting.filter(({ place }) => batchKey(place) === batch);
  const answers = papers.filter(({ artifactId }) => artifactId === batch).flatMap((paper) =>
    answersToSend(paper, (asker) => presentRecipient(members, named(asker) ?? named(artifactAddressee(paper)))?.id, randomUUID));
  return lastOfEach(comments, answers);
}

/** Her answer sent alone, as its message has it: `pickedAt` by the paper, whose clock says whether the paper has it. After those in `earlier`, which its member has not read. */
export function answeredAlone(answer: DecisionComment, earlier: readonly ChatMessage[], papers: readonly AnsweredPaper[], members: readonly ChatParticipant[]): ChatComment[] {
  const picked = batchOf([], papers, members, answer.place.artifactId).find(({ place }) => place.kind === "decision" && decisionKey(place) === decisionKey(answer.place));
  const sent = { ...answer, createdAt: new Date().toISOString(), pickedAt: picked?.createdAt ?? answer.createdAt };
  return withUnreadAnswers(earlier.flatMap(({ metadata }) => metadata?.comments ?? []), sent);
}

/** The batch with what the messages it takes the place of carried, but what she answered anew since from a card. `messages`: the chat's. */
export const withQueued = (batch: readonly ChatComment[], queued: readonly ChatMessage[], messages: readonly ChatMessage[]): ChatComment[] =>
  withUnread(batch, withoutOldAnswers(queued.flatMap(({ metadata }) => metadata?.comments ?? []), messages));
