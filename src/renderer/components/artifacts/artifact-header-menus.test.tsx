import assert from "node:assert/strict";
import test from "node:test";
import { act, create, type ReactTestRenderer } from "react-test-renderer";

import type { ArtifactDraftView, PublishedArtifactReadResult } from "../../../shared/types";
import { TooltipProvider } from "@/components/ui/tooltip";
import { ArtifactActionsMenu, artifactMenuActions } from "./artifact-actions-menu";
import { ArtifactDetailView } from "./artifact-detail";
import { appSentence } from "../../lib/i18n";
import { SETTLES_MS } from "./paper-change-window";
import { NO_PAPER_FILES } from "./artifact-drafts.test-helpers";
import { artifactPickerEntries, artifactSubtitleParts } from "./artifact-version-selector";

const NOW = "2026-09-20T12:00:00.000Z";
const noop = (): void => undefined;

test("the title menu holds sign, rename, access and archive; edit and copy stay on the content", () => {
  assert.deepEqual(artifactMenuActions({ signVersion: 2, canRename: true, canManage: true, archived: false }), ["sign", "rename", "access", "archive"]);
  assert.deepEqual(artifactMenuActions({ canRename: false, canManage: true, archived: true }), ["access", "restore"]);
  assert.deepEqual(artifactMenuActions({ canRename: false, canManage: false, archived: false }), []);
});

test("the artifact title is the menu trigger", () => {
  const renderer = create(<ArtifactActionsMenu
    title="Cloud runs rollout plan"
    approved
    meta={["Owned by @drew", "v2 · fully approved · Updated 5d ago"]}
    archived={false}
    canRename
    canManage
    busy={false}
    onSign={noop}
    onRename={noop}
    onOpenAccess={noop}
    onArchivedChange={noop}
  />);
  const trigger = renderer.root.findByProps({ "data-testid": "artifact-actions-menu" });
  assert.equal(trigger.type, "button");
  assert.match(JSON.stringify(renderer.toJSON()), /Cloud runs rollout plan/);
  assert.equal(renderer.root.findAllByProps({ className: "artifact-approved-mark" }).length, 1);
  renderer.unmount();
});

test("the title shows a version tag only when the screen is not the current version", () => {
  const render = (tag?: string) => create(<ArtifactActionsMenu
    title="Cloud runs rollout plan"
    tag={tag}
    approved={false}
    meta={[]}
    archived={false}
    canRename={false}
    canManage={false}
    busy={false}
    onSign={noop}
    onRename={noop}
    onOpenAccess={noop}
    onArchivedChange={noop}
  />);
  const current = render();
  assert.equal(current.root.findAllByProps({ "data-testid": "artifact-title-tag" }).length, 0);
  current.unmount();
  const older = render("v1");
  assert.match(JSON.stringify(older.toJSON()), /"v1"/);
  older.unmount();
});

test("picker rows show who signed each version and the version note", () => {
  const entries = artifactPickerEntries({
    headVersion: 2,
    requiredSigners: ["drew", "gera"],
    history: [
      { version: 1, versionEventId: "v1", contentHash: "1".repeat(64), author: "drew", createdAt: NOW, signatures: [{ signer: "drew", signedAt: NOW }] },
      { version: 2, versionEventId: "v2", contentHash: "2".repeat(64), author: "drew", note: "Added idle auto-stop.", createdAt: NOW,
        signatures: [{ signer: "drew", signedAt: NOW }, { signer: "gera", signedAt: NOW }, { signer: "someone-else", signedAt: NOW }] }
    ],
    drafts: []
  });
  assert.deepEqual(entries.versions.map((entry) => [entry.title, entry.signed, entry.note]), [
    ["v2 · Current", { count: 2, required: 2 }, "Added idle auto-stop."],
    ["v1", { count: 1, required: 2 }, undefined]
  ]);
});

test("the header line names the version, or the draft being read", () => {
  const draft: ArtifactDraftView = { id: "d", artifactId: "a", author: "taylor", state: "submitted", editRevision: 1, createdAt: NOW, updatedAt: NOW, hasContent: false };
  const join = (parts: ReturnType<typeof artifactSubtitleParts>): string => `${parts.prefix}${parts.strong}${parts.suffix}`;
  const base = { lifecycle: "published" as const, submittedDraftCount: 0, requiredDraftCount: 0, updatedLabel: appSentence("Updated 5d ago") };
  assert.equal(join(artifactSubtitleParts({ ...base, archived: false, version: { version: 2, author: "drew" } })), "v2 by @drew · Updated 5d ago");
  assert.equal(join(artifactSubtitleParts({ ...base, archived: true, version: { version: 2, author: "drew" } })), "Archived · v2 by @drew · Updated 5d ago");
  assert.equal(join(artifactSubtitleParts({ ...base, archived: false, version: { version: 2, author: "drew" }, draft })), "Proposal by Taylor · Submitted");
});

test("Sign takes the place of Publish, signs on a press of its own, and is gone once signed", async () => {
  const detail: PublishedArtifactReadResult = {
    lifecycle: "published",
    summary: {
      id: "a", conversationId: "chat-1", name: "Plan", owner: "drew", contributors: [], labels: [], lifecycle: "published",
      headVersion: 3, draftRosterRevision: 0, requiredDraftCount: 0, submittedDraftCount: 0, createdAt: NOW, updatedAt: NOW,
      approval: { state: "partially-signed", requiredSigners: ["user", "drew"], signedCurrent: ["drew"] }
    },
    version: { version: 3, versionEventId: "v3", contentHash: "3".repeat(64), author: "drew", content: "# Plan", createdAt: NOW, signatures: [] },
    history: []
  };
  let signed = 0;
  const props: Parameters<typeof ArtifactDetailView>[0] = {
    detail, drafts: [], mode: "view", busy: false, canEdit: true, signVersion: 3, base: { version: 3 },
    showDiff: false, onStartRevise: noop, files: NO_PAPER_FILES, onSubmitRevise: async () => true, onCancelForm: noop, onSign: () => { signed += 1; },
    onShowVersion: noop, onShowDiffChange: noop, onReload: noop
  };
  const button = (testId: string) => renderer.root.findAll(({ type, props }) => type === "button" && props["data-testid"] === testId)[0];
  const draw = (more: Partial<typeof props>): JSX.Element => <TooltipProvider><ArtifactDetailView {...props} {...more} /></TooltipProvider>;
  let renderer!: ReactTestRenderer;
  await act(async () => { renderer = create(draw({ signVersion: undefined, publish: { problems: [], act: noop } })); });
  assert.deepEqual([Boolean(button("paper-publish")), Boolean(button("paper-sign"))], [true, false]);
  await act(async () => renderer.update(draw({})));
  assert.equal(button("paper-publish"), undefined);
  button("paper-sign")!.props.onClick();
  assert.equal(signed, 0, "a second press on Publish");
  await act(async () => { await new Promise((done) => setTimeout(done, SETTLES_MS + 50)); });
  button("paper-sign")!.props.onClick();
  assert.equal(signed, 1);
  await act(async () => renderer.update(draw({ signVersion: undefined })));
  assert.equal(button("paper-sign"), undefined, "once she has signed");
  await act(async () => renderer.unmount());
});
