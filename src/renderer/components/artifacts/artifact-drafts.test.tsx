import assert from "node:assert/strict";
import test from "node:test";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { artifactPickerEntries, selectArtifactPickerEntry } from "./artifact-version-selector";
import { ArtifactDetailView } from "./artifact-detail";
import { TooltipProvider } from "@/components/ui/tooltip";
import { deriveArtifactPanelView } from "./artifact-panel-view";
import { NO_PAPER_FILES, NOW, publishedDetail, publishedDraft } from "./artifact-drafts.test-helpers";

if (typeof window === "undefined") {
  Object.assign(globalThis, { window: globalThis });
}

test("one selector contains every version and draft with author labels", () => {
  const selected: number[] = [];
  const shownDrafts: string[] = [];
  const entries = artifactPickerEntries({
    headVersion: 5,
    history: [
      { version: 1, versionEventId: "fixture-version-1", contentHash: "1".repeat(64), author: "owner", createdAt: NOW, signatures: [] },
      { version: 5, versionEventId: "fixture-version-5", contentHash: "5".repeat(64), author: "owner", createdAt: NOW, signatures: [] }
    ],
    drafts: [publishedDraft()]
  });
  assert.deepEqual(entries.versions.map((entry) => entry.value), ["version:5", "version:1"]);
  assert.equal(entries.drafts[0]?.title, "Proposal by Author-two");
  selectArtifactPickerEntry("version:1", (version) => selected.push(version), (draftId) => shownDrafts.push(draftId));
  selectArtifactPickerEntry("draft:draft-a", (version) => selected.push(version), (draftId) => shownDrafts.push(draftId));
  assert.deepEqual(selected, [1]);
  assert.deepEqual(shownDrafts, ["draft-a"]);
});

test("selector marks the head version current while viewing history", () => {
  const entries = artifactPickerEntries({
    headVersion: 5,
    history: [
      { version: 1, versionEventId: "fixture-version-1", contentHash: "1".repeat(64), author: "owner", createdAt: NOW, signatures: [] },
      { version: 5, versionEventId: "fixture-version-5", contentHash: "5".repeat(64), author: "owner", createdAt: NOW, signatures: [] }
    ],
    drafts: []
  });
  assert.match(entries.versions.find((entry) => entry.value === "version:5")?.title ?? "", /Current/);
  assert.doesNotMatch(entries.versions.find((entry) => entry.value === "version:1")?.title ?? "", /Current/);
});

test("retrying a stale revision preserves the edit and note when its base identity advances", () => {
  const noop = (): void => undefined;
  const saved: Array<[string, string | undefined]> = [];
  const detail = publishedDetail("retry-artifact", "Retry", "original", false);
  const props: Parameters<typeof ArtifactDetailView>[0] = {
    detail, drafts: [], mode: "revise", busy: false, canEdit: true,
    reviseBase: 1, showDiff: false, onStartRevise: noop,
    files: NO_PAPER_FILES,
    onSubmitRevise: async (content, note) => { saved.push([content, note]); return true; }, onCancelForm: noop, onSign: noop,
    onShowVersion: noop, onShowDiffChange: noop, onReload: noop
  };
  const render = (next: typeof props): JSX.Element => <TooltipProvider><ArtifactDetailView {...next} /></TooltipProvider>;
  const renderer = create(render(props));
  act(() => {
    renderer.root.findByProps({ id: "artifact-revise-content" }).props.onChange({ target: { value: "my unsaved edit" } });
    renderer.root.findByProps({ "aria-label": "Revision note" }).props.onChange({ target: { value: "my note" } });
  });
  const refreshed = { ...detail, summary: { ...detail.summary, headVersion: 2 },
    version: { ...detail.version, version: 2, versionEventId: "new-base", content: "other writer" } };
  act(() => renderer.update(render({ ...props, detail: refreshed, reviseBase: 2 })));
  assert.equal(renderer.root.findByProps({ id: "artifact-revise-content" }).props.value, "my unsaved edit");
  act(() => renderer.root.findByProps({ "aria-label": "Save as v3" }).props.onClick());
  assert.deepEqual(saved, [["my unsaved edit", "my note"]]);
  act(() => renderer.unmount());
});

const noop = (): void => undefined;

function detailProps(overrides: Partial<Parameters<typeof ArtifactDetailView>[0]> = {}): Parameters<typeof ArtifactDetailView>[0] {
  return {
    detail: publishedDetail("artifact-a", "Artifact A", "VERSION BODY", true), drafts: [publishedDraft()], mode: "view", busy: false,
    canEdit: true, reviseBase: 1, showDiff: false, onStartRevise: noop,
    files: NO_PAPER_FILES, onSubmitRevise: async () => true, onCancelForm: noop, onSign: noop, onShowVersion: noop, onShowDiffChange: noop, onReload: noop,
    ...overrides
  };
}

function renderDetail(props: Parameters<typeof ArtifactDetailView>[0]): ReactTestRenderer {
  return create(<TooltipProvider><ArtifactDetailView {...props} /></TooltipProvider>);
}

const textOf = (node: ReactTestInstance | string): string =>
  typeof node === "string" ? node : node.children.map(textOf).join("");

function testIds(renderer: ReactTestRenderer): string[] {
  return renderer.root.findAll((node) => typeof node.props["data-testid"] === "string" || typeof node.props.testId === "string")
    .map((node) => String(node.props["data-testid"] ?? node.props.testId));
}

test("the detail surface shows the version content, or the picked draft instead of it", () => {
  const version = renderDetail(detailProps());
  assert.equal(version.root.findByProps({ testId: "artifact-version-content" }).props.content, "VERSION BODY");
  assert.ok(!testIds(version).includes("artifact-draft-content"));
  version.unmount();

  const draft = renderDetail(detailProps({ selectedDraftId: "draft-a" }));
  assert.equal(draft.root.findByProps({ testId: "artifact-draft-content" }).props.content, "ARTIFACT A DRAFT");
  assert.ok(!testIds(draft).includes("artifact-version-content"));
  draft.unmount();
});

test("the version note is shown with the version content", () => {
  const detail = publishedDetail("artifact-a", "Artifact A", "VERSION BODY", false);
  detail.version.note = "why it changed";
  const renderer = renderDetail(detailProps({ detail }));
  assert.equal(renderer.root.findByProps({ testId: "artifact-version-content" }).props.note, "why it changed");
  renderer.unmount();
});

test("show diff replaces the version content and offers the way back", () => {
  const shown: boolean[] = [];
  const detail = publishedDetail("artifact-a", "Artifact A", "BODY", false);
  const compare = { fromVersion: 1, toVersion: 1, toRevision: detail.version.versionEventId, diff: "+added line" };
  const renderer = renderDetail(detailProps({ detail, showDiff: true, compare, onShowDiffChange: (next) => shown.push(next) }));
  const ids = testIds(renderer);
  assert.ok(ids.includes("artifact-version-diff"));
  assert.ok(!ids.includes("artifact-version-content"));
  act(() => renderer.root.findByProps({ "data-testid": "artifact-show-content" }).props.onClick());
  assert.deepEqual(shown, [false]);
  renderer.unmount();
});

test("a drafts load error is shown with a retry", () => {
  let retries = 0;
  const renderer = renderDetail(detailProps({
    drafts: [], draftError: { code: "invalid_request", message: "archive unreadable" }, onReload: () => { retries += 1; }
  }));
  const alert = renderer.root.findByProps({ role: "alert" });
  assert.match(textOf(alert), /Proposals could not be loaded: archive unreadable/);
  act(() => alert.findByType("button").props.onClick());
  assert.equal(retries, 1);
  renderer.unmount();
});

test("an ordinary published artifact shows no drafts error and no draft-collection leftovers", () => {
  const renderer = renderDetail(detailProps({ detail: publishedDetail("artifact-a", "Artifact A", "BODY", false), drafts: [] }));
  assert.equal(renderer.root.findAllByProps({ role: "alert" }).length, 0);
  assert.ok(!textOf(renderer.root).includes("Copy reference"));
  renderer.unmount();
});

test("the content surface copies exactly the shown content", async () => {
  const written: string[] = [];
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { clipboard: { writeText: async (text: string) => { written.push(text); } } } });
  const renderer = renderDetail(detailProps());
  await act(async () => { renderer.root.findByProps({ "data-testid": "artifact-copy-content" }).props.onClick(); });
  assert.deepEqual(written, ["VERSION BODY"]);
  renderer.unmount();
});

test("the User can sign the current version of any paper, and an older one only when she was asked", () => {
  const offered = (requiredSigners: string[], headVersion: number): number | undefined => {
    const detail = publishedDetail("artifact-a", "Artifact A", "BODY", false);
    Object.assign(detail.summary, { headVersion, approval: { state: "unsigned", requiredSigners, signedCurrent: [] } });
    return deriveArtifactPanelView({
      detail, selectedSummary: detail.summary, artifacts: [detail.summary], selectedId: detail.summary.id,
      listStatus: "active", mode: "view", drafts: [], selectedDraftId: undefined, showDiff: false
    }).signVersion;
  };
  assert.deepEqual([offered([], 1), offered(["drew"], 1), offered(["drew"], 2), offered(["user"], 2)], [1, 1, undefined, 1]);
});

test("an archived artifact offers no revise action and no sign shortcut", () => {
  const detail = publishedDetail("artifact-a", "Artifact A", "BODY", false);
  detail.summary.approval = { state: "unsigned", requiredSigners: ["user"], signedCurrent: [] };
  const live = deriveArtifactPanelView({
    detail, selectedSummary: detail.summary, artifacts: [detail.summary], selectedId: detail.summary.id,
    listStatus: "active", mode: "view", drafts: [], selectedDraftId: undefined, showDiff: false
  });
  assert.equal(live.canEdit, true);
  assert.equal(live.signVersion, 1);

  const archivedDetail = { ...detail, summary: { ...detail.summary, archivedAt: NOW } };
  const archived = deriveArtifactPanelView({
    detail: archivedDetail, selectedSummary: archivedDetail.summary, artifacts: [archivedDetail.summary], selectedId: archivedDetail.summary.id,
    listStatus: "archived", mode: "view", drafts: [], selectedDraftId: undefined, showDiff: false
  });
  assert.equal(archived.isArchived, true);
  assert.equal(archived.canEdit, false);
  assert.equal(archived.signVersion, undefined);
  assert.deepEqual(archived.visibleArtifacts.map((artifact) => artifact.id), ["artifact-a"]);
  assert.equal(archived.activeArtifacts.length, 0);

  const renderer = renderDetail(detailProps({ detail: archivedDetail, canEdit: archived.canEdit }));
  assert.equal(renderer.root.findAllByProps({ "aria-label": "Revise" }).length, 0);
  renderer.unmount();
});
