import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import { act, create } from "react-test-renderer";
import { artifactPickerEntries, selectArtifactPickerEntry } from "./artifact-version-selector";
import { ArtifactDetailView } from "./artifact-detail";
import { TooltipProvider } from "@/components/ui/tooltip";
import { styleSource } from "../../lib/style-source-fixtures.test";
import { NOW, publishedDetail, publishedDraft } from "./artifact-drafts.test-helpers";

test("collecting artifact renders one selector and one draft body", () => {
  const inboxSource = readFileSync(resolve("src/renderer/components/artifacts/draft-inbox.tsx"), "utf8");
  const panelSource = readFileSync(resolve("src/renderer/components/artifacts/artifacts-panel.tsx"), "utf8");
  // The draft picker is the Version entry of the title menu and lists the collected drafts.
  assert.match(panelSource, /<ArtifactVersionSubmenu/);
  assert.match(panelSource, /drafts=\{detail\.lifecycle === "collecting_drafts" \? detail\.drafts : drafts\}/);
  assert.match(inboxSource, /const selectedDraft =/);
  assert.match(inboxSource, /selectedContent\.content/);
  assert.doesNotMatch(inboxSource, /detail\.drafts\.map/);
});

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

test("published artifact selector keeps initial draft content available", () => {
  const detailSource = readFileSync(resolve("src/renderer/components/artifacts/artifact-detail.tsx"), "utf8");
  const panelSource = readFileSync(resolve("src/renderer/components/artifacts/artifacts-panel.tsx"), "utf8");
  const loaderSource = readFileSync(resolve("src/renderer/components/artifacts/artifact-detail-loader.ts"), "utf8");
  assert.match(detailSource, /selectedDraft \?/);
  // The draft's author is named once, in the selector option, not repeated below it.
  const selectorSource = readFileSync(resolve("src/renderer/components/artifacts/artifact-version-selector.tsx"), "utf8");
  assert.match(selectorSource, /Draft by \$\{artifactMemberLabel\(draft\.author\)\}/);
  assert.doesNotMatch(detailSource, /artifact-draft-author/);
  assert.match(detailSource, /testId="artifact-draft-content"/);
  assert.doesNotMatch(detailSource, /<ArtifactDraftArchive drafts=\{\[selectedDraft\]\}/);
  assert.match(panelSource, /loadArtifactDetail/);
  assert.match(loaderSource, /listArtifactDrafts/);
  assert.match(panelSource, /drafts=\{drafts\}/);
  const styles = styleSource("artifacts");
  assert.match(styles, /\.artifact-detail\s*\{[^}]*overflow-y:\s*auto/s);
});

test("artifact archive tab is backed by archived state and a restore path", () => {
  const panelSource = readFileSync(resolve("src/renderer/components/artifacts/artifacts-panel.tsx"), "utf8");
  const listSource = readFileSync(resolve("src/renderer/components/artifacts/artifacts-list.tsx"), "utf8");

  assert.match(panelSource, /setArtifactArchived/);
  assert.match(panelSource, /activeArtifacts\s*=\s*props\.artifacts\.filter\(\(artifact\)\s*=>\s*!artifact\.archivedAt\)/);
  assert.match(panelSource, /archivedArtifacts\s*=\s*props\.artifacts\.filter\(\(artifact\)\s*=>\s*artifact\.archivedAt\)/);
  assert.doesNotMatch(panelSource, /Archived <span>0<\/span>[\s\S]{0,80}disabled/);
  const menuSource = readFileSync(resolve("src/renderer/components/artifacts/artifact-actions-menu.tsx"), "utf8");
  assert.match(menuSource, /"restore"/);
  assert.match(panelSource, /onArchivedChange=\{\(archived\) => void submitArchived\(archived\)\}/);
  assert.match(panelSource, /const isArchived = Boolean\(detail\?\.summary\.archivedAt\)/);
  assert.match(panelSource, /canEdit = detail && !isArchived/);
  // Archived artifacts still show who submitted and signed, but access is read-only.
  assert.match(panelSource, /readOnly=\{isArchived\}/);
  assert.match(panelSource, /mode=\{isArchived \? "view" : mode\}/);
  assert.match(panelSource, /canSign=\{!isArchived && detail\.summary\.approval\.requiredSigners\.includes\(me\)\}/);
  assert.match(listSource, /emptyMessage/);
});

test("the detail surface renders one selected version or one selected draft", () => {
  const detailSource = readFileSync(resolve("src/renderer/components/artifacts/artifact-detail.tsx"), "utf8");
  assert.match(detailSource, /selectedDraft \? \([\s\S]*content=\{selectedDraftContent\.content\}/);
  assert.match(detailSource, /:\s*\([\s\S]*content=\{detail\.version\.content\}/);
  assert.doesNotMatch(detailSource, /Version history/);
});

test("show diff toggle replaces version content instead of adding a comparison panel", () => {
  const detailSource = readFileSync(resolve("src/renderer/components/artifacts/artifact-detail.tsx"), "utf8");
  const panelSource = readFileSync(resolve("src/renderer/components/artifacts/artifacts-panel.tsx"), "utf8");
  const menuSource = readFileSync(resolve("src/renderer/components/artifacts/artifact-actions-menu.tsx"), "utf8");
  // Content / Changes is chosen in the title menu; the diff offers its own way back.
  assert.match(menuSource, /data-testid="artifact-show-diff-toggle"/);
  assert.match(detailSource, /data-testid="artifact-show-content"/);
  assert.match(detailSource, /props\.showDiff \? \(/);
  assert.match(detailSource, /data-testid="artifact-version-diff"/);
  assert.match(detailSource, /testId="artifact-version-content"/);
  assert.doesNotMatch(detailSource, /Compare with v|Comparison v/);
  assert.match(panelSource, /detail\.version\.version - 1/);
  assert.match(panelSource, /generation === compareGeneration\.current/);
});

test("inline revision keeps notes and does not reset typed content from detail refreshes", () => {
  const detailSource = readFileSync(resolve("src/renderer/components/artifacts/artifact-detail.tsx"), "utf8");
  const surfaceSource = readFileSync(resolve("src/renderer/components/artifacts/artifact-content-surface.tsx"), "utf8");
  assert.match(detailSource, /const \[note, setNote\] = useState\(""\)/);
  assert.match(detailSource, /props\.onSubmit\(content, note\.trim\(\) \? note : undefined\)/);
  assert.match(detailSource, /note=\{detail\.version\.note\}/);
  assert.match(surfaceSource, /artifact-version-note/);
  assert.doesNotMatch(detailSource, /useEffect\(\(\) => \{\s*setContent\(props\.initialContent\);?\s*\}/s);
  assert.doesNotMatch(detailSource, /<div className="artifact-version-note">/);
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
