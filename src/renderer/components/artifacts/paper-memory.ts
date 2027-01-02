import type { PublishedArtifactReadResult } from "../../../shared/types";
import { storedValue } from "../../lib/stored-value";

/** Papers remembered; the ones not opened for longest go first. */
const KEPT_MAX = 500;

/** A text of a paper that another can be compared with: a version, a member's proposal, or a revision no list has (a Draft as it was). */
export type PaperTextId = `version:${number}` | `proposal:${string}` | `revision:${string}`;

/** What the User had on screen of a paper, by revisions: a Draft changes under one number. */
interface Reading {
  /** The newest revision she opened, and its version. */
  head: string;
  version: number;
  /** What she had on screen before that one came. */
  since?: string;
  /** The last one that stood there for a while (useArtifactShown). */
  shown?: string;
  /** What she picked to compare with, until the next version. */
  picked?: PaperTextId;
}

const readings = storedValue<Readonly<Record<string, Reading>>>("accordagents.papers.read.v1", (kept) =>
  Object.fromEntries(Object.entries(kept ?? {}).filter(([, reading]) => typeof (reading as Partial<Reading> | null)?.head === "string")) as Record<string, Reading>);

/** The papers whose changes she has marked. Apart from what she read: only her press on Show changes moves it (the User, 2027-01-02). */
const marked = storedValue<readonly string[]>("accordagents.papers.marked.v1", (kept) => (Array.isArray(kept) ? kept.filter((id): id is string => typeof id === "string") : []));

/** The same by version numbers, as it was kept until 2027-01. */
const numbers = (key: string) => storedValue<Record<string, unknown>>(`accordagents.artifacts.${key}.v1`, (kept) => ({ ...(kept ?? {}) as object }));
const seenVersions = numbers("seenVersions");
const shownVersions = numbers("shownVersions");

function keep(artifactId: string, reading: Reading): void {
  const { [artifactId]: _, ...others } = readings.read();
  readings.write(Object.fromEntries([...Object.entries(others).slice(1 - KEPT_MAX), [artifactId, reading]]));
}

function readBefore({ summary: { id, headVersion }, history }: PublishedArtifactReadResult): string | undefined {
  const [seen, shown] = [seenVersions, shownVersions].map((versions) => Number(versions.read()[id] ?? 0));
  const last = Math.max(seen!, shown! < headVersion ? shown! : 0);
  return last > 0 && last < headVersion ? history?.find(({ version }) => version === last)?.versionEventId : undefined;
}

/** What she had on screen before the revision that is there now, or picked; the first one she opens is read as it is. */
function readingOf(detail: PublishedArtifactReadResult): Reading {
  const { summary: { id }, version: { version, versionEventId: head } } = detail;
  const before = readings.read()[id];
  if (before?.head === head) return before;
  const reading: Reading = before
    ? { head, version, since: before.shown ?? before.since, shown: before.shown, picked: before.version === version ? before.picked : undefined }
    : { head, version, since: readBefore(detail) };
  keep(id, reading);
  return reading;
}

/**
 * What the newest text she opened is compared with: what she picked; by
 * itself the version she signed last, else what she saw last (the User,
 * 2027-01-01). None: it is read as it is.
 */
export function comparedText(detail: PublishedArtifactReadResult): PaperTextId | undefined {
  const { summary: { paper }, version: { version: current }, history } = detail;
  const { head, since, picked } = readingOf(detail);
  if (picked) return picked;
  const signed = paper?.signable ? paper.signedByUser?.version : undefined;
  if (signed !== undefined && current > 1) return `version:${signed}`;
  if (since === undefined || since === head) return undefined;
  const version = history?.find(({ versionEventId }) => versionEventId === since)?.version;
  return version === undefined ? `revision:${since}` : `version:${version}`;
}

/** Whether this is the newest text of the paper she has opened: a version she reads on beside a newer one, or moves on to beside the Draft of the next, is. */
export function isNewestOpened({ summary: { id, headVersion, paper }, version: { version, versionEventId } }: PublishedArtifactReadResult): boolean {
  const opened = readings.read()[id];
  return version === headVersion || opened?.head === versionEventId || (opened !== undefined && version > opened.version && version === paper?.inForce?.version);
}

/** She wrote this text herself: nothing in it is new to her. */
export function markPaperWritten({ summary: { id }, version: { version, versionEventId: head } }: PublishedArtifactReadResult): void {
  const before = readings.read()[id];
  keep(id, { head, version, shown: head, picked: before?.version === version ? before.picked : undefined });
}

/** It stood on screen for a while. */
export function markPaperShown(artifactId: string, versionEventId: string): void {
  const reading = readings.read()[artifactId];
  if (reading && reading.shown !== versionEventId) keep(artifactId, { ...reading, shown: versionEventId });
}

/** Compares with what she picked until the next version comes. She reads the newest one by that, so it is what she saw last. */
export function comparePaperWith(artifactId: string, picked: PaperTextId): void {
  const reading = readings.read()[artifactId];
  if (reading) keep(artifactId, { ...reading, picked, shown: reading.head });
}

/** Only whether the marks are drawn: what a text is compared with never depends on it (the User, 2027-01-01). */
export function markPaperChanges(artifactId: string, isMarked: boolean): void {
  const others = marked.read().filter((id) => id !== artifactId);
  marked.write(isMarked ? [...others.slice(1 - KEPT_MAX), artifactId] : others);
}

/** Off in a paper she never pressed the switch in. */
export const usePaperChangesMarked = (artifactId: string): boolean => marked.use().includes(artifactId);
