import { useCallback, useEffect, useMemo, useState, type RefObject } from "react";
import { flushSync } from "react-dom";

import { documentChanges, type DocumentChange } from "../../../shared/documentChanges";
import { documentWords } from "../../../shared/documentWords";
import { answerText, decisionCards, type AnswerWords } from "../../../shared/decisionCards";
import type { ArtifactReadResult, PublishedArtifactReadResult } from "../../../shared/types";
import { cancelTrailingFrames, createTrailingFrames, runInNextFrames } from "../../lib/trailing-frames";
import type { ReadText } from "./artifact-detail-loader";
import { foldedPieceOf, openPieceOf } from "./folded-piece";
import { comparePaperWith, hidePaperMarks, markPaperShown, usePaperMarksHidden, type PaperTextId } from "./paper-memory";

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

/** An artifact as the panel holds it: the newest text of it the User opened comes with the one that is compared with. */
export type OpenedArtifact = ArtifactReadResult & { read?: ReadText & { id: PaperTextId; /** Nothing in it is new to her: it is there to compare with. */ isOffered?: true } };

/** What is new in the current version since an earlier one. */
export interface ArtifactChanges {
  list: readonly DocumentChange[];
  /** The questions that were not asked there, by DecisionCard.id. */
  questions: ReadonlySet<string>;
  /** What she had answered there to those she answered otherwise since, by the same. */
  answers: ReadonlyMap<string, AnswerWords>;
  /** Of them all. */
  count: number;
  /** What it is compared with (comparedText). */
  since: PaperTextId;
  /** Compares with another text until a newer version comes. */
  compareWith: (text: PaperTextId) => void;
  /** The User hid the marks (2026-12-31: she can have them back). */
  isHidden: boolean;
  /** Hides the marks, or shows them again. */
  toggle: () => void;
}

/** What an older version is compared with in the window of papers, kept while that is open. */
export interface OlderCompared {
  isHidden: boolean;
  hide: (isHidden: boolean) => void;
  compareWith: (text: PaperTextId) => void;
}

/** `reload` reads the artifact again, with the text it is now compared with. */
export function useArtifactChanges(
  { summary: { id, headVersion }, version, decisions, read: before }: PublishedArtifactReadResult & Pick<OpenedArtifact, "read">, reload: () => void, older?: OlderCompared
): ArtifactChanges | undefined {
  const isNewHidden = usePaperMarksHidden(id, version.versionEventId);
  const isOffered = Boolean(before?.isOffered);
  const isOlder = isOffered && version.version !== headVersion;
  const { list, questions } = useMemo(() => {
    const ids = (content: string): string[] => decisionCards(content).map((card) => card.id);
    const asked = new Set(before && ids(before.content));
    return before
      ? { list: documentChanges(documentWords(before.content), documentWords(version.content)), questions: new Set(ids(version.content).filter((card) => !asked.has(card))) }
      : { list: [], questions: new Set<string>() };
  }, [before, version.content]);
  const answers = useMemo(() => new Map((before?.decisions ?? []).flatMap(({ id: question, answer: had }) => {
    const now = decisions?.find((decision) => decision.id === question)?.answer;
    return had && now && answerText(had) !== answerText(now) ? [[question, had] as const] : [];
  })), [before, decisions]);
  if (!before) return undefined;
  const compareWith = (text: PaperTextId): void => {
    if (isOlder) older?.compareWith(text);
    else comparePaperWith(id, text);
    reload();
  };
  const isHidden = isOlder ? older?.isHidden ?? true : isOffered || isNewHidden;
  const toggle = (): void => {
    if (isOlder) older?.hide(!isHidden);
    // Asked for, it is what she compares with.
    else if (isOffered) compareWith(before.id);
    else hidePaperMarks(id, !isHidden);
  };
  return { list, questions, answers, count: list.length + questions.size + answers.size, since: before.id, compareWith, isHidden, toggle };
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

/** In a folded piece it stands where the piece does. */
const placeOf = (element: HTMLElement): DOMRect => (foldedPieceOf(element) ?? element).getBoundingClientRect();

/** Which stop, from 1, the User stands on: the last one the arrows brought her
 *  to, while it is on screen. And where each arrow leads: nowhere past the first
 *  and the last one. Away from it, and before the first press, to the last stop
 *  over what is on screen, and to the first one in it or below. */
function wayFrom(root: HTMLElement, kind: string, current: string | undefined): { standing?: number; previous?: Stop; next?: Stop } {
  const stops = [...stopsIn(root, kind)];
  const { top, bottom } = root.getBoundingClientRect();
  const at = stops.findIndex(([id]) => id === current);
  const box = stops[at] && placeOf(stops[at][1]);
  if (box && box.bottom > top && box.top < bottom) return { standing: at + 1, previous: stops[at - 1], next: stops[at + 1] };
  const ahead = stops.findIndex(([, element]) => placeOf(element).bottom > top);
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

/** `first`: where she stands before any press. `of`: the text whose stops they are, where another one may take its place:
 *  in that one she stands nowhere yet. A folded piece opens for the stop in it. */
export function useTextStops(area: RefObject<HTMLElement | null>, kind: string, { first, of }: { first?: string; of?: string } = {}): TextStops {
  const [last, setLast] = useState({ id: first, of });
  const current = last.of === of ? last.id : undefined;
  const step = useCallback((isBack: boolean) => {
    const way = area.current && wayFrom(area.current, kind, current);
    const target = isBack ? way?.previous : way?.next;
    if (!target) return;
    const [id, element] = target;
    setLast({ id, of });
    flushSync(() => { openPieceOf(element); });
    // Opened, its text may be drawn anew.
    (element.isConnected ? element : stopsIn(area.current!, kind).get(id))?.scrollIntoView({ block: "center" });
  }, [area, kind, current, of]);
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
