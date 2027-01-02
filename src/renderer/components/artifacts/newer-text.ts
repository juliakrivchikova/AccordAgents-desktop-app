import { useEffect, useRef, useState } from "react";

import { isAskedOf, keptVersion, newerThan, stayedOn, staysWith, type NewerText, type OnScreenSince, type StayedOn } from "../../../shared/newerText";
import type { ArtifactReadResult } from "../../../shared/types";
import { storedValue } from "../../lib/stored-value";
import { markPaperShown } from "./paper-memory";

/** What the User said to a newer text, for the other window that has the paper open. */
interface NewerAnswer extends Pick<NewerText, "kind" | "version"> {
  isOpened: boolean;
  at: number;
}

const answers = storedValue<Readonly<Record<string, NewerAnswer>>>("accordagents.papers.newerAnswers.v1", (kept) => ({ ...(kept ?? {}) as Record<string, NewerAnswer> }));

export interface NewerTextState {
  /** It came out since she opened the version on screen. */
  newer?: NewerText;
  /** She is asked which of the two she reads on. */
  isAsked: boolean;
  /** She reads on what is on screen. */
  stay: () => void;
  /** She reads on the newer one. */
  open: () => void;
  /** The version that stays on screen when this one comes out; none, it takes its place. */
  keepsFrom: (next: ArtifactReadResult) => number | undefined;
  /** She asked for the newest text herself. */
  release: () => void;
}

/** The version the User reads stays on screen as the next one is written (newerText.ts). `isRead`: its text is drawn, not an edit of it or a proposal; `since`, when that came on her screen. */
export function useNewerText(detail: ArtifactReadResult | undefined, isRead: boolean, since: () => OnScreenSince, show: (version: number) => void): NewerTextState {
  const shown = detail?.lifecycle === "published" ? detail : undefined;
  const [stayed, setStayed] = useState<StayedOn>();
  const now = stayedOn(stayed, shown, since());
  if (now !== stayed) setStayed(now);
  const onScreen = useRef<StayedOn>();
  onScreen.current = isRead ? now : undefined;
  /** What was on screen as she asked for the newest text, until that is read. */
  const left = useRef<ArtifactReadResult>();
  if (left.current !== detail) left.current = undefined;
  const newer = now && shown && newerThan(now.version, shown);
  const settle = (isOpened: boolean): void => {
    if (!now || !newer || !shown) return;
    setStayed(staysWith(now, newer.kind));
    // What is new in the other is marked against this one.
    markPaperShown(now.artifactId, shown.version.versionEventId);
    if (isOpened) show(newer.version);
  };
  const own = useRef<NewerAnswer>();
  const answer = (isOpened: boolean) => (): void => {
    if (now && newer) {
      own.current = { kind: newer.kind, version: newer.version, isOpened, at: Date.now() };
      answers.write({ ...answers.read(), [now.artifactId]: own.current });
    }
    settle(isOpened);
  };
  // Answered in the window of papers, the panel goes by that, and the other way round (the User, 2027-01-01). One from before it came is about another.
  const said = answers.use()[now?.artifactId ?? ""];
  const came = useRef<{ of: string; at: number }>();
  const of = newer && now ? `${now.artifactId} ${newer.kind} ${newer.version}` : undefined;
  if (came.current?.of !== of) came.current = of === undefined ? undefined : { of, at: Date.now() };
  const isSaid = said !== undefined && said !== own.current && newer?.kind === said.kind && newer.version === said.version && came.current !== undefined && said.at > came.current.at;
  useEffect(() => { if (isSaid && isRead) settle(said.isOpened); }, [isSaid, isRead, said?.at]);
  return {
    newer,
    isAsked: isRead && isAskedOf(now, newer),
    stay: answer(false),
    open: answer(true),
    keepsFrom: (next) => (left.current === undefined && next.lifecycle === "published" ? keptVersion(onScreen.current, next, since()) : undefined),
    release: () => { left.current = detail; }
  };
}
