import { useDeferredValue, useLayoutEffect, useMemo, useRef, useState } from "react";
import { LockIcon } from "@phosphor-icons/react";

import { documentText } from "../../../shared/documentText";
import { locksInPlace } from "../../../shared/lockedText";
import type { ArtifactLock } from "../../../shared/types";
import { writtenPlaces } from "../../../shared/writtenText";
import { t, useLocale } from "../../lib/i18n";

/** What stands before the words of a line as it is written: a heading's, an item's, a quote's sign. */
const LINE_SIGNS = /^[\s>]*(?:#{1,6}\s+|[-*+]\s+|\d+[.)]\s+)?[*_`[]*$/;

interface LockedRange {
  id: string;
  from: number;
  to: number;
  /** Whole lines: one frame, with its lock. */
  isWhole: boolean;
}

/** Where the locked text stands in the content as it is written. */
function lockedRanges(content: string, locks: readonly ArtifactLock[]): LockedRange[] {
  const placed = locksInPlace(documentText(content), [...locks]);
  return writtenPlaces(content, placed.map(({ passage }) => passage)).flatMap((place, index) => {
    if (!place) return [];
    const from = content.lastIndexOf("\n", place.from - 1) + 1;
    const ends = content.indexOf("\n", place.to);
    const to = ends === -1 ? content.length : ends;
    const isWhole = LINE_SIGNS.test(content.slice(from, place.from)) && /^[*_`\])\s]*$/.test(content.slice(place.to, to));
    return [{ id: placed[index]!.id, ...(isWhole ? { from, to } : place), isWhole }];
  });
}

interface Box { id: string; isWhole: boolean; top: number; left?: number; width?: number; height: number }

/** Behind the field the text is edited in: what the User locked, in the frames it is read in. The same words, unseen, tell where they are. */
export const LockedLines = ({ content, locks = [] }: { content: string; locks?: readonly ArtifactLock[] }): JSX.Element | null => {
  useLocale();
  // Typing does not wait for it.
  const written = useDeferredValue(content).replace(/\r\n?/g, "\n");
  const ranges = useMemo(() => (locks.length ? lockedRanges(written, locks) : []), [written, locks]);
  const words = useRef<HTMLDivElement>(null);
  const [boxes, setBoxes] = useState<readonly Box[]>([]);
  useLayoutEffect(() => {
    const root = words.current;
    const text = root?.firstChild;
    if (!root || !text) return undefined;
    const measure = (): void => {
      const { top, left } = root.getBoundingClientRect();
      const range = document.createRange();
      setBoxes(ranges.flatMap(({ id, from, to, isWhole }): Box[] => {
        range.setStart(text, from);
        range.setEnd(text, to);
        if (!isWhole) return [...range.getClientRects()].map((line) => ({ id, isWhole, top: line.top - top, left: line.left - left, width: line.width, height: line.height }));
        const all = range.getBoundingClientRect();
        return [{ id, isWhole, top: all.top - top, height: all.height }];
      }));
    };
    measure();
    const sizes = new ResizeObserver(measure);
    sizes.observe(root);
    return () => sizes.disconnect();
  }, [ranges, written]);
  if (!locks.length) return null;
  return (
    <div className="locked-lines" aria-hidden>
      <div ref={words} className="locked-lines-words">{written}</div>
      {boxes.map(({ id, isWhole, ...place }, index) => (
        <div key={`${id} ${index}`} className="locked-lines-box" data-whole={isWhole || undefined} style={place}>{isWhole && <LockIcon size={12} weight="fill" aria-label={t("Locked")} />}</div>
      ))}
    </div>
  );
};
