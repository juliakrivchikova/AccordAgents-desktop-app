import { artifactReading, type ArtifactReading } from "../../shared/artifactReading";
import type { HubArtifactRecord, HubArtifactRevision, HubArtifactState } from "../../shared/hubOps";
import { AnswerError } from "../protocol/failures";
import type { Server } from "../protocol/server";

/** One text of a document, and what stands with it: her answers, its files and what is locked in it. */
export interface PaperText {
  version: number;
  content?: string;
  marks: Pick<HubArtifactRecord, "decisions" | "files" | "locks">;
}

/** A document as the server has it, with the text of it that is on screen: the newest, unless she stays on an earlier version (opened-text.ts). No `content`: its drafts are being collected. */
export interface FoundDocument extends PaperText {
  state: HubArtifactState;
  /** Of that text. */
  reading: ArtifactReading;
  /** Her comments on it that no member has taken off: how far she is with it says so (paperProgress). */
  openComments?: number;
  /** When it was asked for, by this phone's clock: what she sent since is not in it. */
  readAt: string;
  /** The version in force beside a Draft, when it came out while she had the document open. */
  inForce?: PaperText;
}

type Revisions = Pick<Server, "artifactRevision">;

/** The newest text. `held`: what was read before. A version never changes, so its text is not asked for again. */
export const readDocument = async (server: Revisions & Pick<Server, "artifact">, documentId: string, held?: FoundDocument | "gone"): Promise<FoundDocument | "gone"> => {
  const readAt = new Date().toISOString();
  const { artifact: state, openComments } = await server.artifact(documentId);
  if (!state) return "gone";
  const { headVersion: version, lifecycle, decisions, files, locks } = state.record;
  const found = { state, reading: artifactReading(state), openComments, readAt, version, marks: { decisions, files, locks } };
  const { head } = found.reading;
  if (!head) {
    if (lifecycle !== "collecting_drafts") throw new AnswerError("Your server does not have its current version yet.");
    return found;
  }
  const before = held === "gone" ? undefined : held;
  const [content, inForce] = await Promise.all([
    before?.reading.head?.versionEventId === head.versionEventId ? before.content : readRevision(server, documentId, head.versionEventId).then((revision) => revision.content),
    readInForce(server, documentId, found.reading, before)
  ]);
  return { ...found, content, inForce };
};

const readInForce = async (server: Revisions, documentId: string, { paper }: ArtifactReading, held: FoundDocument | undefined): Promise<PaperText | undefined> => {
  if (!held || !paper?.inForce || paper.status !== "draft") return undefined;
  const { version, versionEventId } = paper.inForce;
  const { head, paper: before } = held.reading;
  // While it was a Draft itself, its answers were not the ones it is published with.
  if (before?.status !== "draft" && head?.versionEventId === versionEventId) return { version, content: held.content, marks: held.marks };
  if (before?.inForce && before.inForce.version >= version) return held.inForce;
  const { content, marks = {} } = await readRevision(server, documentId, versionEventId);
  return { version, content, marks };
};

/** One version, with what stood with it when it was published, where the server kept that. */
export const readRevision = async (server: Revisions, documentId: string, versionEventId: string): Promise<HubArtifactRevision> => {
  const { revision } = await server.artifactRevision(documentId, versionEventId);
  if (!revision) throw new AnswerError("Your server does not have this version.");
  return revision;
};
