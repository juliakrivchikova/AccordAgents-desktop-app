import { useEffect } from "react";
import type { ArtifactDraftView, ArtifactError, ArtifactReadResult } from "../../../shared/types";

export function useArtifactDraftSelectionGuard(args: {
  detail: ArtifactReadResult | undefined;
  drafts: ArtifactDraftView[];
  draftsFor: string | undefined;
  draftError: ArtifactError | undefined;
  selectedDraftId: string | undefined;
  setSelectedDraftId: (draftId: string | undefined) => void;
}): void {
  const { detail, drafts, draftsFor, draftError, selectedDraftId, setSelectedDraftId } = args;
  // A picked draft whose id is gone from a trusted list falls back to the version view.
  // Withdrawing or superseding a draft does NOT remove it: the server keeps the row
  // (state becomes "withdrawn"/"superseded") and listDrafts returns every state, so the
  // picker still offers them and this guard must not treat them as gone. It must also
  // not fire on a list we cannot trust — a failed listArtifactDrafts reports an empty
  // array alongside draftError, and the published list lands after `detail` does.
  useEffect(() => {
    if (!selectedDraftId || !detail || draftError) {
      return;
    }
    const collecting = detail.lifecycle === "collecting_drafts";
    if (!collecting && draftsFor !== detail.summary.id) {
      return;
    }
    const available = collecting ? detail.drafts : drafts;
    if (!available.some((draft) => draft.id === selectedDraftId)) {
      setSelectedDraftId(undefined);
    }
  }, [detail, drafts, draftsFor, draftError, selectedDraftId]);
}
