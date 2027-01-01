import { randomUUID } from "node:crypto";
import { artifactAddressee, normalizeArtifactMember } from "../../../../shared/artifacts";
import { lastOfEach, presentRecipient, withUnread } from "../../../../shared/chatComments";
import { answersToSend, canTakeBack } from "../../../../shared/paperStatus";
import type { ArtifactSummary, ChatComment, ChatMessage, ChatParticipant } from "../../../../shared/types";
import { userQueueOf } from "../../../../shared/waitingMessages";

/** A paper with answers the User picked and has not sent, as this computer holds it. */
export type AnsweredPaper = Parameters<typeof answersToSend>[0] & Pick<ArtifactSummary, "owner">;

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
  return lastOfEach(comments, answers);
}

/** The batch with what the messages it takes the place of carried. */
export const withQueued = (batch: readonly ChatComment[], queued: readonly ChatMessage[]): ChatComment[] =>
  withUnread(batch, queued.flatMap(({ metadata }) => metadata?.comments ?? []));
