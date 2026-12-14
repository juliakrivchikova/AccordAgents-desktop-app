import assert from "node:assert/strict";
import test from "node:test";
import { act, create } from "react-test-renderer";
import { artifactPickerEntries, selectArtifactPickerEntry } from "./artifact-version-selector";
import { ArtifactDetailView } from "./artifact-detail";
import { TooltipProvider } from "@/components/ui/tooltip";
import { NOW, publishedDetail, publishedDraft } from "./artifact-drafts.test-helpers";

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
  assert.equal(entries.drafts[0]?.title, "Draft by @author-two");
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
    detail, drafts: [], mode: "revise", busy: false, canEdit: true, canSign: false, alreadySigned: false,
    reviseBase: 1, showDiff: false, onStartRevise: noop,
    onSubmitRevise: (content, note) => { saved.push([content, note]); }, onCancelForm: noop, onSign: noop,
    onShowVersion: noop, onShowDiffChange: noop, onRetryDrafts: noop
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
