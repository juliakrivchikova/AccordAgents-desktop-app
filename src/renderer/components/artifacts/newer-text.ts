import { useRef, useState } from "react";

import { ARTIFACT_USER_MEMBER, type ArtifactReadResult, type PublishedArtifactReadResult } from "../../../shared/types";
import { markPaperShown } from "./paper-memory";

/** What came out since the version on screen: the Draft beside it, or the version that took its place. */
export interface NewerText {
  kind: "draft" | "version";
  version: number;
  /** What changed, in its author's words. */
  note?: string;
}

/** The version on screen was in force when the User opened it: what came out since is told once of each kind. */
interface StayedOn {
  artifactId: string;
  version: number;
  told?: NewerText["kind"];
}

/** None of a paper from a server of before statuses, which shows its newest text by itself. */
export function newerThan({ summary: { headVersion, paper, archivedAt }, version: { version }, history }: PublishedArtifactReadResult): NewerText | undefined {
  if (!paper || archivedAt || version >= headVersion) return undefined;
  const inForce = paper.inForce?.version ?? 0;
  const newer = version < inForce ? { kind: "version" as const, version: inForce } : { kind: "draft" as const, version: headVersion };
  const note = history?.find((one) => one.version === newer.version)?.note;
  return { ...newer, ...(note ? { note } : {}) };
}

/** Which version she stays on while another is written: the one in force, from when she opened it. */
function stayedOn(before: StayedOn | undefined, detail: ArtifactReadResult | undefined): StayedOn | undefined {
  if (detail?.lifecycle !== "published" || !detail.summary.paper) return undefined;
  const { summary: { id: artifactId, paper }, version: { version } } = detail;
  const told = newerThan(detail)?.kind;
  const isSame = before?.artifactId === artifactId && before.version === version;
  // Its Draft is gone: another one is told of anew.
  if (isSame) return told || !before.told ? before : { artifactId, version };
  // Picked over a Draft that she knows of.
  return version === paper.inForce?.version ? { artifactId, version, ...(told ? { told } : {}) } : undefined;
}

const keyOf = (stayed: StayedOn | undefined): string | undefined => stayed && `${stayed.artifactId} ${stayed.version}`;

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

/**
 * A version the User reads stays on screen when a member begins the next
 * Draft or publishes it, until she opens that (the User, 2027-01-01).
 * `isRead`: its text is on screen, not an edit of it or a proposal.
 */
export function useNewerText(detail: ArtifactReadResult | undefined, isRead: boolean): NewerTextState {
  const [stayed, setStayed] = useState<StayedOn>();
  const now = stayedOn(stayed, detail);
  if (now !== stayed) setStayed(now);
  const onScreen = useRef<StayedOn>();
  onScreen.current = isRead ? now : undefined;
  /** The one she asked the newest text instead of, until that is on screen. */
  const left = useRef<string>();
  if (left.current !== keyOf(now)) left.current = undefined;
  const newer = now && detail?.lifecycle === "published" ? newerThan(detail) : undefined;
  const stay = (): void => {
    if (!now || !newer || detail?.lifecycle !== "published") return;
    setStayed({ ...now, told: newer.kind });
    // What is new in the other is marked against this one.
    markPaperShown(now.artifactId, detail.version.versionEventId);
  };
  return {
    newer,
    isAsked: isRead && newer !== undefined && newer.kind !== now?.told && now?.told !== "version",
    stay,
    keepsFrom: (next) => {
      const held = onScreen.current;
      if (!held || left.current !== undefined || next.lifecycle !== "published" || held.artifactId !== next.summary.id) return undefined;
      const { version: { version, author }, summary: { paper } } = next;
      // Her own edit, or an answer of hers, is what she means to read.
      return paper && version > held.version && author !== ARTIFACT_USER_MEMBER ? held.version : undefined;
    },
    release: () => { left.current = keyOf(now); }
  };
}
