import { asksLaterChanges, laterChangesOf } from "../../../shared/laterChanges";
import { ARTIFACT_USER_MEMBER, type LaterChanges, type PaperNews } from "../../../shared/types";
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

/** The version a signature of hers is on, and what she answered in it about later changes. */
export function toSign({ record, head, inForce }: PaperAt): { signed: PaperAt["head"]; later?: LaterChanges } {
  const before = record.paper.head === "draft" ? inForce : undefined;
  const signed = before?.revision ?? head;
  const later = laterChangesOf(signed.content, before?.marks?.decisions ?? record.decisions);
  return { signed, ...(later ? { later } : {}) };
}

/** What these members hear once she has signed it, on any of her devices. */
export function signedNews(at: PaperAt, members: readonly string[]): PaperNews[] {
  const { signed: { version }, later } = toSign(at);
  return members.map((to) => ({ kind: "signed", to, version, ...(later ? { later } : {}) }));
}

/** Whether she has signed a version of it: what she answers about later changes counts from then on. */
export const hasSigned = async (store: Pick<ArtifactStore, "listSignatures">, artifactId: string): Promise<boolean> =>
  (await store.listSignatures(artifactId)).some(({ signer }) => signer === ARTIFACT_USER_MEMBER);

/** What an answer of hers on a task's card starts there: her signature, or a new answer about later changes of a paper she has signed. */
export async function startedOnCard(store: Pick<ArtifactStore, "getById" | "getVersion" | "marksOf" | "listSignatures">, { artifactId, decisionId }: { artifactId: string; decisionId?: string }, signs: boolean): Promise<{ signed?: { later?: LaterChanges }; laterChanged?: LaterChanges }> {
  if (!signs && !asksLaterChanges(decisionId)) return {};
  const record = await store.getById(artifactId);
  const at = record && await paperNow(store, record);
  if (!at) return {};
  if (signs) return { signed: toSign(at).later ? { later: toSign(at).later } : {} };
  const laterChanged = await hasSigned(store, artifactId) ? laterChangesOf(at.head.content, at.record.decisions) : undefined;
  return laterChanged ? { laterChanged } : {};
}
