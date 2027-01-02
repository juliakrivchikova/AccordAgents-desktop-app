import { randomUUID } from "node:crypto";
import type { ArtifactStore } from "../../main/services/artifactStore";
import { artifactRevision } from "../../main/services/artifactRevisions";
import { type PaperAt, withState } from "../../main/services/artifacts/paperMoves";
import { validateContent } from "../../main/services/artifacts/validation";
import { withPieceMade } from "../../shared/askedPiece";
import { allowedWordings } from "../../shared/lockedChange";
import { locksIn } from "../../shared/lockedText";

/**
 * A member's change of the Draft that waits for the User, once she applied
 * changes of locked text beside it: the same change on top of the new text, so
 * it waits on (the User, 2027-01-02). None where a change she applied touches
 * what it changes: then it is overtaken, as by any text of hers. `before`: the
 * paper as the change was made on it; `made`: the requests, by id, in the
 * order their changes were made in `next`.
 */
export async function withChangeOnTop(store: Pick<ArtifactStore, "getRevision">, before: PaperAt, next: PaperAt, made: readonly string[]): Promise<PaperAt | undefined> {
  const { record: { id, paper: { change }, locks: known = [], decisions }, head } = before;
  const text = change && await store.getRevision(id, change.to);
  if (!text) return undefined;
  let content = text.content;
  let locks = locksIn(head.content, known, content, allowedWordings(known, decisions)).kept;
  for (const askedId of made) {
    const changed = withPieceMade(content, locks, askedId, { version: next.record.headVersion, at: next.head.createdAt, messageId: "" });
    if (!changed) return undefined;
    ({ content, locks } = changed);
  }
  if (validateContent(content)) return undefined;
  const { author, note, createdAt } = text;
  const to = artifactRevision({
    artifactId: id, version: next.record.headVersion, versionEventId: randomUUID(), baseVersionEventId: next.head.versionEventId, content, author, note, createdAt, draft: true
  });
  return { ...withState(next, { change: { ...change, from: next.head.versionEventId, to: to.versionEventId } }), revisions: [...next.revisions, to] };
}
