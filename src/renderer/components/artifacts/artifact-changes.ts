import { useCallback, useEffect, useMemo, useState, type RefObject } from "react";
import { flushSync } from "react-dom";

import { documentChanges, type DocumentChange } from "../../../shared/documentChanges";
import { documentWords } from "../../../shared/documentWords";
import type { ArtifactReadResult, ArtifactVersionContent, PublishedArtifactReadResult } from "../../../shared/types";
import { storedValue, type StoredValue } from "../../lib/stored-value";
import { foldedPieceOf, openPieceOf } from "./folded-piece";

/** Artifacts remembered; the ones not opened for longest go first. */
const KEPT_MAX = 500;

/** A version of each artifact. */
type Versions = Readonly<Record<string, number>>;

const storedVersions = (key: string): StoredValue<Versions> => storedValue<Versions>(key, (kept) =>
  Object.fromEntries(Object.entries(kept ?? {}).filter((entry): entry is [string, number] => typeof entry[1] === "number")));

/** The one the current version is compared with: what came after it is marked as changed. */
const seenVersions = storedVersions("accordagents.artifacts.seenVersions.v1");
/** The last one the User had on screen: the next version is compared with it (2026-12-31). */
const shownVersions = storedVersions("accordagents.artifacts.shownVersions.v1");
/** The one whose marks she hid. She can have them back until a newer one comes. */
const hiddenVersions = storedVersions("accordagents.artifacts.hiddenChanges.v1");

function keepVersion(versions: StoredValue<Versions>, artifactId: string, version: number | undefined): void {
  const { [artifactId]: before, ...others } = versions.read();
  if (before !== version) versions.write(Object.fromEntries([...Object.entries(others).slice(1 - KEPT_MAX), ...(version === undefined ? [] : [[artifactId, version]])]));
}

export const markArtifactSeen = (artifactId: string, version: number): void => keepVersion(seenVersions, artifactId, version);

export const markArtifactShown = (artifactId: string, version: number): void => keepVersion(shownVersions, artifactId, version);

/** Compares `head` with the version the User picked. She reads `head` by that, so the one she had on screen before it came no longer counts. */
export function compareArtifactWith(artifactId: string, head: number, picked: number): void {
  markArtifactShown(artifactId, head);
  markArtifactSeen(artifactId, picked);
}

/** What to compare `head`, the current version, with: the one the User had on screen before it came. */
export function seenArtifactVersion(artifactId: string, head: number): number | undefined {
  const seen = seenVersions.read()[artifactId];
  const shown = shownVersions.read()[artifactId];
  if (shown === undefined || shown >= head || shown <= (seen ?? 0)) return seen;
  markArtifactSeen(artifactId, shown);
  return shown;
}

/** A version that only flashed by, before a newer one came or she left, is not read yet. */
const READ_AFTER_MS = 10_000;

/** Remembers that the User had `version` on screen, once it stood there for a while in the window she works in. */
export function useArtifactShown(artifactId: string, version: number | undefined): void {
  useEffect(() => {
    if (version === undefined) return undefined;
    let timer: number | undefined;
    const stop = (): void => window.clearTimeout(timer);
    const start = (): void => {
      stop();
      if (document.hasFocus()) timer = window.setTimeout(() => markArtifactShown(artifactId, version), READ_AFTER_MS);
    };
    start();
    window.addEventListener("focus", start);
    window.addEventListener("blur", stop);
    return () => {
      stop();
      window.removeEventListener("focus", start);
      window.removeEventListener("blur", stop);
    };
  }, [artifactId, version]);
}

/** An artifact as the panel holds it: with the version its current one is compared with. */
export type OpenedArtifact = ArtifactReadResult & { read?: ArtifactVersionContent };

/** What is new in the current version since an earlier one. */
export interface ArtifactChanges {
  list: readonly DocumentChange[];
  /** The version it is compared with: the one the User had on screen before, or the one she picked. */
  since: number;
  /** Compares with another version until a newer one comes. */
  compareWith: (version: number) => void;
  /** The User hid the marks (2026-12-31: she can have them back). */
  isHidden: boolean;
  /** Hides the marks, or shows them again. */
  toggle: () => void;
}

/** `reload` reads the artifact again, with the version it is now compared with. */
export function useArtifactChanges({ summary: { id, headVersion }, version, read }: PublishedArtifactReadResult & Pick<OpenedArtifact, "read">, reload: () => void): ArtifactChanges | undefined {
  const isHidden = hiddenVersions.use()[id] === headVersion;
  const before = version.version === headVersion ? read : undefined;
  const list = useMemo(() => (before ? documentChanges(documentWords(before.content), documentWords(version.content)) : []), [before, version.content]);
  if (!before) return undefined;
  // Only whether the marks are drawn: which version this one or the next is compared with never depends on it (the User, 2027-01-01).
  const hide = (hidden: boolean): void => keepVersion(hiddenVersions, id, hidden ? headVersion : undefined);
  const compareWith = (earlier: number): void => {
    hide(false);
    compareArtifactWith(id, headVersion, earlier);
    reload();
  };
  return { list, since: before.version, compareWith, isHidden, toggle: () => hide(!isHidden) };
}

/** Where the arrows stop in the text: each change, by the first thing drawn of it, and each decision that waits. */
export const STOP_ID = "stop:";

/** The stop after the last one, or the first one ahead in what is on screen
 *  once the User scrolled away from it; past the end, from the other end. In a
 *  folded piece it stands where the piece does, and the piece opens for it. */
export function useTextStops(area: RefObject<HTMLElement | null>): { current?: string; step: (isBack: boolean) => void } {
  const [current, setCurrent] = useState<string>();
  const step = useCallback((isBack: boolean) => {
    const root = area.current;
    if (!root) return;
    const stops = new Map<string, HTMLElement>();
    for (const element of root.querySelectorAll<HTMLElement>(`[data-mark^="${STOP_ID}"]`)) if (!stops.has(element.dataset.mark!)) stops.set(element.dataset.mark!, element);
    const all = isBack ? [...stops].reverse() : [...stops];
    const { top, bottom } = root.getBoundingClientRect();
    const placeOf = (element: HTMLElement): DOMRect => (foldedPieceOf(element) ?? element).getBoundingClientRect();
    const isBelowTop = ([, element]: [string, HTMLElement]): boolean => placeOf(element).bottom > top;
    const isAboveBottom = ([, element]: [string, HTMLElement]): boolean => placeOf(element).top < bottom;
    const last = all.findIndex(([id]) => id === current);
    const isLastOnScreen = last !== -1 && isBelowTop(all[last]!) && isAboveBottom(all[last]!);
    const target = (isLastOnScreen ? all[last + 1] : all.find(isBack ? isAboveBottom : isBelowTop)) ?? all[0];
    if (!target) return;
    const [id, element] = target;
    setCurrent(id);
    flushSync(() => { openPieceOf(element); });
    // Opened, its text may be drawn anew.
    (element.isConnected ? element : root.querySelector(`[data-mark="${CSS.escape(id)}"]`))?.scrollIntoView({ block: "center" });
  }, [area, current]);
  return { current, step };
}
