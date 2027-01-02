import type { HubArtifactRevision, HubArtifactState, HubPaperUpdate } from "../../shared/hubOps";
import { withJsonDelta } from "../../shared/jsonDelta";
import type { VersionMarks } from "../../shared/types";
import { artifactContentHash } from "./artifactRevisions";
import type { ArtifactStore } from "./artifactStore";
import { marksHashOf } from "./artifactStore/paperMoveSql";
import { sha256Hex } from "./hubAuth";

/** A paper as it travels: what two copies hold is the same when this text is. */
export const asSent = (state: HubArtifactState): HubArtifactState => JSON.parse(JSON.stringify(state)) as HubArtifactState;
export const paperPrint = (state: HubArtifactState): string => sha256Hex(JSON.stringify(state)).slice(0, 32);

/** What a version that stops being the current one keeps of the paper (VersionMarks), as the paper has it now. */
export const marksNow = ({ record: { paper, decisions, files } }: HubArtifactState): VersionMarks =>
  ({ ...(paper?.published ? { published: paper.published } : {}), ...(decisions ? { decisions } : {}), ...(files ? { files } : {}) });

export interface UpdatedPaper {
  state: HubArtifactState;
  /** The revisions this copy did not have, by their ids. */
  bodies: Map<string, HubArtifactRevision>;
}

/**
 * The paper the server's word of a change makes of this device's copy. "held":
 * the copy is that already. Undefined: the word is of another copy than this
 * one (a change was missed, a copy of a newer paper), so the paper is read whole.
 */
export async function updatedPaper(
  store: Pick<ArtifactStore, "serverState" | "revisionWithContent">, { artifactId, from, to, state: change, bodies: changed }: HubPaperUpdate
): Promise<UpdatedPaper | "held" | undefined> {
  const held = await store.serverState(artifactId);
  const own = held && asSent(held);
  const print = own && paperPrint(own);
  if (print === to) return "held";
  if (from !== undefined && from !== print) return undefined;
  const state = withJsonDelta(from === undefined ? {} : own, change) as HubArtifactState;
  if (paperPrint(state) !== to || (own && own.record.updatedAt > state.record.updatedAt)) return undefined;
  const bodies = new Map<string, HubArtifactRevision>();
  for (const { versionEventId, of, content, marks } of changed) {
    const meta = state.revisions.find((revision) => revision.versionEventId === versionEventId);
    const base = of === undefined ? "" : (bodies.get(of) ?? await store.revisionWithContent(artifactId, of))?.content;
    if (!meta || base === undefined) return undefined;
    const revision = { ...meta, content: withJsonDelta(base, content) as string, ...(marks === undefined ? {} : { marks: withJsonDelta(own ? marksNow(own) : {}, marks) as VersionMarks }) };
    if (artifactContentHash(revision.content) !== meta.contentHash || (revision.marks && marksHashOf(revision.marks)) !== meta.marksHash) return undefined;
    bodies.set(versionEventId, revision);
  }
  return { state, bodies };
}
