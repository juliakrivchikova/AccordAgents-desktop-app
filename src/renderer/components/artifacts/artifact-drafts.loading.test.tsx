import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import type { ArtifactDraftView, ArtifactResult } from "../../../shared/types";
import { artifactSummaryStatusLabel } from "../../../shared/artifacts";
import { loadArtifactDetail } from "./artifact-detail-loader";
import { NOW, collectingDetail, artifactSwitch, publishedDetail, publishedDraft, deferred } from "./artifact-drafts.test-helpers";

test("collecting detail does not render every draft body at once", () => {
  const inboxSource = readFileSync(resolve("src/renderer/components/artifacts/draft-inbox.tsx"), "utf8");
  assert.match(inboxSource, /selectedDraft/);
  assert.doesNotMatch(inboxSource, /drafts\.map/);
  assert.doesNotMatch(inboxSource, /ArtifactDraftArchive|PublicationPreflight/);
});

test("published details distinguish draft-list failure from an ordinary artifact", () => {
  const detailSource = readFileSync(resolve("src/renderer/components/artifacts/artifact-detail.tsx"), "utf8");
  const loaderSource = readFileSync(resolve("src/renderer/components/artifacts/artifact-detail-loader.ts"), "utf8");
  assert.match(detailSource, /props\.draftError[\s\S]*Drafts could not be loaded/);
  assert.match(detailSource, /selectedDraft[\s\S]*testId="artifact-draft-content"/);
  assert.doesNotMatch(detailSource, /No drafts were collected/);
  assert.match(loaderSource, /requiredDraftCount[\s\S]*submittedDraftCount[\s\S]*avoid an irrelevant draft-list IPC call/);
});

test("newer revisions still load the initial draft archive", async () => {
  const detail = publishedDetail("artifact-a", "Artifact A", "VERSION FIVE", false);
  detail.summary.headVersion = 5;
  detail.summary.requiredDraftCount = 2;
  detail.summary.submittedDraftCount = 2;
  detail.version.version = 5;
  detail.history = [
    { version: 1, versionEventId: "fixture-version-1", contentHash: "1".repeat(64), author: "owner", createdAt: NOW, signatures: [] },
    { version: 5, versionEventId: "fixture-version-5", contentHash: "5".repeat(64), author: "owner", createdAt: NOW, signatures: [] }
  ];
  let archiveReads = 0;
  let drafts: ArtifactDraftView[] = [];
  await loadArtifactDetail({
    bridge: {
      readArtifact: async () => ({ ok: true, value: detail }),
      listArtifactDrafts: async () => {
        archiveReads += 1;
        return { ok: true, value: [publishedDraft()] };
      }
    },
    conversationId: "chat-1",
    artifactId: detail.summary.id,
    isCurrent: () => true,
    callbacks: {
      onReadError: () => undefined,
      onDetail: () => undefined,
      onDrafts: (nextDrafts) => { drafts = nextDrafts; }
    }
  });
  assert.equal(archiveReads, 1);
  assert.equal(drafts[0]?.id, "draft-a");
});

test("artifact status labels never describe collecting artifacts as v0", () => {
  const collecting = collectingDetail().summary;
  assert.equal(artifactSummaryStatusLabel(collecting), "Collecting drafts · 2/2 submitted");
  assert.doesNotMatch(artifactSummaryStatusLabel(collecting), /v0|no signers/i);
  assert.equal(artifactSummaryStatusLabel({ ...collecting, lifecycle: "published", headVersion: 1 }), "v1 · no signers required");
});

test("latest artifact selection ignores a late draft-archive success", async () => {
  const pending = deferred<ArtifactResult<ArtifactDraftView[]>>();
  const { state, firstLoad, select } = await artifactSwitch(pending.promise);
  await select("artifact-b");
  pending.resolve({ ok: true, value: [publishedDraft()] });
  await firstLoad;
  assert.equal(state.detail?.summary.id, "artifact-b");
  assert.equal(state.drafts.length, 0);

  await select("artifact-a");
  assert.equal(state.detail?.summary.id, "artifact-a");
  assert.equal(state.drafts[0]?.id, "draft-a");
});

test("latest artifact selection ignores a late draft-archive failure", async () => {
  const pending = deferred<ArtifactResult<ArtifactDraftView[]>>();
  const { state, firstLoad, select } = await artifactSwitch(pending.promise);
  await select("artifact-b");
  pending.resolve({ ok: false, error: { code: "invalid_request", message: "late A failure" } });
  await firstLoad;
  assert.equal(state.detail?.summary.id, "artifact-b");
  assert.equal(state.drafts.length, 0);
  assert.equal(state.draftError, undefined);
  assert.equal(state.readError, undefined);
});
