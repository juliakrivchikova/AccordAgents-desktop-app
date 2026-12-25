import assert from "node:assert/strict";
import test from "node:test";
import { artifactReading } from "./artifactReading";
import type { HubArtifactState } from "./hubOps";

const signature = (signer: string, version = "v2", contentHash = "h2") => ({ signer, versionEventId: version, contentHash, signedAt: "" });
const signedBy = (...signatures: HubArtifactState["signatures"]) => {
  const { status, signers } = artifactReading({
    record: { name: "Plan", lifecycle: "published", headVersion: 2, requiredSigners: ["taylor", "drew"], requiredDraftAuthors: [] },
    revisions: [{ versionEventId: "v1", contentHash: "h1", author: "taylor" }, { versionEventId: "v2", contentHash: "h2", author: "taylor" }],
    projection: [{ version: 1, versionEventId: "v1" }, { version: 2, versionEventId: "v2" }], signatures, drafts: [], sources: []
  } as unknown as HubArtifactState);
  return [status, signers.filter(({ signed }) => signed).map(({ handle }) => handle)];
};

test("a document names who has signed the version it shows, not an earlier one or other words", () => {
  assert.deepEqual(signedBy(signature("taylor", "v1", "h1"), signature("drew", "v2", "h1")), ["v2 by @taylor · 0/2 signed", []]);
  assert.deepEqual(signedBy(signature("drew")), ["v2 by @taylor · 1/2 signed", ["drew"]]);
});
