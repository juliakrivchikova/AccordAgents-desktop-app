import type { Dispatch, MutableRefObject, SetStateAction } from "react";
import type { ArtifactError, ArtifactReadResult, ArtifactVersionContent } from "../../../shared/types";
import type { ArtifactCompareState } from "./artifact-detail";
import type { ArtifactAccessValues } from "./artifact-forms";
import type { ArtifactListStatus } from "./artifact-list-tabs";

export type PanelMode = "view" | "create" | "revise";

interface ArtifactMutationsArgs {
  conversationId: string;
  detail: ArtifactReadResult | undefined;
  viewVersion: number | undefined;
  reviseBase: number;
  reviseIdentity: { versionEventId: string; contentHash: string } | undefined;
  renameValue: string;
  compareGeneration: MutableRefObject<number>;
  loadDetail: (artifactId: string, version?: number) => Promise<ArtifactReadResult | undefined>;
  clearTransient: () => void;
  setBusy: Dispatch<SetStateAction<boolean>>;
  setError: Dispatch<SetStateAction<ArtifactError | undefined>>;
  setStaleCurrent: Dispatch<SetStateAction<ArtifactVersionContent | undefined>>;
  setViewVersion: Dispatch<SetStateAction<number | undefined>>;
  setReviseBase: Dispatch<SetStateAction<number>>;
  setReviseIdentity: Dispatch<SetStateAction<{ versionEventId: string; contentHash: string } | undefined>>;
  setAccessOpen: Dispatch<SetStateAction<boolean>>;
  setMode: Dispatch<SetStateAction<PanelMode>>;
  setSelectedDraftId: Dispatch<SetStateAction<string | undefined>>;
  setShowDiff: Dispatch<SetStateAction<boolean>>;
  setCompare: Dispatch<SetStateAction<ArtifactCompareState | undefined>>;
  setDetail: Dispatch<SetStateAction<ArtifactReadResult | undefined>>;
  setRenaming: Dispatch<SetStateAction<boolean>>;
  setListStatus: Dispatch<SetStateAction<ArtifactListStatus>>;
}

/** The actions that change an artifact through the bridge: revise, rename, sign, access and archive. */
export function useArtifactMutations(args: ArtifactMutationsArgs) {
  const {
    detail, viewVersion, reviseBase, reviseIdentity, renameValue, compareGeneration, loadDetail, clearTransient,
    setBusy, setError, setStaleCurrent, setViewVersion, setReviseBase, setReviseIdentity, setAccessOpen, setMode,
    setSelectedDraftId, setShowDiff, setCompare, setDetail, setRenaming, setListStatus
  } = args;
  async function run<T>(action: () => Promise<{ ok: true; value: T } | { ok: false; error: ArtifactError }>): Promise<T | undefined> {
    setBusy(true);
    clearTransient();
    try {
      const result = await action();
      if (!result.ok) {
        setError(result.error);
        if (result.error.code === "stale_version") {
          setStaleCurrent(result.error.current);
        }
        return undefined;
      }
      return result.value;
    } catch (caught) {
      setError({ code: "invalid_request", message: caught instanceof Error ? caught.message : String(caught) });
      return undefined;
    } finally {
      setBusy(false);
    }
  }
  async function startRevise(): Promise<void> {
    if (!detail || detail.lifecycle !== "published" || detail.summary.archivedAt) {
      return;
    }
    // Revisions build on the head; if an older version is on screen, load head first.
    if (detail.version.version !== detail.summary.headVersion) {
      const head = await loadDetail(detail.summary.id);
      if (!head || head.lifecycle !== "published" || head.summary.id !== detail.summary.id) {
        return;
      }
      setViewVersion(undefined);
      setReviseBase(head.summary.headVersion);
      setReviseIdentity(head.version);
      clearTransient();
      setAccessOpen(false);
      setMode("revise");
      return;
    }
    setReviseBase(detail.summary.headVersion);
    setReviseIdentity(detail.version);
    clearTransient();
    setAccessOpen(false);
    setMode("revise");
  }
  async function submitRevise(content: string, note: string | undefined): Promise<void> {
    if (!detail || detail.lifecycle !== "published" || detail.summary.archivedAt) {
      return;
    }
    const value = await run(() => window.consensus.reviseArtifact({
      conversationId: args.conversationId,
      artifactId: detail.summary.id,
      baseVersion: reviseBase,
      baseVersionEventId: reviseIdentity?.versionEventId,
      baseContentHash: reviseIdentity?.contentHash,
      content,
      note
    }));
    if (value) {
      setMode("view");
      setViewVersion(undefined);
      setSelectedDraftId(undefined);
      setShowDiff(false);
      setCompare(undefined);
      compareGeneration.current += 1;
      setDetail(value);
      void loadDetail(value.summary.id);
    }
  }
  async function submitRename(): Promise<void> {
    if (!detail || detail.summary.archivedAt) {
      return;
    }
    const value = await run(() => window.consensus.renameArtifact({
      conversationId: args.conversationId,
      artifactId: detail.summary.id,
      newName: renameValue
    }));
    if (value) {
      setRenaming(false);
      void loadDetail(detail.summary.id, viewVersion);
    }
  }
  async function submitSign(): Promise<void> {
    if (!detail || detail.lifecycle !== "published" || detail.summary.archivedAt) {
      return;
    }
    const value = await run(() => window.consensus.signArtifact({
      conversationId: args.conversationId,
      artifactId: detail.summary.id,
      version: detail.version.version,
      versionEventId: detail.version.versionEventId,
      contentHash: detail.version.contentHash
    }));
    if (value) {
      void loadDetail(detail.summary.id, viewVersion);
    }
  }
  async function submitAccess(values: ArtifactAccessValues): Promise<boolean> {
    if (!detail || detail.summary.archivedAt) {
      return false;
    }
    const value = await run(() => window.consensus.updateArtifactAccess({
      conversationId: args.conversationId,
      artifactId: detail.summary.id,
      ...values
    }));
    if (value) {
      setDetail((current) => current && current.summary.id === value.id ? { ...current, summary: value } : current);
      void loadDetail(detail.summary.id, viewVersion);
      return true;
    }
    void loadDetail(detail.summary.id, viewVersion);
    return false;
  }
  async function submitArchived(archived: boolean): Promise<void> {
    if (!detail) {
      return;
    }
    const value = await run(() => window.consensus.setArtifactArchived({
      conversationId: args.conversationId,
      artifactId: detail.summary.id,
      archived
    }));
    if (value) {
      setListStatus(archived ? "archived" : "active");
      setMode("view");
      setRenaming(false);
      setAccessOpen(false);
      clearTransient();
      setDetail((current) => current && current.summary.id === value.id ? { ...current, summary: value } : current);
      void loadDetail(detail.summary.id, viewVersion);
    }
  }
  return { run, startRevise, submitRevise, submitRename, submitSign, submitAccess, submitArchived };
}
