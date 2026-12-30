import assert from "node:assert/strict";
import test from "node:test";
import { act, create, type ReactTestInstance } from "react-test-renderer";

import type { PublishedArtifactReadResult } from "../../../shared/types";
import { ArtifactDetailView } from "./artifact-detail";
import { NO_PAPER_FILES } from "./artifact-drafts.test-helpers";
import { TooltipProvider } from "@/components/ui/tooltip";

const NOW = "2026-09-19T12:00:00.000Z";

const textOf = (node: ReactTestInstance | string): string => typeof node === "string" ? node : node.children.map(textOf).join("");

function publishedDetail(content: string): PublishedArtifactReadResult {
  return {
    lifecycle: "published",
    summary: {
      id: "artifact-preview",
      conversationId: "chat-1",
      name: "Preview",
      owner: "user",
      contributors: [],
      labels: [],
      lifecycle: "published",
      headVersion: 1,
      draftRosterRevision: 0,
      requiredDraftCount: 0,
      submittedDraftCount: 0,
      createdAt: NOW,
      updatedAt: NOW,
      approval: { state: "none-required", requiredSigners: [], signedCurrent: [] }
    },
    version: { version: 1, versionEventId: "fixture-preview-1", contentHash: "1".repeat(64), author: "user", content, createdAt: NOW, signatures: [] },
    history: []
  };
}

test("revise preview renders the unsaved edit without leaving revise mode", () => {
  const noop = (): void => undefined;
  const saved: Array<[string, string | undefined]> = [];
  let cancelled = 0;
  const props: Parameters<typeof ArtifactDetailView>[0] = {
    detail: publishedDetail("original"), drafts: [], mode: "revise", busy: false, canEdit: true, canSign: false,
    alreadySigned: false, reviseBase: 1, showDiff: false, onStartRevise: noop,
    files: NO_PAPER_FILES, onSubmitRevise: async (content, note) => { saved.push([content, note]); return true; },
    onCancelForm: () => { cancelled += 1; }, onSign: noop, onShowVersion: noop, onShowDiffChange: noop, onRetryDrafts: noop
  };
  const renderer = create(<TooltipProvider><ArtifactDetailView {...props} /></TooltipProvider>);
  const edited = "# Draft title\n\nNew body";

  act(() => renderer.root.findByProps({ id: "artifact-revise-content" }).props.onChange({ target: { value: edited } }));
  act(() => renderer.root.findByProps({ "data-testid": "artifact-revise-preview-toggle" }).props.onClick());

  assert.equal(cancelled, 0);
  assert.equal(renderer.root.findByProps({ id: "artifact-revise-content" }).props.hidden, true);
  const preview = renderer.root.findByProps({ "data-testid": "artifact-revise-preview" });
  const heading = preview.findByType("h4");
  assert.equal(heading.props.className, "markdown-heading markdown-heading-1");
  assert.equal(textOf(heading), "Draft title");

  act(() => renderer.root.findByProps({ "data-testid": "artifact-revise-edit-toggle" }).props.onClick());
  assert.equal(renderer.root.findByProps({ id: "artifact-revise-content" }).props.value, edited);
  assert.equal(renderer.root.findByProps({ id: "artifact-revise-content" }).props.hidden, false);
  assert.equal(renderer.root.findAllByProps({ "data-testid": "artifact-revise-preview" }).length, 0);

  act(() => renderer.root.findByProps({ "data-testid": "artifact-revise-preview-toggle" }).props.onClick());
  act(() => renderer.root.findByProps({ "aria-label": "Save as v2" }).props.onClick());
  assert.deepEqual(saved, [[edited, undefined]]);
  assert.equal(cancelled, 0);
  act(() => renderer.unmount());
});

test("the rationale shows apart from the signed text, under the current version only", () => {
  const noop = (): void => undefined;
  const props: Parameters<typeof ArtifactDetailView>[0] = {
    detail: { ...publishedDetail("Yes."), rationale: "Because **logs**." }, drafts: [], mode: "view", busy: false, canEdit: true, canSign: false,
    alreadySigned: false, reviseBase: 1, showDiff: false, onStartRevise: noop, files: NO_PAPER_FILES, onSubmitRevise: async () => true,
    onCancelForm: noop, onSign: noop, onShowVersion: noop, onShowDiffChange: noop, onRetryDrafts: noop
  };
  const renderer = create(<TooltipProvider><ArtifactDetailView {...props} /></TooltipProvider>);
  const rationale = renderer.root.findByProps({ "data-testid": "artifact-rationale" });
  const head = () => renderer.root.findByProps({ className: "artifact-rationale-head" }).children;
  assert.ok(!head().includes(" (not signed)"), "a document nobody signs does not say it");
  assert.deepEqual(rationale.findAllByType("strong").map((node) => node.children.join("")), ["Details", "logs"]);
  const signed = { ...props.detail, summary: { ...props.detail.summary, approval: { state: "unsigned" as const, requiredSigners: ["taylor"], signedCurrent: [] } } };
  act(() => renderer.update(<TooltipProvider><ArtifactDetailView {...props} detail={signed} /></TooltipProvider>));
  assert.ok(head().includes(" (not signed)"), "a document with signers marks it as not signed");
  const older = { ...props.detail, summary: { ...props.detail.summary, headVersion: 2 } };
  act(() => renderer.update(<TooltipProvider><ArtifactDetailView {...props} detail={older} /></TooltipProvider>));
  assert.equal(renderer.root.findAllByProps({ "data-testid": "artifact-rationale" }).length, 0, "an earlier version is shown without it");
  act(() => renderer.unmount());
});
