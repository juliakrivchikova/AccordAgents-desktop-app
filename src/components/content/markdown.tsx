import { cloneElement, Fragment, isValidElement, memo, useMemo, type ReactElement, type ReactNode } from "react";
import { decisionCardOf } from "../../shared/decisionCards";
import { documentText, tableCellText, type DocumentText, type PlacedBlock } from "../../shared/documentText";
import type { SessionsMentionPiece } from "../../shared/mainSessionView";
import { markdownBlocks, sameMarkdownBlock, type MarkdownBlock } from "../../shared/markdownBlocks";
import { chipEdges, inlineNodeText, parseMarkdownInline, type MarkdownInlineNode, type MarkdownInlineOptions } from "../../shared/markdownInline";
import type { DecisionCard } from "../../shared/types";
import { editedWords, markedPiece, markedText, notesWithin, sameNotes, type MarkdownNotes } from "./markdown-notes";

/** What a line holds besides words, bold and italic: code, a mention, a link, a reference. */
export type MarkdownPiece = Exclude<MarkdownInlineNode, { type: "text" | "strong" | "emphasis" }>;

/** What each app draws its own way. Keep it the same object between renders: with another one every block is drawn again. */
export interface MarkdownParts {
  /** `words`: the content with the document's marks on it, where it has notes. */
  code: (content: string, language?: string, words?: ReactNode) => ReactNode;
  visualization?: (path: string) => ReactNode;
  piece: (piece: MarkdownPiece) => ReactNode;
  /** A question to the User, given where a paper is drawn; without it, the code block it is written as. */
  card?: (card: DecisionCard) => ReactNode;
  /** Around a table; without it, a plain box. */
  table?: (table: JSX.Element) => ReactNode;
  /** Given where a member is a chip (the sessions view): which `@handle` of a text is one (sessionsMentionPieces), inside code too. */
  mentions?: (text: string) => SessionsMentionPiece[];
  inline?: MarkdownInlineOptions;
  /** Each paragraph, heading, list and table in the direction of its own words. */
  dir?: "auto";
}

const hasVisualizations = (content: string, parts: MarkdownParts): boolean => Boolean(parts.visualization && content.includes("\ue200visualize"));

/** A message's text as `Markdown` draws it with these parts, for its notes. */
export const drawnText = (content: string, parts: MarkdownParts): DocumentText => documentText(content, parts.inline ?? {}, hasVisualizations(content, parts));

/** Markdown as both apps read it. The look is each app's own, by the classes `markdown-*`. */
export const Markdown = ({ content, parts }: { content: string; parts: MarkdownParts }): JSX.Element => {
  const visualizations = hasVisualizations(content, parts);
  const blocks = useMemo(() => markdownBlocks(content, 0, visualizations), [content, visualizations]);
  return <div className="markdown-text">{blocks.map((block, index) => <Block key={index} block={block} parts={parts} />)}</div>;
};

/** A document's markdown with notes on it: marks on its words, frames around
 *  its blocks, and what stands under a block or a list item. Every word knows
 *  its place in the document's text (`data-at`), so a selection can be read
 *  back (markdown-notes.tsx). `read`: a message's text (drawnText); none, a paper's. */
export const NotedMarkdown = ({ content, parts, notes, read }: { content: string; parts: MarkdownParts; notes: MarkdownNotes; read?: DocumentText }): JSX.Element => {
  const { blocks } = useMemo(() => read ?? documentText(content), [content, read]);
  const drawn: ReactNode[] = [];
  // By its own name: it stays the same one, with what is being typed in it, when a new version moves it.
  const drawCard = ({ id }: DecisionCard, block: MarkdownBlock): JSX.Element => <Block key={`card ${id}`} block={block} parts={parts} />;
  for (let index = 0; index < blocks.length; index += 1) {
    const { block, card } = blocks[index]!;
    if (card) {
      drawn.push(drawCard(card, block));
      continue;
    }
    const box = notes.boxes.find(({ from, to }) => from <= blocks[index]!.at && to >= blocks[index]!.end);
    const [first, inBox] = [index, [] as ReactNode[]];
    let under: ReactNode[];
    // What stands under a framed block, or a card, is never inside the frame: it goes on below. A folded one has it all, to its last block.
    const last = box?.isFolded ? blocks.reduce((found, { card: isCard, end }, place) => (!isCard && end <= box.to ? place : found), index) : undefined;
    for (;; index += 1) {
      const placed = blocks[index]!;
      if (placed.card) {
        inBox.push(drawCard(placed.card, placed.block));
        continue;
      }
      const here = notesWithin(notes, placed.at, placed.end);
      inBox.push(<Block key={index} block={placed.block} parts={parts} placed={placed} notes={here} />);
      under = isList(placed.block) ? [] : here.under.map(({ id }) => <Fragment key={id}>{notes.drawUnder(id)}</Fragment>);
      const next = blocks[index + 1];
      if (last === undefined ? under.length || !box || !next || next.card || next.end > box.to : index === last) break;
      inBox.push(...under);
    }
    drawn.push(
      <Fragment key={first}>
        {box ? <div className={box.className} data-mark={box.id} data-folded={box.isFolded || undefined}>{inBox}{box.drawn}</div> : inBox}
        {under}
      </Fragment>
    );
  }
  return <div className="markdown-text">{drawn}</div>;
};

const isList = ({ type }: MarkdownBlock): boolean => type === "ol" || type === "ul";

/** Where a text of a document with notes stands. */
interface Noted {
  at: number;
  notes: MarkdownNotes;
}

interface BlockProps {
  block: MarkdownBlock;
  parts: MarkdownParts;
  /** Both, in a document with notes. */
  placed?: PlacedBlock;
  notes?: MarkdownNotes;
}

/**
 * One block, drawn again only when it changed. While a reply streams, the
 * text is parsed whole on every chunk (cheap) but only the block still being
 * written is drawn again (an open code block, a table or a list in progress
 * is that one block); the finished ones stay as they are, and a correction
 * of earlier text changes its own block, which is then drawn again.
 */
const Block = memo(
  ({ block, parts, placed, notes }: BlockProps): JSX.Element => {
    const noted = (index: number): Noted | undefined => placed && notes && { at: placed.starts[index]!, notes };
    switch (block.type) {
      // Every level renders as h4 so the element never competes with the surrounding
      // page structure; aria-level carries the real depth so heading navigation is not flat.
      case "heading":
        return <h4 dir={parts.dir} className={`markdown-heading markdown-heading-${block.level}`} aria-level={block.level + 3}><MarkdownLines text={block.text} parts={parts} noted={noted(0)} /></h4>;
      case "code": {
        const card = parts.card && decisionCardOf(block);
        if (card) return <>{parts.card!(card)}</>;
        return <>{parts.code(block.content, block.language, notes && placed && codeWords(block.content, placed.at, notes))}</>;
      }
      case "visualization":
        return <>{parts.visualization?.(block.path)}</>;
      case "ol":
        return <ol dir={parts.dir} className="markdown-list" start={block.start} data-indent={block.indent || undefined}>{itemsOf(block.items, parts, noted)}</ol>;
      case "ul":
        return <ul dir={parts.dir} className="markdown-list" data-indent={block.indent || undefined}>{itemsOf(block.items, parts, noted)}</ul>;
      case "table": {
        const table = tableOf(block, parts, noted);
        return <>{parts.table?.(table) ?? <div className="markdown-table-wrap">{table}</div>}</>;
      }
      case "paragraph":
        return <p dir={parts.dir}><MarkdownLines text={block.lines.join("\n")} parts={parts} noted={noted(0)} /></p>;
      case "quote":
        return <blockquote dir={parts.dir} className="markdown-quote">{block.blocks.map((inner, index) => <Block key={index} block={inner} parts={parts} placed={placed?.inner[index]} notes={notes} />)}</blockquote>;
    }
  },
  (before, after) => before.parts === after.parts && sameMarkdownBlock(before.block, after.block)
    && before.placed?.at === after.placed?.at && sameNotes(before.notes, after.notes)
);
Block.displayName = "MarkdownBlock";

type NotedAt = (index: number) => Noted | undefined;

const itemsOf = (items: readonly string[], parts: MarkdownParts, noted: NotedAt): JSX.Element[] =>
  items.map((item, index) => {
    const here = noted(index);
    const next = noted(index + 1)?.at ?? Infinity;
    return (
      <li key={index}>
        <MarkdownLines text={item} parts={parts} noted={here} />
        {here?.notes.under.filter(({ at }) => at >= here.at && at < next).map(({ id }) => <Fragment key={id}>{here.notes.drawUnder(id)}</Fragment>)}
      </li>
    );
  });

const tableOf = ({ headers, rows }: Extract<MarkdownBlock, { type: "table" }>, parts: MarkdownParts, noted: NotedAt): JSX.Element => {
  const cell = (text: string, index: number): JSX.Element => <MarkdownLines text={tableCellText(text)} parts={parts} noted={noted(index)} />;
  return (
    <table dir={parts.dir} className="markdown-table">
      <thead>
        <tr>{headers.map((header, index) => <th key={index} scope="col">{cell(header, index)}</th>)}</tr>
      </thead>
      <tbody>
        {rows.map((row, index) => <tr key={index}>{row.map((text, column) => <td key={column}>{cell(text, (index + 1) * headers.length + column)}</td>)}</tr>)}
      </tbody>
    </table>
  );
};

interface TextProps {
  text: string;
  parts: MarkdownParts;
}

/** Bold, code or a link never runs across a line break: each line is read by itself. */
const MarkdownLines = ({ text, parts, noted }: TextProps & { noted?: Noted }): JSX.Element => {
  let at = noted?.at ?? 0;
  return (
    <>
      {text.split("\n").map((line, index) => {
        const nodes = readLine(line, parts);
        const here = noted && { at, notes: noted.notes };
        if (noted) at += lengthOf(nodes) + 1;
        const edited = here?.notes.edited;
        if (!here || !edited || edited.from >= at - 1 || edited.to <= here.at) return <Fragment key={index}>{index > 0 && <br />}{drawn(nodes, parts, here)}</Fragment>;
        // They may go on over a line break: that one stands in them.
        const begins = edited.from >= here.at;
        return (
          <Fragment key={index}>
            {begins && <>{index > 0 && <br />}{drawn(cut(nodes, 0, edited.from - here.at), parts, here)}{editedWords(edited, here.notes)}</>}
            {drawn(cut(nodes, edited.to - here.at, Infinity), parts, { at: edited.to, notes: here.notes })}
          </Fragment>
        );
      })}
    </>
  );
};

/** The nodes of a line that read `from`..`to` of it. */
const cut = (nodes: readonly LineNode[], from: number, to: number): LineNode[] => {
  let at = 0;
  return nodes.flatMap((node): LineNode[] => {
    const length = lengthOf([node]);
    const [first, last] = [Math.max(from - at, 0), Math.min(to - at, length)];
    at += length;
    if (last <= first) return [];
    if (last - first === length) return [node];
    if ("children" in node) return [{ ...node, children: cut(node.children, first, last) }];
    const words = (node.reads ?? inlineNodeText(node)).slice(first, last);
    return [node.type === "code" ? { ...node, text: words } : "label" in node ? { ...node, label: words } : { type: "text", text: words }];
  });
};

const codeWords = (content: string, at: number, notes: MarkdownNotes): JSX.Element => {
  const { edited } = notes;
  if (!edited) return markedText(content, at, notes);
  const [from, to] = [Math.max(edited.from - at, 0), edited.to - at];
  return <>{markedText(content.slice(0, from), at, notes)}{editedWords(edited, notes)}{markedText(content.slice(to), at + to, notes)}</>;
};

/** One line of markdown without blocks (a checklist item): links, code, bold and mentions as a message shows them. */
export const MarkdownLine = ({ text, parts }: TextProps): JSX.Element => <>{drawn(readLine(text, parts), parts)}</>;

/** Pieces of a text that is not markdown (an Accord's subject), drawn as a line's are. */
export const MarkdownPieces = ({ pieces, parts }: { pieces: readonly MarkdownInlineNode[]; parts: LineParts }): JSX.Element => <>{drawn(pieces, parts)}</>;

/** What a line's nodes need of the parts. */
type LineParts = Pick<MarkdownParts, "piece" | "mentions">;

/** `reads`: the words of the document a text stands for when it is drawn in others (the main session's `@handle`, by its name alone). */
type LineNode = MarkdownInlineNode & { reads?: string };

const readLine = (text: string, parts: MarkdownParts): readonly LineNode[] => withMentions(parseMarkdownInline(text, parts.inline), parts.mentions);

/** A paper's text has the stars of `*words*` (DOCUMENT_INLINE), on the phone too, where they are drawn as emphasis. */
const starsOf = (node: LineNode): number => (node.type === "emphasis" ? 1 : 0);

const lengthOf = (nodes: readonly LineNode[]): number =>
  nodes.reduce((sum, node) => sum + ("children" in node ? lengthOf(node.children) + 2 * starsOf(node) : (node.reads ?? inlineNodeText(node)).length), 0);

/** Where members are chips, the parser's mentions are written back as text and
 *  read again by the shared rule: only a member's exact `@handle` stays one. */
const withMentions = (nodes: readonly MarkdownInlineNode[], mentions: MarkdownParts["mentions"]): readonly LineNode[] => {
  if (!mentions) return nodes;
  const read: LineNode[] = [];
  let run = "";
  const flush = (): void => {
    if (run) read.push(...mentionNodes(run, mentions(run), () => "text"));
    run = "";
  };
  for (const node of nodes) {
    if (node.type === "text") run += node.text;
    else if (node.type === "mention") run += `@${node.handle}`;
    else {
      flush();
      read.push(...("children" in node ? [{ ...node, children: [...withMentions(node.children, mentions)] }] : node.type === "code" ? codeWithMentions(node, mentions) : [node]));
    }
  }
  flush();
  return read;
};

/** A text cut at its members: each a mention, the rest as `typeOf` says. */
const mentionNodes = (text: string, pieces: readonly SessionsMentionPiece[], typeOf: (text: string) => "text" | "code"): LineNode[] => {
  let at = 0;
  return pieces.map(({ handle, text: words }): LineNode => {
    const reads = handle !== undefined ? `@${handle}` : text.startsWith(words, at) ? words : `@${words}`;
    at += reads.length;
    if (handle !== undefined) return { type: "mention", handle };
    return { type: typeOf(words), text: words, ...(reads === words ? {} : { reads }) };
  });
};

/** A member's handle in code is the member's chip, between the code around it; the rest of the code stays as written. */
const codeWithMentions = (node: MarkdownInlineNode & { type: "code" }, mentions: NonNullable<MarkdownParts["mentions"]>): LineNode[] => {
  const pieces = mentions(node.text);
  return pieces.some(({ handle }) => handle !== undefined) ? mentionNodes(node.text, pieces, (text) => (text.trim() ? "code" : "text")) : [node];
};

const isChip = (node: MarkdownInlineNode | undefined, parts: LineParts): boolean =>
  node?.type === "chatLink" || node?.type === "artifactLink" || (parts.mentions !== undefined && node?.type === "mention");

/** A chip at this end of a node: the node itself, or the last one of bold text. */
const chipAt = (node: MarkdownInlineNode | undefined, end: 0 | -1, parts: LineParts): boolean =>
  node && "children" in node ? chipAt(node.children.at(end), end, parts) : isChip(node, parts);

/** A line's nodes, each chip on one line with the marks around it (chipEdges);
 *  bold text with a chip at its end takes the marks beside it in. */
const drawn = (nodes: readonly LineNode[], parts: LineParts, noted?: Noted): ReactNode => {
  const texts = nodes.map((node) => (node.type === "text" ? node.text : ""));
  const edges = nodes.map((node, index) => {
    const before = chipAt(node, 0, parts) ? chipEdges(texts[index - 1] ?? "", "")[0] : "";
    const after = chipAt(node, -1, parts) ? chipEdges("", texts[index + 1] ?? "")[1] : "";
    if (before) texts[index - 1] = texts[index - 1]!.slice(0, -before.length);
    if (after) texts[index + 1] = texts[index + 1]!.slice(after.length);
    return { before, after };
  });
  let at = noted?.at ?? 0;
  // The next words of the line, with its notes on them.
  const words = (text: string): ReactNode => {
    if (!noted || !text) return text;
    at += text.length;
    return markedText(text, at - text.length, noted.notes);
  };
  const whole = (piece: ReactNode, reads: string, picture?: string): ReactNode => {
    if (!noted) return piece;
    at += reads.length;
    return markedPiece(piece, at - reads.length, reads.length, noted.notes, picture);
  };
  return nodes.map((node, index) => {
    const { before, after } = edges[index]!;
    if (node.type === "text") {
      const text = node.reads === undefined ? words(texts[index]!) : whole(node.text, node.reads);
      return noted ? <Fragment key={index}>{text}</Fragment> : text;
    }
    if (!("children" in node)) {
      const [first, piece, last] = [words(before), drawnPiece(node, parts, noted, whole, words), words(after)];
      return isChip(node, parts) ? <span key={index} className="chat-chip-line">{first}{piece}{last}</span> : <Fragment key={index}>{piece}</Fragment>;
    }
    const Weight = node.type === "strong" ? "strong" : "em";
    const inside: LineNode[] = before || after ? [{ type: "text", text: before }, ...node.children, { type: "text", text: after }] : node.children;
    const children = drawn(inside, parts, noted && { at: at + starsOf(node), notes: noted.notes });
    if (noted) at += lengthOf(inside) + 2 * starsOf(node);
    return <Weight key={index}>{children}</Weight>;
  });
};

/** A piece with its place: plain code is its words, anything else is one whole. */
const drawnPiece = (
  node: MarkdownPiece & { reads?: string }, parts: LineParts, noted: Noted | undefined, whole: (piece: ReactNode, reads: string, picture?: string) => ReactNode, words: (text: string) => ReactNode
): ReactNode => {
  const piece = parts.piece(node);
  const plain = noted && node.type === "code" && node.reads === undefined && isValidElement(piece) && piece.type === "code";
  return plain ? cloneElement(piece as ReactElement, undefined, words(node.text)) : whole(piece, node.reads ?? inlineNodeText(node), node.type === "picture" ? node.name : undefined);
};
