import assert from "node:assert/strict";
import test from "node:test";
import type { ArtifactDraftView, ArtifactResult, PaperSummary, PublishedArtifactReadResult } from "../../../shared/types";
import { artifactSummaryStatusLabel } from "../../../shared/artifacts";
import type { OpenedArtifact } from "./artifact-changes";
import { loadArtifactDetail } from "./artifact-detail-loader";
import { NOW, collectingDetail, artifactSwitch, publishedDetail, publishedDraft, deferred, readArtifactDraft } from "./artifact-drafts.test-helpers";
import { comparePaperWith, markPaperShown, type PaperTextId } from "./paper-memory";
import { versionsToSign } from "./paper-sign-card";
import { comparedOptions } from "./paper-versions";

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
      readArtifactDraft,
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

/** A paper whose texts are read by what they are compared with: `head` is on screen, `gone` cannot be read. */
function paperOnScreen(id: string) {
  return async (head: PublishedArtifactReadResult, gone?: string): Promise<PaperTextId | undefined> => {
    let shown: OpenedArtifact | undefined;
    await loadArtifactDetail({
      bridge: {
        readArtifact: async ({ version, versionEventId }) => {
          const event = versionEventId ?? (version === undefined ? undefined : `v${version}`);
          if (event !== undefined && event === gone) throw new Error("does not match its hash");
          return { ok: true, value: event === undefined ? head : headOf(id, version ?? 1, event) };
        },
        listArtifactDrafts: async () => ({ ok: true, value: [] }),
        readArtifactDraft
      },
      conversationId: "chat-1", artifactId: id, isCurrent: () => true,
      callbacks: { onReadError: () => undefined, onDetail: (next) => { shown = next; }, onDrafts: () => undefined }
    });
    assert.ok(shown, "it opens whatever cannot be read");
    return shown.read?.id;
  };
}

/** `head` as it is read: a version, or the Draft that becomes it in one of its revisions. */
function headOf(id: string, version: number, event = `v${version}`, paper?: PaperSummary): PublishedArtifactReadResult {
  const detail = publishedDetail(id, "Shown", `TEXT ${event}`, false);
  Object.assign(detail.summary, { headVersion: version, paper });
  Object.assign(detail.version, { version, versionEventId: event });
  detail.history = Array.from({ length: version }, (_, index) => ({ version: index + 1, versionEventId: index + 1 === version ? event : `v${index + 1}`, contentHash: "1".repeat(64), author: "owner", createdAt: NOW, signatures: [] }));
  return detail;
}

test("a new version is compared with the last one the User had on screen, and stays compared with it while it is read", async () => {
  const id = "artifact-shown";
  const comparedWith = paperOnScreen(id);
  const at = (version: number): PublishedArtifactReadResult => headOf(id, version);
  // v2 only flashed by; v3 was read, opened again and compared with another version; v4 came after it.
  assert.equal(await comparedWith(at(1)), undefined, "the first one is read as it is");
  assert.equal(await comparedWith(at(2)), undefined, "v1 did not stand on screen long enough to be read");
  markPaperShown(id, "v2");
  assert.deepEqual([await comparedWith(at(3)), await comparedWith(at(3))], ["version:2", "version:2"]);
  comparePaperWith(id, "version:1");
  assert.deepEqual([await comparedWith(at(3)), await comparedWith(at(4)), await comparedWith(at(5))], ["version:1", "version:3", "version:3"]);
  comparePaperWith(id, "version:1");
  assert.deepEqual([await comparedWith(at(5)), await comparedWith(at(5), "v1")], ["version:1", "version:4"], "one that cannot be read gives way to the one before");
});

test("a Draft is compared with the version she signed last, else with the Draft as she saw it", async () => {
  const draft: PaperSummary = { status: "draft", signable: true, inForce: { version: 1, versionEventId: "v1", approval: { state: "unsigned", requiredSigners: ["user"], signedCurrent: [] } } };
  const id = "artifact-draft";
  const comparedWith = paperOnScreen(id);
  await comparedWith(headOf(id, 2, "first", draft));
  markPaperShown(id, "first");
  assert.equal(await comparedWith(headOf(id, 2, "second", draft)), "revision:first", "the same number, another text");
  assert.equal(await comparedWith(headOf(id, 2, "second", draft), "first"), "version:1", "that text is gone: the version in force");
  const signed: PaperSummary = { ...draft, signedByUser: { version: 1, versionEventId: "v1" } };
  assert.equal(await comparedWith(headOf(id, 2, "second", signed)), "version:1");
  comparePaperWith(id, "revision:first");
  assert.equal(await comparedWith(headOf(id, 2, "third", signed)), "revision:first", "her pick stays while the same Draft is written");
  assert.equal(await comparedWith(headOf(id, 3, "v3", { ...signed, status: "published", signable: false })), "revision:second");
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
      readArtifactDraft,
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
      readArtifactDraft,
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

test("what a paper can be compared with: each proposal under the version it was made for, those to come first, and not the Draft", () => {
  const { summary, history = [] } = headOf("artifact-list", 3, "v3", { status: "draft", signable: true });
  const proposal = (id: string, forVersion: number, over: Partial<ArtifactDraftView> = {}): ArtifactDraftView => ({ ...publishedDraft(), id, forVersion, ...over });
  const drafts = [proposal("old", 2), proposal("unread", 3, { hasContent: false }), proposal("taken-back", 3, { state: "withdrawn" }), proposal("next", 3)];
  assert.deepEqual(comparedOptions(summary, history, drafts).map(({ value }) => value), ["proposal:next", "version:2", "proposal:old", "version:1"]);
});

test("a request to sign tells of every version since the one the User signed last, or of itself alone", () => {
  const { history = [] } = headOf("artifact-asked", 5);
  history[4]!.draft = true;
  const told = (asked: number, signedLast?: number): number[] => versionsToSign(history, asked, signedLast).map(({ version }) => version);
  assert.deepEqual([told(4, 2), told(4), told(3, 2), told(5, 3)], [[3, 4], [4], [3], [4]]);
});
