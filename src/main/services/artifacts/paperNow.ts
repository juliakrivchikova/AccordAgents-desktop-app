import type { ArtifactRecord, ArtifactStore } from "../artifactStore";
import { paperAt, type PaperAt, versionInForce } from "./paperMoves";

/** A paper as its next change finds it, with the version in force beside its Draft. */
export async function paperNow(store: Pick<ArtifactStore, "getVersion" | "marksOf">, record: ArtifactRecord): Promise<PaperAt | undefined> {
  const head = await store.getVersion(record.id, record.headVersion);
  if (!head) return undefined;
  const inForce = versionInForce(record);
  const before = inForce > 0 && inForce < record.headVersion ? await store.getVersion(record.id, inForce) : undefined;
  const marks = before && await store.marksOf(before.versionEventId);
  return paperAt(record, head, before && { revision: before, ...(marks ? { marks } : {}) });
}
