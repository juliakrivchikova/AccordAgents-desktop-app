import { useContext, useState } from "react";
import { useOnScreenSince } from "@/components/content/use-on-screen-since";
import { artifactReading } from "../../shared/artifactReading";
import { isAskedOf, keptVersion, newerThan, stayedOn, staysWith, type NewerText, type OnScreenSince, type PaperOnScreen, type StayedOn } from "../../shared/newerText";
import { versionsOfState } from "../../shared/paperSummary";
import { ScreenContext } from "../app/nav";
import type { FoundDocument, PaperText } from "./read-document";

/** What she has open of a paper: its newest text, or the version she stays on while the next one is written. */
interface Opened {
  /** The paper as it was read last. */
  of: FoundDocument;
  /** The same with the text that is on screen. */
  shown: FoundDocument;
  stayed?: StayedOn;
}

/** A text as the rules shared with the computer read it. */
const onScreen = ({ state, reading: { paper, head }, version }: FoundDocument): PaperOnScreen | undefined => {
  const listed = versionsOfState(state);
  const shown = head && listed.find((one) => one.version === version);
  return shown && { summary: { ...state.record, paper }, version: shown, history: listed };
};

const showing = (of: FoundDocument, { version, content, marks }: PaperText, stayed?: StayedOn, since?: OnScreenSince): Opened => {
  const shown = version === of.version ? of : { ...of, version, content, marks, reading: artifactReading(of.state, version) };
  return { of, shown, stayed: stayedOn(stayed, onScreen(shown), since) };
};

export const firstOpened = (found: FoundDocument): Opened => showing(found, found);

/** The paper was read again. A version on screen stays there, as it was, until she opens the newer text herself; one that came while she was not reading takes its place, and where the paper was put back to an earlier version that one does. */
export const readAgain = ({ of, shown, stayed }: Opened, found: FoundDocument, since: OnScreenSince): Opened => {
  const next = onScreen(found);
  const isThere = found.state.projection.some(({ version, versionEventId }) => version === shown.version && versionEventId === shown.reading.head?.versionEventId);
  if (!next || !isThere) return firstOpened(found);
  // The Draft on screen came out as it is, and the next one was begun before this phone read of it: she is on that version.
  const { inForce } = found;
  const isOut = !stayed && inForce?.version === shown.version;
  const text = isOut ? { ...inForce, marks: { ...inForce.marks, locks: shown.marks.locks } } : shown;
  const held = isOut ? { artifactId: next.summary.id, version: shown.version } : stayed;
  return showing(found, shown.version !== of.version || keptVersion(held, next, since) !== undefined ? text : found, held, since);
};

/** What came out since the version on screen, and its text. In an archived paper it is the way there alone. */
export const newerIn = ({ of, shown, stayed }: Opened): (NewerText & { text: PaperText; isAsked: boolean }) | undefined => {
  const read = stayed && onScreen(shown);
  const newer = read && newerThan(shown.version, { ...read, summary: { ...read.summary, archivedAt: undefined } });
  const text = newer && [of, of.inForce].find((one) => one?.version === newer.version);
  return text && { ...newer, text, isAsked: !read.summary.archivedAt && isAskedOf(stayed, newer) };
};

/** She reads on what is on screen, and is not asked that again. */
export const stayedWith = (opened: Opened, told: NewerText["kind"]): Opened => (opened.stayed ? { ...opened, stayed: staysWith(opened.stayed, told) } : opened);

export const openedNewer = (opened: Opened): Opened => showing(opened.of, newerIn(opened)?.text ?? opened.of, opened.stayed);

export interface Newer extends NewerText {
  text: PaperText;
  /** She is asked which of the two she reads on. */
  isAsked: boolean;
  stay: () => void;
  open: () => void;
}

/** The text on screen of a paper that is read again and again, and what came out since it was opened. */
export const useOpenedText = (found: FoundDocument): { shown: FoundDocument; newer?: Newer } => {
  const since = useOnScreenSince(useContext(ScreenContext).top);
  const [kept, setOpened] = useState(() => firstOpened(found));
  const opened = kept.of === found ? kept : readAgain(kept, found, since());
  if (opened !== kept) setOpened(opened);
  const newer = newerIn(opened);
  return {
    shown: opened.shown,
    ...(newer ? { newer: { ...newer, stay: () => setOpened((now) => stayedWith(now, newer.kind)), open: () => setOpened(openedNewer) } } : {})
  };
};
