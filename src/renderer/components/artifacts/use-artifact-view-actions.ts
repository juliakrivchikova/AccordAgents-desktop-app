import type { Dispatch, MutableRefObject, SetStateAction } from "react";
import type { ArtifactError, ArtifactReadResult } from "../../../shared/types";
import type { ArtifactCompareState } from "./artifact-detail";
import { loadArtifactDiff } from "./artifact-diff-loader";

interface ArtifactViewActionsArgs {
  conversationId: string;
  detail: ArtifactReadResult | undefined;
  compareGeneration: MutableRefObject<number>;
  /** Stops a pending open-by-focus; the focus hook that owns it is created from these actions. */
  cancelFocusWait: () => void;
  loadDetail: (artifactId: string, version?: number) => Promise<ArtifactReadResult | undefined>;
  setSelectedDraftId: Dispatch<SetStateAction<string | undefined>>;
  setViewVersion: (version: number | undefined) => void;
  setShowDiff: Dispatch<SetStateAction<boolean>>;
  setCompare: Dispatch<SetStateAction<ArtifactCompareState | undefined>>;
  setDiffBusy: Dispatch<SetStateAction<boolean>>;
  setError: Dispatch<SetStateAction<ArtifactError | undefined>>;
}

/** What is on screen of the open artifact: a version, a draft, or the changes against the previous version. */
export function useArtifactViewActions(args: ArtifactViewActionsArgs) {
  const {
    detail, compareGeneration, loadDetail, setSelectedDraftId, setViewVersion, setShowDiff, setCompare,
    setDiffBusy, setError
  } = args;
  // One version on screen (none: the head), with no draft or comparison over it.
  function pinVersion(target: number | undefined): void {
    setSelectedDraftId(undefined);
    setViewVersion(target);
    setShowDiff(false);
    setCompare(undefined);
    compareGeneration.current += 1;
    setDiffBusy(false);
  }
  function showVersion(version: number): void {
    if (!detail) {
      return;
    }
    const target = version === detail.summary.headVersion ? undefined : version;
    args.cancelFocusWait();
    pinVersion(target);
    void loadDetail(detail.summary.id, target);
  }
  function showDraft(draftId: string): void {
    args.cancelFocusWait();
    setSelectedDraftId(draftId);
    // Drop any older-version pin, so the refresh effect stops re-reading that version
    // underneath the draft and dismissing the draft returns the reader to the head.
    setViewVersion(undefined);
    setShowDiff(false);
    setCompare(undefined);
    compareGeneration.current += 1;
    setDiffBusy(false);
  }
  function changeShowDiff(nextShowDiff: boolean): void {
    if (!detail || detail.lifecycle !== "published") {
      return;
    }
    args.cancelFocusWait();
    const generation = ++compareGeneration.current;
    setShowDiff(nextShowDiff);
    setCompare(undefined);
    if (!nextShowDiff || detail.version.version <= 1) {
      setDiffBusy(false);
      return;
    }
    const { version: toVersion, versionEventId: toRevision } = detail.version;
    const fromVersion = toVersion - 1;
    setDiffBusy(true);
    void loadArtifactDiff({
      bridge: window.consensus,
      conversationId: args.conversationId,
      artifactId: detail.summary.id,
      fromVersion,
      toVersion,
      isCurrent: () => generation === compareGeneration.current
    }).then((result) => {
      if (generation !== compareGeneration.current || !result) {
        return;
      }
      setDiffBusy(false);
      if (!result.ok) {
        setError(result.error);
        setCompare({ fromVersion, toVersion, toRevision });
        return;
      }
      setCompare({ fromVersion, toVersion, toRevision, diff: result.value.diff });
    });
  }
  return { pinVersion, showVersion, showDraft, changeShowDiff };
}
