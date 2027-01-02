import { ALLOWED_CHANGE_NOTE } from "./lockedChange";
import { ARTIFACT_USER_MEMBER, type ArtifactSummary, type ArtifactVersionMeta } from "./types";

/**
 * A version the User reads stays on screen when a member begins the next
 * Draft or publishes it, until she opens that (the User, 2027-01-01). She is
 * asked once of each kind, in a window, which of the two she reads on; then a
 * line stands over the text. Asked only of what comes out while she reads:
 * behind another tab, in a window she does not see or with the phone put away
 * the newer text takes its place at once, and a version she chose to stay on
 * gets the line alone (the User, 2027-01-02). The same on her computer and her phone:
 *
 * 1. `stayedOn` with every read and every version she opens: what is held, and whether the window is up.
 * 2. `keptVersion` as a newer text arrives: the version to go on showing.
 * 3. `newerThan` what is shown: the line, and while `isAskedOf`, the window.
 * 4. "Stay" keeps `staysWith`; opening the newer text shows it, and `stayedOn` forgets the rest.
 */

/** What came out since the version on screen: the Draft beside it, or the version that took its place. */
export interface NewerText {
  kind: "draft" | "version";
  version: number;
  /** When it came out; a Draft, when it was written last. */
  at?: string;
  /** What changed, in its author's words. */
  note?: string;
  /** She made it herself: nobody has to tell her. */
  isHers?: true;
}

/** The version on screen was in force when the User opened it: what came out since is told once of each kind. */
export interface StayedOn {
  artifactId: string;
  version: number;
  /** The last she knows of: she was asked, or it came while she was not reading. */
  told?: NewerText["kind"];
  /** The window is up, and stays until she has said. */
  isAsked?: true;
}

/** When the paper came on her screen, by this device's clock; none while it is not there (use-on-screen-since.ts). */
export type OnScreenSince = number | undefined;

type ListedText = Pick<ArtifactVersionMeta, "version" | "author" | "note" | "draft" | "publishedBy" | "createdAt">;

/** A paper as it stands now. */
interface ListedPaper {
  summary: Pick<ArtifactSummary, "id" | "headVersion" | "paper" | "archivedAt">;
  history?: readonly ListedText[];
}

/** The same with the version on screen. */
export interface PaperOnScreen extends ListedPaper {
  version: ListedText;
}

/** Her own edit, a Draft that her answer began or her Allow changed, a version she published: what she means to read. */
const isHers = ({ author, draft, note, publishedBy }: ListedText): boolean =>
  author === ARTIFACT_USER_MEMBER || publishedBy === ARTIFACT_USER_MEMBER || (draft === true && note === ALLOWED_CHANGE_NOTE);

/** None of a paper from a server of before statuses, which shows its newest text by itself. */
export function newerThan(version: number, { summary: { headVersion, paper, archivedAt }, history }: ListedPaper): NewerText | undefined {
  if (!paper || archivedAt || version >= headVersion) return undefined;
  const inForce = paper.inForce?.version ?? 0;
  const newer = version < inForce ? { kind: "version" as const, version: inForce } : { kind: "draft" as const, version: headVersion };
  const listed = history?.find((one) => one.version === newer.version);
  return { ...newer, ...(listed ? { at: listed.createdAt } : {}), ...(listed?.note ? { note: listed.note } : {}), ...(listed && isHers(listed) ? { isHers: true } : {}) };
}

/** Whether she was reading as it came out. */
const isReadAs = (newer: NewerText | undefined, since: OnScreenSince): boolean => since !== undefined && newer?.at !== undefined && Date.parse(newer.at) >= since;

/** Which version she stays on while another is written: the one in force, from when she opened it. The same object while nothing changes. */
export function stayedOn(before: StayedOn | undefined, shown: PaperOnScreen | undefined, since: OnScreenSince): StayedOn | undefined {
  if (!shown?.summary.paper) return undefined;
  const { summary: { id: artifactId, paper }, version: { version } } = shown;
  const newer = newerThan(version, shown);
  if (before?.artifactId !== artifactId || before.version !== version) {
    // Picked over a Draft that she knows of.
    return version === paper.inForce?.version ? { artifactId, version, ...(newer ? { told: newer.kind } : {}) } : undefined;
  }
  // Its Draft is gone: another one is told of anew.
  if (!newer) return before.told || before.isAsked ? { artifactId, version } : before;
  // After one about a version there is no other: v3 only changes the line.
  if (newer.isHers || before.isAsked || before.told === "version" || before.told === newer.kind) return before;
  return { ...before, ...(isReadAs(newer, since) ? { isAsked: true } : { told: newer.kind }) };
}

/** Whether the window asks her: never of what is hers. */
export const isAskedOf = (stayed: StayedOn | undefined, newer: NewerText | undefined): boolean => Boolean(stayed?.isAsked && newer && !newer.isHers);

/** She reads on what is on screen, and is not asked that again. */
export const staysWith = ({ artifactId, version }: StayedOn, told: NewerText["kind"]): StayedOn => ({ artifactId, version, told });

/** The version that stays on screen as `next` comes; none, that takes its place. */
export function keptVersion(stayed: StayedOn | undefined, next: PaperOnScreen, since: OnScreenSince): number | undefined {
  const { summary: { id, paper }, version } = next;
  if (!stayed || stayed.artifactId !== id || !paper || version.version <= stayed.version || isHers(version)) return undefined;
  return isReadAs(newerThan(stayed.version, next), since) ? stayed.version : undefined;
}
