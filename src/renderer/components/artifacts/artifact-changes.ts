import { useCallback, useMemo, useState, type RefObject } from "react";

import { documentChanges, type DocumentChange } from "../../../shared/documentChanges";
import { documentWords } from "../../../shared/documentWords";
import type { ArtifactReadResult, ArtifactVersionContent, PublishedArtifactReadResult } from "../../../shared/types";
import { t, useLocale, type AppText } from "../../lib/i18n";
import { storedValue } from "../../lib/stored-value";

/** Artifacts remembered; the ones not opened for longest go first. */
const KEPT_MAX = 500;

/** The version of each artifact the User has read: what came after it is marked as changed. */
const seenVersions = storedValue<Readonly<Record<string, number>>>("accordagents.artifacts.seenVersions.v1", (kept) =>
  Object.fromEntries(Object.entries(kept ?? {}).filter((entry): entry is [string, number] => typeof entry[1] === "number")));

export const seenArtifactVersion = (artifactId: string): number | undefined => seenVersions.read()[artifactId];

export function markArtifactSeen(artifactId: string, version: number): void {
  const { [artifactId]: before, ...others } = seenVersions.read();
  if (before !== version) seenVersions.write(Object.fromEntries([...Object.entries(others).slice(1 - KEPT_MAX), [artifactId, version]]));
}

/** An artifact as the panel holds it: with the version the User read last, when a newer one is on screen. */
export type OpenedArtifact = ArtifactReadResult & { read?: ArtifactVersionContent };

/** What is new in a version since the one the User read. */
export interface ArtifactChanges {
  list: readonly DocumentChange[];
  /** "2 changes in v3" */
  label: string;
  /** The User has read them: no marks until the next version. */
  hide: () => void;
}

/** "2 changes in v3" */
function changesLabel(count: number, seen: number, head: number): string {
  const [text, version]: [AppText, number] = head === seen + 1
    ? [count === 1 ? "{count} change in v{version}" : "{count} changes in v{version}", head]
    : [count === 1 ? "{count} change since v{version}" : "{count} changes since v{version}", seen];
  return t(text, { count, version });
}

export function useArtifactChanges({ summary, version, read }: PublishedArtifactReadResult & Pick<OpenedArtifact, "read">): ArtifactChanges | undefined {
  useLocale();
  const seen = seenVersions.use()[summary.id];
  const before = read && read.version === seen && version.version === summary.headVersion ? read.content : undefined;
  const list = useMemo(() => (before === undefined ? [] : documentChanges(documentWords(before), documentWords(version.content))), [before, version.content]);
  if (!list.length || seen === undefined) return undefined;
  const { id, headVersion } = summary;
  return { list, label: changesLabel(list.length, seen, headVersion), hide: () => markArtifactSeen(id, headVersion) };
}

/** Where Next stops in the text: each change, by the first thing drawn of it, and each decision that waits. */
export const STOP_ID = "stop:";

/** Next: the first stop below the last one, or below the top of what is on
 *  screen once the User scrolled away from it; after the last, the first. */
export function useTextStops(area: RefObject<HTMLElement | null>): { current?: string; next: () => void } {
  const [current, setCurrent] = useState<string>();
  const next = useCallback(() => {
    const root = area.current;
    if (!root) return;
    const stops = new Map<string, HTMLElement>();
    for (const element of root.querySelectorAll<HTMLElement>(`[data-mark^="${STOP_ID}"]`)) if (!stops.has(element.dataset.mark!)) stops.set(element.dataset.mark!, element);
    const all = [...stops];
    const { top, bottom } = root.getBoundingClientRect();
    const isBelowTop = ([, element]: [string, HTMLElement]): boolean => element.getBoundingClientRect().bottom > top;
    const last = all.findIndex(([id]) => id === current);
    const isLastOnScreen = last !== -1 && isBelowTop(all[last]!) && all[last]![1].getBoundingClientRect().top < bottom;
    const target = (isLastOnScreen ? all[last + 1] : all.find(isBelowTop)) ?? all[0];
    if (!target) return;
    setCurrent(target[0]);
    target[1].scrollIntoView({ block: "center" });
  }, [area, current]);
  return { current, next };
}
