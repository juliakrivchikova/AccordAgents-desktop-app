import { useCallback, useEffect, useMemo, useState, type RefObject } from "react";

import { documentChanges, type DocumentChange } from "../../../shared/documentChanges";
import { documentWords } from "../../../shared/documentWords";
import type { ArtifactReadResult, PublishedArtifactReadResult } from "../../../shared/types";
import { storedValue, type StoredValue } from "../../lib/stored-value";
import { comparePaperWith, markPaperShown, type PaperTextId } from "./paper-memory";

/** Artifacts remembered; the ones not opened for longest go first. */
const KEPT_MAX = 500;

/** A version of each artifact. */
type Versions = Readonly<Record<string, number>>;

const storedVersions = (key: string): StoredValue<Versions> => storedValue<Versions>(key, (kept) =>
  Object.fromEntries(Object.entries(kept ?? {}).filter((entry): entry is [string, number] => typeof entry[1] === "number")));

/** The one whose marks she hid. She can have them back until a newer one comes. */
const hiddenVersions = storedVersions("accordagents.artifacts.hiddenChanges.v1");

function keepVersion(versions: StoredValue<Versions>, artifactId: string, version: number | undefined): void {
  const { [artifactId]: before, ...others } = versions.read();
  if (before !== version) versions.write(Object.fromEntries([...Object.entries(others).slice(1 - KEPT_MAX), ...(version === undefined ? [] : [[artifactId, version]])]));
}

/** A version that only flashed by, before a newer one came or she left, is not read yet. */
const READ_AFTER_MS = 10_000;

/** Remembers that the User had this revision on screen, once it stood there for a while in the window she works in. */
export function useArtifactShown(artifactId: string, versionEventId: string | undefined): void {
  useEffect(() => {
    if (versionEventId === undefined) return undefined;
    let timer: number | undefined;
    const stop = (): void => window.clearTimeout(timer);
    const start = (): void => {
      stop();
      if (document.hasFocus()) timer = window.setTimeout(() => markPaperShown(artifactId, versionEventId), READ_AFTER_MS);
    };
    start();
    window.addEventListener("focus", start);
    window.addEventListener("blur", stop);
    return () => {
      stop();
      window.removeEventListener("focus", start);
      window.removeEventListener("blur", stop);
    };
  }, [artifactId, versionEventId]);
}

/** An artifact as the panel holds it: with the text its newest one is compared with. */
export type OpenedArtifact = ArtifactReadResult & { read?: { id: PaperTextId; content: string } };

/** What is new in the current version since an earlier one. */
export interface ArtifactChanges {
  list: readonly DocumentChange[];
  /** What it is compared with (comparedText). */
  since: PaperTextId;
  /** Compares with another text until a newer version comes. */
  compareWith: (text: PaperTextId) => void;
  /** The User hid the marks (2026-12-31: she can have them back). */
  isHidden: boolean;
  /** Hides the marks, or shows them again. */
  toggle: () => void;
}

/** `reload` reads the artifact again, with the text it is now compared with. */
export function useArtifactChanges({ summary: { id, headVersion }, version, read }: PublishedArtifactReadResult & Pick<OpenedArtifact, "read">, reload: () => void): ArtifactChanges | undefined {
  const isHidden = hiddenVersions.use()[id] === headVersion;
  const before = version.version === headVersion ? read : undefined;
  const list = useMemo(() => (before ? documentChanges(documentWords(before.content), documentWords(version.content)) : []), [before, version.content]);
  if (!before) return undefined;
  // Only whether the marks are drawn: which version this one or the next is compared with never depends on it (the User, 2027-01-01).
  const hide = (hidden: boolean): void => keepVersion(hiddenVersions, id, hidden ? headVersion : undefined);
  const compareWith = (text: PaperTextId): void => {
    hide(false);
    comparePaperWith(id, text);
    reload();
  };
  return { list, since: before.id, compareWith, isHidden, toggle: () => hide(!isHidden) };
}

/** Where the arrows stop in the text: each change, by the first thing drawn of it, and each decision that waits. */
export const STOP_ID = "stop:";

/** The stop after the last one, or the first one ahead in what is on screen
 *  once the User scrolled away from it; past the end, from the other end. */
export function useTextStops(area: RefObject<HTMLElement | null>): { current?: string; step: (isBack: boolean) => void } {
  const [current, setCurrent] = useState<string>();
  const step = useCallback((isBack: boolean) => {
    const root = area.current;
    if (!root) return;
    const stops = new Map<string, HTMLElement>();
    for (const element of root.querySelectorAll<HTMLElement>(`[data-mark^="${STOP_ID}"]`)) if (!stops.has(element.dataset.mark!)) stops.set(element.dataset.mark!, element);
    const all = isBack ? [...stops].reverse() : [...stops];
    const { top, bottom } = root.getBoundingClientRect();
    const isBelowTop = ([, element]: [string, HTMLElement]): boolean => element.getBoundingClientRect().bottom > top;
    const isAboveBottom = ([, element]: [string, HTMLElement]): boolean => element.getBoundingClientRect().top < bottom;
    const last = all.findIndex(([id]) => id === current);
    const isLastOnScreen = last !== -1 && isBelowTop(all[last]!) && isAboveBottom(all[last]!);
    const target = (isLastOnScreen ? all[last + 1] : all.find(isBack ? isAboveBottom : isBelowTop)) ?? all[0];
    if (!target) return;
    setCurrent(target[0]);
    target[1].scrollIntoView({ block: "center" });
  }, [area, current]);
  return { current, step };
}
