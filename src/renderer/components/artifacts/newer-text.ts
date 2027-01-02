import { useRef, useState } from "react";

import { isAskedOf, keptVersion, newerThan, stayedOn, type NewerText, type StayedOn } from "../../../shared/newerText";
import type { ArtifactReadResult } from "../../../shared/types";
import { markPaperShown } from "./paper-memory";

export interface NewerTextState {
  /** It came out while she had the version on screen. */
  newer?: NewerText;
  /** She is asked which of the two she reads on. */
  isAsked: boolean;
  /** She reads on what is on screen. */
  stay: () => void;
  /** The version that stays on screen when this one comes out; none, it takes its place. */
  keepsFrom: (next: ArtifactReadResult) => number | undefined;
  /** She asked for the newest text herself. */
  release: () => void;
}

/** The version the User reads stays on screen as the next one is written (newerText.ts). `isRead`: its text is on screen, not an edit of it or a proposal. */
export function useNewerText(detail: ArtifactReadResult | undefined, isRead: boolean): NewerTextState {
  const shown = detail?.lifecycle === "published" ? detail : undefined;
  const [stayed, setStayed] = useState<StayedOn>();
  const now = stayedOn(stayed, shown);
  if (now !== stayed) setStayed(now);
  const onScreen = useRef<StayedOn>();
  onScreen.current = isRead ? now : undefined;
  /** What was on screen as she asked for the newest text, until that is read. */
  const left = useRef<ArtifactReadResult>();
  if (left.current !== detail) left.current = undefined;
  const newer = now && shown && newerThan(shown);
  const stay = (): void => {
    if (!now || !newer || !shown) return;
    setStayed({ ...now, told: newer.kind });
    // What is new in the other is marked against this one.
    markPaperShown(now.artifactId, shown.version.versionEventId);
  };
  return {
    newer,
    isAsked: isRead && isAskedOf(now, newer),
    stay,
    keepsFrom: (next) => (left.current === undefined && next.lifecycle === "published" ? keptVersion(onScreen.current, next) : undefined),
    release: () => { left.current = detail; }
  };
}
