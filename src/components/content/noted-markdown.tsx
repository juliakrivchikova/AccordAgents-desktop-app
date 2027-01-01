import { Fragment, useMemo, type ReactNode } from "react";
import type { ShownPart } from "../../shared/documentRows";
import { documentText, type DocumentText, type PlacedBlock } from "../../shared/documentText";
import type { MarkdownBlock } from "../../shared/markdownBlocks";
import type { DecisionCard } from "../../shared/types";
import { Block, hasVisualizations, isList, type MarkdownParts } from "./markdown";
import { notesWithin, type MarkdownNotes } from "./markdown-notes";

// Apart from `Markdown`: the phone app starts without it.

/** A message's text as `Markdown` draws it with these parts, for its notes. */
export const drawnText = (content: string, parts: MarkdownParts): DocumentText => documentText(content, parts.inline ?? {}, hasVisualizations(content, parts));

/** The place between two blocks is the end of the first. */
const wholeBlock = (placed: PlacedBlock, index: number): ShownPart => ({ key: `${index}`, at: placed.at, end: placed.end, until: placed.end + 1, placed });

/** A document's markdown with notes on it: marks on its words, frames around
 *  its blocks, and what stands under a block or a list item. Every word knows
 *  its place in the document's text (`data-at`), so a selection can be read
 *  back (markdown-notes.tsx). `read`: a message's text (drawnText); none, a paper's. */
export const NotedMarkdown = ({ content, parts, notes, read }: { content: string; parts: MarkdownParts; notes: MarkdownNotes; read?: DocumentText }): JSX.Element => {
  const { blocks } = useMemo(() => read ?? documentText(content), [content, read]);
  const shown = useMemo(() => notes.parts ?? blocks.map(wholeBlock), [blocks, notes.parts]);
  const drawUnder = (id: string): JSX.Element => <Fragment key={id}>{notes.drawUnder(id)}</Fragment>;
  const drawn: ReactNode[] = [];
  // By its own name: it stays the same one, with what is being typed in it, when a new version moves it.
  const drawCard = ({ id }: DecisionCard, block: MarkdownBlock): JSX.Element => <Block key={`card ${id}`} block={block} parts={parts} />;
  for (let index = 0; index < shown.length; index += 1) {
    const { key, placed: first, at, end } = shown[index]!;
    if (first?.card) {
      drawn.push(drawCard(first.card, first.block));
      continue;
    }
    const box = notes.boxes.find(({ from, to }) => from <= at && to >= end);
    const inBox: ReactNode[] = [];
    let under: ReactNode[];
    // What stands under a framed block, or a card, is never inside the frame: it goes on below. A folded one has it all, to its last block.
    const last = box?.isFolded ? shown.reduce((found, part, place) => (!part.placed?.card && part.end <= box.to ? place : found), index) : undefined;
    for (;; index += 1) {
      const part = shown[index]!;
      if (part.placed?.card) {
        inBox.push(drawCard(part.placed.card, part.placed.block));
        continue;
      }
      const here = notesWithin(notes, part);
      if (part.placed) inBox.push(<Block key={part.key} block={part.placed.block} parts={parts} placed={part.placed} notes={here} />);
      else inBox.push(...part.ids!.map(drawUnder));
      under = part.placed && isList(part.placed.block) ? [] : here.under.map(({ id }) => drawUnder(id));
      const next = shown[index + 1];
      if (last === undefined ? under.length || !box || !next || next.placed?.card || next.end > box.to : index === last) break;
      inBox.push(...under);
    }
    drawn.push(
      <Fragment key={key}>
        {box ? <div className={box.className} data-mark={box.id} data-folded={box.isFolded || undefined}>{inBox}{box.drawn}</div> : inBox}
        {under}
      </Fragment>
    );
  }
  return <div className="markdown-text">{drawn}</div>;
};
