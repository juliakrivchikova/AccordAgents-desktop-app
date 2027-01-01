import assert from "node:assert/strict";
import test from "node:test";
import type { ArtifactDraftView, ArtifactResult } from "../../../shared/types";
import { artifactSummaryStatusLabel } from "../../../shared/artifacts";
import { compareArtifactWith, markArtifactSeen, markArtifactShown, type OpenedArtifact } from "./artifact-changes";
import { loadArtifactDetail } from "./artifact-detail-loader";
import { NOW, collectingDetail, artifactSwitch, publishedDetail, publishedDraft, deferred } from "./artifact-drafts.test-helpers";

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

test("a paper opens although the version the User read last cannot be read", async () => {
  const detail = publishedDetail("artifact-damaged", "Damaged", "VERSION TWO", false);
  detail.summary.headVersion = detail.version.version = 2;
  markArtifactSeen("artifact-damaged", 1);
  let shown: OpenedArtifact | undefined;
  await loadArtifactDetail({
    bridge: {
      readArtifact: async ({ version }) => { if (version === 1) throw new Error("does not match its hash"); return { ok: true, value: detail }; },
      listArtifactDrafts: async () => ({ ok: true, value: [] })
    },
    conversationId: "chat-1", artifactId: "artifact-damaged", isCurrent: () => true,
    callbacks: { onReadError: () => undefined, onDetail: (next) => { shown = next; }, onDrafts: () => undefined }
  });
  assert.equal(shown, detail);
});

test("a new version is compared with the last one the User had on screen, and stays compared with it while it is read", async () => {
  markArtifactSeen("artifact-shown", 1);
  const comparedWith = async (head: number, damaged?: number): Promise<number | undefined> => {
    let shown: OpenedArtifact | undefined;
    const at = (version: number) => { const detail = publishedDetail("artifact-shown", "Shown", `VERSION ${version}`, false); detail.summary.headVersion = head; detail.version.version = version; return detail; };
    await loadArtifactDetail({
      bridge: { readArtifact: async ({ version = head }) => { if (version === damaged) throw new Error("does not match its hash"); return { ok: true, value: at(version) }; }, listArtifactDrafts: async () => ({ ok: true, value: [] }) },
      conversationId: "chat-1", artifactId: "artifact-shown", isCurrent: () => true,
      callbacks: { onReadError: () => undefined, onDetail: (next) => { shown = next; }, onDrafts: () => undefined }
    });
    return shown?.read?.version;
  };
  // v2 only flashed by; v3 was read, opened again and compared with another version; v4 came after it.
  assert.deepEqual([await comparedWith(2), await comparedWith(3)], [1, 1]);
  markArtifactShown("artifact-shown", 3);
  assert.equal(await comparedWith(3), 1);
  compareArtifactWith("artifact-shown", 3, 2);
  assert.deepEqual([await comparedWith(3), await comparedWith(4), await comparedWith(5)], [2, 3, 3]);
  // Picked as soon as v5 opened, before it counted as read; the picked one cannot be read.
  compareArtifactWith("artifact-shown", 5, 1);
  assert.deepEqual([await comparedWith(5), await comparedWith(5, 1)], [1, 4]);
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

test("an ordinary published artifact does not call the draft list", async () => {
  const detail = publishedDetail("artifact-a", "Artifact A", "BODY", false);
  let archiveReads = 0;
  let drafts: ArtifactDraftView[] | undefined;
  await loadArtifactDetail({
    bridge: {
      readArtifact: async () => ({ ok: true, value: detail }),
      listArtifactDrafts: async () => {
        archiveReads += 1;
        return { ok: true, value: [] };
      }
    },
    conversationId: "chat-1",
    artifactId: detail.summary.id,
    isCurrent: () => true,
    callbacks: { onReadError: () => undefined, onDetail: () => undefined, onDrafts: (next) => { drafts = next; } }
  });
  assert.equal(archiveReads, 0);
  assert.deepEqual(drafts, []);
});

test("a failed draft list is reported next to the artifact, not as a read error", async () => {
  const detail = publishedDetail("artifact-a", "Artifact A", "BODY", true);
  let readError: unknown;
  let draftError: unknown;
  await loadArtifactDetail({
    bridge: {
      readArtifact: async () => ({ ok: true, value: detail }),
      listArtifactDrafts: async () => ({ ok: false, error: { code: "invalid_request", message: "archive unreadable" } })
    },
    conversationId: "chat-1",
    artifactId: detail.summary.id,
    isCurrent: () => true,
    callbacks: { onReadError: (error) => { readError = error; }, onDetail: () => undefined, onDrafts: (_drafts, error) => { draftError = error; } }
  });
  assert.equal(readError, undefined);
  assert.equal((draftError as { message: string }).message, "archive unreadable");
});
