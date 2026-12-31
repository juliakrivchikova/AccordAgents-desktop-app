import { Fragment, memo, useMemo, type ReactNode } from "react";
import type { SessionsMentionPiece } from "../../shared/mainSessionView";
import { markdownBlocks, sameMarkdownBlock, type MarkdownBlock } from "../../shared/markdownBlocks";
import { chipEdges, parseMarkdownInline, type MarkdownInlineNode, type MarkdownInlineOptions } from "../../shared/markdownInline";

/** What a line holds besides words, bold and italic: code, a mention, a link, a reference. */
export type MarkdownPiece = Exclude<MarkdownInlineNode, { type: "text" | "strong" | "emphasis" }>;

/** What each app draws its own way. Keep it the same object between renders: with another one every block is drawn again. */
export interface MarkdownParts {
  code: (content: string, language?: string) => ReactNode;
  visualization?: (path: string) => ReactNode;
  piece: (piece: MarkdownPiece) => ReactNode;
  /** Around a table; without it, a plain box. */
  table?: (table: JSX.Element) => ReactNode;
  /** Given where a member is a chip (the sessions view): which `@handle` of a text is one (sessionsMentionPieces), inside code too. */
  mentions?: (text: string) => SessionsMentionPiece[];
  inline?: MarkdownInlineOptions;
  /** Each paragraph, heading, list and table in the direction of its own words. */
  dir?: "auto";
}

/** Markdown as both apps read it. The look is each app's own, by the classes `markdown-*`. */
export const Markdown = ({ content, parts }: { content: string; parts: MarkdownParts }): JSX.Element => {
  const visualizations = Boolean(parts.visualization && content.includes("\ue200visualize"));
  const blocks = useMemo(() => markdownBlocks(content, 0, visualizations), [content, visualizations]);
  return <div className="markdown-text">{blocks.map((block, index) => <Block key={index} block={block} parts={parts} />)}</div>;
};

interface BlockProps {
  block: MarkdownBlock;
  parts: MarkdownParts;
}

/**
 * One block, drawn again only when it changed. While a reply streams, the
 * text is parsed whole on every chunk (cheap) but only the block still being
 * written is drawn again (an open code block, a table or a list in progress
 * is that one block); the finished ones stay as they are, and a correction
 * of earlier text changes its own block, which is then drawn again.
 */
const Block = memo(
  ({ block, parts }: BlockProps): JSX.Element => {
    switch (block.type) {
      // Every level renders as h4 so the element never competes with the surrounding
      // page structure; aria-level carries the real depth so heading navigation is not flat.
      case "heading":
        return <h4 dir={parts.dir} className={`markdown-heading markdown-heading-${block.level}`} aria-level={block.level + 3}><MarkdownLines text={block.text} parts={parts} /></h4>;
      case "code":
        return <>{parts.code(block.content, block.language)}</>;
      case "visualization":
        return <>{parts.visualization?.(block.path)}</>;
      case "ol":
        return <ol dir={parts.dir} className="markdown-list" start={block.start} data-indent={block.indent || undefined}>{itemsOf(block.items, parts)}</ol>;
      case "ul":
        return <ul dir={parts.dir} className="markdown-list" data-indent={block.indent || undefined}>{itemsOf(block.items, parts)}</ul>;
      case "table": {
        const table = tableOf(block, parts);
        return <>{parts.table?.(table) ?? <div className="markdown-table-wrap">{table}</div>}</>;
      }
      case "paragraph":
        return <p dir={parts.dir}><MarkdownLines text={block.lines.join("\n")} parts={parts} /></p>;
      case "quote":
        return <blockquote dir={parts.dir} className="markdown-quote">{block.blocks.map((inner, index) => <Block key={index} block={inner} parts={parts} />)}</blockquote>;
    }
  },
  (before, after) => before.parts === after.parts && sameMarkdownBlock(before.block, after.block)
);
Block.displayName = "MarkdownBlock";

const itemsOf = (items: readonly string[], parts: MarkdownParts): JSX.Element[] =>
  items.map((item, index) => <li key={index}><MarkdownLines text={item} parts={parts} /></li>);

const tableOf = ({ headers, rows }: Extract<MarkdownBlock, { type: "table" }>, parts: MarkdownParts): JSX.Element => (
  <table dir={parts.dir} className="markdown-table">
    <thead>
      <tr>{headers.map((header, index) => <th key={index} scope="col"><MarkdownLines text={cellText(header)} parts={parts} /></th>)}</tr>
    </thead>
    <tbody>
      {rows.map((row, index) => <tr key={index}>{row.map((cell, column) => <td key={column}><MarkdownLines text={cellText(cell)} parts={parts} /></td>)}</tr>)}
    </tbody>
  </table>
);

/** A table cell's text with its "<br>" as a line break: a cell has no other
 *  way to hold one (GitHub draws it so). Inside code it stays as written. */
const cellText = (text: string): string =>
  text.split(/(`[^`]*`)/).map((part, index) => (index % 2 === 1 ? part : part.replace(/<br\s*\/?>/gi, "\n"))).join("");

interface TextProps {
  text: string;
  parts: MarkdownParts;
}

/** Bold, code or a link never runs across a line break: each line is read by itself. */
const MarkdownLines = ({ text, parts }: TextProps): JSX.Element => (
  <>{text.split("\n").map((line, index) => <Fragment key={index}>{index > 0 && <br />}<MarkdownLine text={line} parts={parts} /></Fragment>)}</>
);

/** One line of markdown without blocks (a checklist item): links, code, bold and mentions as a message shows them. */
export const MarkdownLine = ({ text, parts }: TextProps): JSX.Element =>
  <>{drawn(withMentions(parseMarkdownInline(text, parts.inline), parts.mentions), parts)}</>;

/** Where members are chips, the parser's mentions are written back as text and
 *  read again by the shared rule: only a member's exact `@handle` stays one. */
const withMentions = (nodes: readonly MarkdownInlineNode[], mentions: MarkdownParts["mentions"]): readonly MarkdownInlineNode[] => {
  if (!mentions) return nodes;
  const read: MarkdownInlineNode[] = [];
  let run = "";
  const flush = (): void => {
    if (run) read.push(...mentions(run).map((piece): MarkdownInlineNode => piece.handle !== undefined ? { type: "mention", handle: piece.handle } : { type: "text", text: piece.text }));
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

/** A member's handle in code is the member's chip, between the code around it; the rest of the code stays as written. */
const codeWithMentions = (node: MarkdownInlineNode & { type: "code" }, mentions: NonNullable<MarkdownParts["mentions"]>): MarkdownInlineNode[] => {
  const pieces = mentions(node.text);
  if (!pieces.some(({ handle }) => handle !== undefined)) return [node];
  return pieces.map(({ handle, text }) => handle !== undefined ? { type: "mention", handle } : { type: text.trim() ? "code" : "text", text });
};

const isChip = (node: MarkdownInlineNode | undefined, parts: MarkdownParts): boolean =>
  node?.type === "chatLink" || (parts.mentions !== undefined && node?.type === "mention");

/** A chip at this end of a node: the node itself, or the last one of bold text. */
const chipAt = (node: MarkdownInlineNode | undefined, end: 0 | -1, parts: MarkdownParts): boolean =>
  node && "children" in node ? chipAt(node.children.at(end), end, parts) : isChip(node, parts);

/** A line's nodes, each chip on one line with the marks around it (chipEdges);
 *  bold text with a chip at its end takes the marks beside it in. */
const drawn = (nodes: readonly MarkdownInlineNode[], parts: MarkdownParts): ReactNode => {
  const texts = nodes.map((node) => (node.type === "text" ? node.text : ""));
  const edges = nodes.map((node, index) => {
    const before = chipAt(node, 0, parts) ? chipEdges(texts[index - 1] ?? "", "")[0] : "";
    const after = chipAt(node, -1, parts) ? chipEdges("", texts[index + 1] ?? "")[1] : "";
    if (before) texts[index - 1] = texts[index - 1]!.slice(0, -before.length);
    if (after) texts[index + 1] = texts[index + 1]!.slice(after.length);
    return { before, after };
  });
  return nodes.map((node, index) => {
    const { before, after } = edges[index]!;
    if (node.type === "text") return texts[index];
    if (!("children" in node)) {
      const piece = parts.piece(node);
      return isChip(node, parts) ? <span key={index} className="chat-chip-line">{before}{piece}{after}</span> : <Fragment key={index}>{piece}</Fragment>;
    }
    const Weight = node.type === "strong" ? "strong" : "em";
    return <Weight key={index}>{drawn(before || after ? [{ type: "text", text: before }, ...node.children, { type: "text", text: after }] : node.children, parts)}</Weight>;
  });
};

