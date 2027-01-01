import { useCallback, useEffect, useMemo, useState, type RefObject } from "react";

import { documentChanges, type DocumentChange } from "../../../shared/documentChanges";
import { documentWords } from "../../../shared/documentWords";
import type { ArtifactReadResult, ArtifactVersionContent, PublishedArtifactReadResult } from "../../../shared/types";
import { storedValue, type StoredValue } from "../../lib/stored-value";
import { cancelTrailingFrames, createTrailingFrames, runInNextFrames } from "../../lib/trailing-frames";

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

/** Where the arrows over a text stop: at each change, and, by arrows of their own, at each decision that waits. */
export const CHANGE_STOP = "change:";
export const CARD_STOP = "card:";

/** The stops of one kind by their ids, each where the first thing of it is drawn. */
function stopsIn(root: HTMLElement, kind: string): Map<string, HTMLElement> {
  const stops = new Map<string, HTMLElement>();
  for (const element of root.querySelectorAll<HTMLElement>(`[data-mark^="${kind}"]`)) if (!stops.has(element.dataset.mark!)) stops.set(element.dataset.mark!, element);
  return stops;
}

type Stop = readonly [id: string, element: HTMLElement];

/** Which stop, from 1, the User stands on: the last one the arrows brought her
 *  to, while it is on screen. And where each arrow leads: nowhere past the first
 *  and the last one. Away from it, and before the first press, to the last stop
 *  over what is on screen, and to the first one in it or below. */
function wayFrom(root: HTMLElement, kind: string, current: string | undefined): { standing?: number; previous?: Stop; next?: Stop } {
  const stops = [...stopsIn(root, kind)];
  const { top, bottom } = root.getBoundingClientRect();
  const at = stops.findIndex(([id]) => id === current);
  const box = stops[at]?.[1].getBoundingClientRect();
  if (box && box.bottom > top && box.top < bottom) return { standing: at + 1, previous: stops[at - 1], next: stops[at + 1] };
  const ahead = stops.findIndex(([, element]) => element.getBoundingClientRect().bottom > top);
  return { previous: stops[(ahead === -1 ? stops.length : ahead) - 1], next: stops[ahead] };
}

/** The way through what of one kind is marked in `area`. */
export interface TextStops {
  area: RefObject<HTMLElement | null>;
  kind: string;
  /** The last one the arrows brought her to. */
  current?: string;
  step: (isBack: boolean) => void;
}

/** `first`: where she stands before any press. */
export function useTextStops(area: RefObject<HTMLElement | null>, kind: string, first?: string): TextStops {
  const [current, setCurrent] = useState(first);
  const step = useCallback((isBack: boolean) => {
    const way = area.current && wayFrom(area.current, kind, current);
    const target = isBack ? way?.previous : way?.next;
    if (!target) return;
    setCurrent(target[0]);
    target[1].scrollIntoView({ block: "center" });
  }, [area, kind, current]);
  return { area, kind, current, step };
}

/** What the arrows over a text say of her place in it, as she scrolls. */
export function useStopsInSight({ area, kind, current }: TextStops): { standing?: number; hasPrevious: boolean; hasNext: boolean } {
  const [standing, setStanding] = useState<number>();
  // As it is where a text opens, until it is looked at: no arrow flashes.
  const [hasPrevious, setPrevious] = useState(false);
  const [hasNext, setNext] = useState(true);
  const look = useCallback(() => {
    const way = area.current ? wayFrom(area.current, kind, current) : {};
    setStanding(way.standing);
    setPrevious(way.previous !== undefined);
    setNext(way.next !== undefined);
  }, [area, kind, current]);
  // With every drawing: an answer that is sent, or a new version, takes stops away.
  useEffect(look);
  useEffect(() => {
    const root = area.current;
    if (!root) return undefined;
    const frames = createTrailingFrames();
    const lookSoon = (): void => runInNextFrames(frames, look, 1);
    const scrolled = { capture: true, passive: true };
    root.addEventListener("scroll", lookSoon, scrolled);
    const sizes = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(lookSoon);
    sizes?.observe(root);
    return () => {
      root.removeEventListener("scroll", lookSoon, scrolled);
      sizes?.disconnect();
      cancelTrailingFrames(frames);
    };
  }, [area, look]);
  return { standing, hasPrevious, hasNext };
}
