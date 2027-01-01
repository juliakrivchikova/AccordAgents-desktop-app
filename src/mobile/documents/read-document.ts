import { artifactReading, type ArtifactReading } from "../../shared/artifactReading";
import type { HubArtifactRevision, HubArtifactState } from "../../shared/hubOps";
import { AnswerError } from "../protocol/failures";
import type { Server } from "../protocol/server";

/** A document as the server has it. No `content`: its drafts are being collected. */
export interface FoundDocument {
  state: HubArtifactState;
  reading: ArtifactReading;
  content?: string;
  /** When it was asked for, by this phone's clock: what she sent since is not in it. */
  readAt: string;
}

/** `held`: what is on screen. A version never changes, so its text is not asked for again. */
export const readDocument = async (server: Pick<Server, "artifact" | "artifactRevision">, documentId: string, held?: FoundDocument | "gone"): Promise<FoundDocument | "gone"> => {
  const readAt = new Date().toISOString();
  const { artifact: state } = await server.artifact(documentId);
  if (!state) return "gone";
  const reading = artifactReading(state);
  if (reading.head) {
    const { versionEventId } = reading.head;
    const isHeld = held && held !== "gone" && held.reading.head?.versionEventId === versionEventId;
    return { state, reading, readAt, content: isHeld ? held.content : (await readRevision(server, documentId, versionEventId)).content };
  }
  if (state.record.lifecycle !== "collecting_drafts") throw new AnswerError("Your server does not have its current version yet.");
  return { state, reading, readAt };
};

/** One version, with what stood with it when it was published, where the server kept that. */
export const readRevision = async (server: Pick<Server, "artifactRevision">, documentId: string, versionEventId: string): Promise<HubArtifactRevision> => {
  const { revision } = await server.artifactRevision(documentId, versionEventId);
  if (!revision) throw new AnswerError("Your server does not have this version.");
  return revision;
};
