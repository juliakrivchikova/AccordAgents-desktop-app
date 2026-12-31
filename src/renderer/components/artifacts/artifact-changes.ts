import { useCallback, useMemo, useState, type RefObject } from "react";

import { documentChanges, type DocumentChange } from "../../../shared/documentChanges";
import { documentWords } from "../../../shared/documentWords";
import type { ArtifactReadResult, ArtifactVersionContent, PublishedArtifactReadResult } from "../../../shared/types";
import { t, useLocale, type AppText } from "../../lib/i18n";
import { storedValue, type StoredValue } from "../../lib/stored-value";

/** Artifacts remembered; the ones not opened for longest go first. */
const KEPT_MAX = 500;

/** A version of each artifact. */
type Versions = Readonly<Record<string, number>>;

const storedVersions = (key: string): StoredValue<Versions> => storedValue<Versions>(key, (kept) =>
  Object.fromEntries(Object.entries(kept ?? {}).filter((entry): entry is [string, number] => typeof entry[1] === "number")));

/** The one the User has read: what came after it is marked as changed. */
const seenVersions = storedVersions("accordagents.artifacts.seenVersions.v1");
/** The one whose marks she hid. She can have them back until a newer one comes. */
const hiddenVersions = storedVersions("accordagents.artifacts.hiddenChanges.v1");

function keepVersion(versions: StoredValue<Versions>, artifactId: string, version: number | undefined): void {
  const { [artifactId]: before, ...others } = versions.read();
  if (before !== version) versions.write(Object.fromEntries([...Object.entries(others).slice(1 - KEPT_MAX), ...(version === undefined ? [] : [[artifactId, version]])]));
}

export const markArtifactSeen = (artifactId: string, version: number): void => keepVersion(seenVersions, artifactId, version);

/** `version`: the current one, or none to show its changes again. */
export const hideArtifactChanges = (artifactId: string, version: number | undefined): void => keepVersion(hiddenVersions, artifactId, version);

/** The version the User read last, now that `head` is the current one: a later one than she hid the changes of makes that one read. */
export function seenArtifactVersion(artifactId: string, head: number): number | undefined {
  const hidden = hiddenVersions.read()[artifactId];
  const seen = seenVersions.read()[artifactId];
  if (hidden === undefined || hidden >= head) return seen;
  hideArtifactChanges(artifactId, undefined);
  const read = Math.max(hidden, seen ?? 0);
  markArtifactSeen(artifactId, read);
  return read;
}

/** An artifact as the panel holds it: with the version the User read last, when a newer one is on screen. */
export type OpenedArtifact = ArtifactReadResult & { read?: ArtifactVersionContent };

/** What is new in a version since the one the User read. */
export interface ArtifactChanges {
  list: readonly DocumentChange[];
  /** "2 changes in v3" */
  label: string;
  /** The User hid the marks (2026-12-31: she can have them back). */
  isHidden: boolean;
  /** Hides the marks, or shows them again. */
  toggle: () => void;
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
  const isHidden = hiddenVersions.use()[summary.id] === summary.headVersion;
  const before = read && read.version === seen && version.version === summary.headVersion ? read.content : undefined;
  const list = useMemo(() => (before === undefined ? [] : documentChanges(documentWords(before), documentWords(version.content))), [before, version.content]);
  if (!list.length || seen === undefined) return undefined;
  const { id, headVersion } = summary;
  return { list, label: changesLabel(list.length, seen, headVersion), isHidden, toggle: () => hideArtifactChanges(id, isHidden ? undefined : headVersion) };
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
