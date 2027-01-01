import type { AppBridge, ArtifactDraftView, ArtifactError, ArtifactReadResult, ArtifactResult, CollectingArtifactReadResult, PublishedArtifactReadResult } from "../../../shared/types";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { loadArtifactDetail } from "./artifact-detail-loader";
import type { PaperFiles } from "./use-paper-files";

/** The artifacts panel's source with the parts it is cut into, read as one
 *  text, for the tests that check what the panel's code does. */
export function artifactsPanelSource(): string {
  return [
    "artifacts-panel.tsx", "artifacts-panel-header.tsx", "artifacts-panel-props.ts", "artifact-panel-view.ts",
    "artifact-error-banner.tsx", "artifact-list-tabs.tsx", "use-artifact-access-dismiss.ts",
    "use-artifact-draft-selection-guard.ts", "use-artifact-mutations.ts", "use-artifact-view-actions.ts"
  ].map((file) => readFileSync(resolve("src/renderer/components/artifacts", file), "utf8")).join("\n");
}

/** A paper without files, for the tests of its text. */
export const NO_PAPER_FILES: PaperFiles = {
  files: [], adding: [], isEdited: false, add: async () => [], takeOut: () => undefined, endEdit: async () => undefined
};

/** No proposal is read in these tests. */
export const readArtifactDraft: AppBridge["readArtifactDraft"] = async () => ({ ok: false, error: { code: "not_found", message: "none" } });

export const NOW = "2026-07-13T12:00:00.000Z";

export function collectingDetail(): CollectingArtifactReadResult {
  return {
    lifecycle: "collecting_drafts",
    summary: {
      id: "artifact-1",
      conversationId: "chat-1",
      name: "Draft collection",
      owner: "owner",
      contributors: ["author-two"],
      labels: [],
      lifecycle: "collecting_drafts",
      headVersion: 0,
      draftRosterRevision: 0,
      requiredDraftCount: 2,
      submittedDraftCount: 2,
      createdAt: NOW,
      updatedAt: NOW,
      approval: { state: "none-required", requiredSigners: [], signedCurrent: [] }
    },
    allowedDraftAuthors: ["owner", "author-two"],
    requiredDraftAuthors: ["owner", "author-two"],
    audiencePolicyByAuthor: {
      owner: { allowedReaders: [], requiredReaders: [] },
      "author-two": { allowedReaders: ["owner"], requiredReaders: ["owner"] }
    },
    drafts: [
      {
        id: "draft-f",
        artifactId: "artifact-1",
        author: "owner",
        state: "submitted",
        editRevision: 1,
        createdAt: NOW,
        updatedAt: NOW,
        submittedAt: NOW,
        hasContent: true,
        content: "OWNER DRAFT BODY",
        readers: [],
        effectiveReaders: ["user", "owner"]
      },
      {
        id: "draft-p",
        artifactId: "artifact-1",
        author: "author-two",
        state: "submitted",
        editRevision: 1,
        createdAt: NOW,
        updatedAt: NOW,
        submittedAt: NOW,
        hasContent: true,
        content: "AUTHOR TWO DRAFT BODY",
        readers: ["owner"],
        effectiveReaders: ["user", "author-two", "owner"]
      }
    ],
    missingRequiredAuthors: [],
    readyToPublish: true
  };
}

export interface ArtifactSwitchState {
  detail?: ArtifactReadResult;
  drafts: ArtifactDraftView[];
  draftError?: ArtifactError;
  readError?: ArtifactError;
}

export async function artifactSwitch(
  firstArchiveRead: Promise<ArtifactResult<ArtifactDraftView[]>>
): Promise<{
  state: ArtifactSwitchState;
  firstLoad: Promise<void>;
  select: (artifactId: string) => Promise<void>;
}> {
  let firstARead = true;
  let generation = 0;
  const state: ArtifactSwitchState = { drafts: [] };
  const details = {
    "artifact-a": publishedDetail("artifact-a", "Artifact A", "ARTIFACT A BODY", true),
    "artifact-b": publishedDetail("artifact-b", "Artifact B", "ARTIFACT B BODY", false)
  };
  const bridge: Pick<AppBridge, "readArtifact" | "listArtifactDrafts" | "readArtifactDraft"> = {
    readArtifactDraft,
    readArtifact: async ({ artifactId }) => ({ ok: true, value: details[artifactId as keyof typeof details] }),
    listArtifactDrafts: async ({ artifactId }) => {
      if (artifactId === "artifact-a" && firstARead) {
        firstARead = false;
        return firstArchiveRead;
      }
      return { ok: true, value: artifactId === "artifact-a" ? [publishedDraft()] : [] };
    }
  };
  const select = async (artifactId: string): Promise<void> => {
    const selectedGeneration = ++generation;
    await loadArtifactDetail({
      bridge,
      conversationId: "chat-1",
      artifactId,
      isCurrent: () => selectedGeneration === generation,
      callbacks: {
        onReadError: (error) => {
          state.detail = undefined;
          state.drafts = [];
          state.draftError = undefined;
          state.readError = error;
        },
        onDetail: (detail) => { state.detail = detail; },
        onDrafts: (drafts, error) => {
          state.drafts = drafts;
          state.draftError = error;
        }
      }
    });
  };
  const firstLoad = select("artifact-a");
  await flush();
  return {
    state,
    firstLoad,
    select
  };
}

export function publishedDetail(
  id: string,
  name: string,
  content: string,
  withSources: boolean
): PublishedArtifactReadResult {
  return {
    lifecycle: "published",
    summary: {
      id,
      conversationId: "chat-1",
      name,
      owner: "user",
      contributors: [],
      labels: [],
      lifecycle: "published",
      headVersion: 1,
      draftRosterRevision: 0,
      requiredDraftCount: withSources ? 1 : 0,
      submittedDraftCount: withSources ? 1 : 0,
      createdAt: NOW,
      updatedAt: NOW,
      approval: { state: "none-required", requiredSigners: [], signedCurrent: [] }
    },
    version: { version: 1, versionEventId: "fixture-content-version-1", contentHash: "1".repeat(64), author: "user", content, createdAt: NOW, signatures: [] },
    history: [],
    sources: withSources ? [{
      draftId: "draft-a",
      author: "author-two",
      submittedAt: NOW,
      contentHash: "a".repeat(64),
      disposition: "considered"
    }] : undefined
  };
}

export function publishedDraft(): ArtifactDraftView {
  return {
    id: "draft-a",
    artifactId: "artifact-a",
    author: "author-two",
    state: "submitted",
    editRevision: 1,
    createdAt: NOW,
    updatedAt: NOW,
    submittedAt: NOW,
    hasContent: true,
    content: "ARTIFACT A DRAFT",
    readers: ["owner"],
    effectiveReaders: ["user", "author-two", "owner"]
  };
}

export function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void;
  return { promise: new Promise<T>((done) => { resolve = done; }), resolve };
}

export async function flush(): Promise<void> {
  await new Promise<void>((resolve) => setImmediate(resolve));
}
