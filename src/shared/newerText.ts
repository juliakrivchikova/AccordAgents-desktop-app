import { ALLOWED_CHANGE_NOTE } from "./lockedChange";
import { ARTIFACT_USER_MEMBER, type ArtifactSummary, type ArtifactVersionMeta } from "./types";

/**
 * A version the User reads stays on screen when a member begins the next
 * Draft or publishes it, until she opens that (the User, 2027-01-01). She is
 * asked once of each kind, in a window, which of the two she reads on; then a
 * line stands over the text. The same rules on her computer and her phone:
 *
 * 1. `stayedOn` with every read and every version she opens: what is held.
 * 2. `keptVersion` as a newer text arrives: the version to go on showing.
 * 3. `newerThan` what is shown: the line, and while `isAskedOf`, the window.
 * 4. "Stay" keeps `{ ...stayed, told: newer.kind }`; opening the newer text
 *    shows it, and `stayedOn` forgets the rest.
 */

/** What came out since the version on screen: the Draft beside it, or the version that took its place. */
export interface NewerText {
  kind: "draft" | "version";
  version: number;
  /** What changed, in its author's words. */
  note?: string;
  /** She made it herself: nobody has to tell her. */
  isHers?: true;
}

/** The version on screen was in force when the User opened it: what came out since is told once of each kind. */
export interface StayedOn {
  artifactId: string;
  version: number;
  told?: NewerText["kind"];
}

type ListedText = Pick<ArtifactVersionMeta, "version" | "author" | "note" | "draft"> & {
  /** Who made it a version, where this device knows. */
  publishedBy?: string;
};

/** The version on screen, and its paper as it stands now. */
export interface PaperOnScreen {
  summary: Pick<ArtifactSummary, "id" | "headVersion" | "paper" | "archivedAt">;
  version: ListedText;
  history?: readonly ListedText[];
}

/** Her own edit, a Draft that her answer began or her Allow changed, a version she published: what she means to read. */
const isHers = ({ author, draft, note, publishedBy }: ListedText): boolean =>
  author === ARTIFACT_USER_MEMBER || publishedBy === ARTIFACT_USER_MEMBER || (draft === true && note === ALLOWED_CHANGE_NOTE);

/** None of a paper from a server of before statuses, which shows its newest text by itself. */
export function newerThan({ summary: { headVersion, paper, archivedAt }, version: { version }, history }: PaperOnScreen): NewerText | undefined {
  if (!paper || archivedAt || version >= headVersion) return undefined;
  const inForce = paper.inForce?.version ?? 0;
  const newer = version < inForce ? { kind: "version" as const, version: inForce } : { kind: "draft" as const, version: headVersion };
  const listed = history?.find((one) => one.version === newer.version);
  return { ...newer, ...(listed?.note ? { note: listed.note } : {}), ...(listed && isHers(listed) ? { isHers: true } : {}) };
}

/** Which version she stays on while another is written: the one in force, from when she opened it. The same object while nothing changes. */
export function stayedOn(before: StayedOn | undefined, shown: PaperOnScreen | undefined): StayedOn | undefined {
  if (!shown?.summary.paper) return undefined;
  const { summary: { id: artifactId, paper }, version: { version } } = shown;
  const told = newerThan(shown)?.kind;
  const isSame = before?.artifactId === artifactId && before.version === version;
  // Its Draft is gone: another one is told of anew.
  if (isSame) return told || !before.told ? before : { artifactId, version };
  // Picked over a Draft that she knows of.
  return version === paper.inForce?.version ? { artifactId, version, ...(told ? { told } : {}) } : undefined;
}

/** Whether the window asks her: never of what is hers, and after one about a version there is no other, v3 only changes the line. */
export const isAskedOf = (stayed: StayedOn | undefined, newer: NewerText | undefined): boolean =>
  newer !== undefined && !newer.isHers && newer.kind !== stayed?.told && stayed?.told !== "version";

/** The version that stays on screen as `next` comes; none, that takes its place. */
export function keptVersion(stayed: StayedOn | undefined, { version, summary: { id, paper } }: PaperOnScreen): number | undefined {
  return stayed && stayed.artifactId === id && paper && version.version > stayed.version && !isHers(version) ? stayed.version : undefined;
}
