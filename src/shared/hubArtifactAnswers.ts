import type { HubArtifactRevision, HubArtifactState } from "./hubOps";

/** What the server answers a device that reads documents. */

export interface HubArtifactsResponse {
  artifacts: HubArtifactState[];
  head: number;
}

/** `artifact` is absent when the server has no such document (deleted with
 *  its chat): a device drops its copy only on this answer, never on a
 *  request that failed (a server without this route answers 404). */
export interface HubArtifactResponse {
  artifact?: HubArtifactState;
  /** The User's comments on it that no member has taken off; none on a server of before 2027-01. */
  openComments?: number;
  head: number;
}

/** `revision` is absent when the server has no such revision. */
export interface HubArtifactRevisionResponse {
  revision?: HubArtifactRevision;
}
