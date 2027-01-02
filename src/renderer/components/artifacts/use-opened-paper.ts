import { useCallback, useEffect, useRef, useState } from "react";

import type { OnScreenSince } from "../../../shared/newerText";
import type { ArtifactDraftView, ArtifactError, ArtifactReadResult, PublishedArtifactReadResult } from "../../../shared/types";
import type { OpenedArtifact } from "./artifact-changes";
import { loadArtifactDetail } from "./artifact-detail-loader";
import { useNewerText } from "./newer-text";
import type { PaperTextId } from "./paper-memory";

interface OpenedPaperArgs {
  conversationId: string;
  selectedId: string | undefined;
  /** Its text is read: neither edited nor a proposal is on screen over it. */
  isRead: boolean;
  /** When it came on her screen; none while it is not there. */
  since: () => OnScreenSince;
  /** What the text on screen is compared with where nothing in it is new to her; none, with nothing. */
  offered?: (detail: PublishedArtifactReadResult) => PaperTextId | undefined;
  /** Shows a version, as her pick of it does. */
  showVersion: (version: number) => void;
  setViewVersion: (version: number | undefined) => void;
  setError: (error: ArtifactError) => void;
}

/** The paper in the panel as it was read last, with its proposals, and reading it again. */
export function useOpenedPaper({ conversationId, selectedId, isRead, since, offered, showVersion, setViewVersion, setError }: OpenedPaperArgs) {
  const [detail, setDetail] = useState<OpenedArtifact | undefined>(undefined);
  const [drafts, setDrafts] = useState<ArtifactDraftView[]>([]);
  const [draftError, setDraftError] = useState<ArtifactError | undefined>(undefined);
  // Which artifact the loaded `drafts` list belongs to. The published-lifecycle list
  // arrives one IPC round trip after `detail`, so an id alone cannot say "loaded".
  const [draftsFor, setDraftsFor] = useState<string | undefined>(undefined);
  const generations = useRef(0);
  const selected = useRef(selectedId);
  selected.current = selectedId;
  const newerText = useNewerText(detail, isRead, since, showVersion);
  const keepsFrom = useRef(newerText.keepsFrom);
  keepsFrom.current = newerText.keepsFrom;
  const offers = useRef(offered);
  offers.current = offered;

  const dropReads = useCallback(() => { generations.current += 1; }, []);
  useEffect(() => dropReads, [dropReads]);
  const forgetDrafts = useCallback(() => {
    setDrafts([]);
    setDraftsFor(undefined);
    setDraftError(undefined);
  }, []);

  const loadDetail = useCallback(async (artifactId: string, version?: number): Promise<OpenedArtifact | undefined> => {
    // She opened another one while something of this one was being done.
    if (artifactId !== selected.current) return undefined;
    const generation = ++generations.current;
    return loadArtifactDetail({
      bridge: window.consensus,
      conversationId,
      artifactId,
      version,
      isCurrent: () => generation === generations.current,
      offered: (read) => offers.current?.(read),
      staysFor: (newest) => {
        const kept = keepsFrom.current(newest);
        if (kept === undefined) return false;
        // Read again as what it is now, a version with a newer text beside it.
        setViewVersion(kept);
        return true;
      },
      callbacks: {
        onReadError: (nextError) => {
          setDetail(undefined);
          forgetDrafts();
          setError(nextError);
        },
        onDetail: (read: ArtifactReadResult) => {
          setDetail(read);
          // The newest text is followed, not held by its number.
          if (read.lifecycle === "published" && version === read.summary.headVersion) setViewVersion(undefined);
        },
        onDrafts: (nextDrafts, nextError) => {
          // A failed list arrives as an empty array. Keeping the drafts already on hand
          // means the reader does not lose the draft they are reading to a transient IPC
          // failure; the error banner reports it and Retry reloads the list.
          setDrafts((current) => nextError ? current : nextDrafts);
          setDraftsFor(artifactId);
          setDraftError(nextError);
        }
      }
    });
  }, [conversationId, forgetDrafts, setViewVersion, setError]);

  return { detail, setDetail, drafts, draftsFor, draftError, loadDetail, dropReads, forgetDrafts, newerText };
}
