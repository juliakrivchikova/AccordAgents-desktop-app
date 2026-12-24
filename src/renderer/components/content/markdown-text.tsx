import { memo, useMemo, type ReactNode } from "react";
import { parseInlineCodeFileLinkTarget, parseMarkdownInline, type MarkdownInlineNode } from "../../../shared/markdownInline";
import { markdownBlocks, sameMarkdownBlock, type MarkdownBlock } from "../../../shared/markdownBlocks";
import { FileLink } from "./local-file-link";
import { useChatSessionsLinks, type ChatSessionsLinks } from "../chat/chat-sessions-links";
import { CopyButton } from "../primitives";
import { ArtifactLink, ExternalLink, MessageLink } from "./markdown-links";
import { ChatLink, renderAroundChips } from "./markdown-chips";
import { InlineCode, Mention, withSessionsMentions } from "./markdown-mentions";

export { MessageLinkContext, useFocusChatMessage, markRenderedMessage, ExternalLink } from "./markdown-links";

function MarkdownTextView({ content, recognizedCommand }: { content: string; recognizedCommand?: "goal" }): JSX.Element {
  const blocks = useMemo(() => markdownBlocks(content), [content]);
  const sessionsLinks = useChatSessionsLinks();
  if (blocks.length === 0) {
    return <div className="markdown-text" />;
  }
  return (
    <div className="markdown-text">
      {blocks.map((block, index) => (
        <MarkdownBlockView key={index} block={block} index={index} recognizedCommand={recognizedCommand} sessionsLinks={sessionsLinks} />
      ))}
    </div>
  );
}

/** How a message's inline text is read: `/goal` as the command it starts,
 *  and in the sessions view members' handles by the shared rule. */
type InlineOptions = { recognizedCommand?: "goal"; sessionsLinks?: ChatSessionsLinks };

export const MarkdownText = memo(MarkdownTextView);
MarkdownText.displayName = "MarkdownText";

interface MarkdownBlockViewProps extends InlineOptions {
  block: MarkdownBlock;
  index: number;
}

/**
 * One block, drawn again only when it changed. While a reply streams, the
 * text is parsed whole on every chunk (cheap) but only the block still being
 * written is drawn again (an open code block, a table or a list in progress
 * is that one block); the finished ones stay as they are, and a correction
 * of earlier text changes its own block, which is then drawn again.
 */
const MarkdownBlockView = memo(
  ({ block, index, recognizedCommand, sessionsLinks }: MarkdownBlockViewProps): JSX.Element => (
    <>{renderMarkdownBlock(block, index, { recognizedCommand, sessionsLinks })}</>
  ),
  (before, after) => before.index === after.index && before.recognizedCommand === after.recognizedCommand
    && before.sessionsLinks === after.sessionsLinks && sameMarkdownBlock(before.block, after.block)
);
MarkdownBlockView.displayName = "MarkdownBlockView";

/** A code block with its own copy button at its top right, shown while the
 *  block is hovered, as Claude shows it (the User, 2026-11-28). */
const MarkdownCodeBlock = ({ content }: { content: string }): JSX.Element => (
  <div className="markdown-code-block">
    <pre className="markdown-code">
      <code>{content}</code>
    </pre>
    <CopyButton text={content} label="Copy code" size="xs" floating className="markdown-code-copy" data-testid="markdown-code-copy" />
  </div>
);

function renderMarkdownBlock(block: MarkdownBlock, index: number, inline: InlineOptions): ReactNode {
  if (block.type === "heading") {
    return (
      // Every level renders as h4 so the element never competes with the surrounding
      // page structure; aria-level carries the real depth so heading navigation is not flat.
      <h4 key={index} className={`markdown-heading markdown-heading-${block.level}`} aria-level={block.level + 3}>
        {renderInlineWithBreaks(block.text, `h-${index}`, inline)}
      </h4>
    );
  }
  if (block.type === "code") {
    return <MarkdownCodeBlock content={block.content} key={index} />;
  }
  if (block.type === "ol") {
    return (
      <ol className="markdown-list" key={index} start={block.start}>
        {block.items.map((item, itemIndex) => (
          <li key={itemIndex}>{renderInlineWithBreaks(item, `li-${index}-${itemIndex}`, inline)}</li>
        ))}
      </ol>
    );
  }
  if (block.type === "ul") {
    return (
      <ul className="markdown-list" key={index}>
        {block.items.map((item, itemIndex) => (
          <li key={itemIndex}>{renderInlineWithBreaks(item, `li-${index}-${itemIndex}`, inline)}</li>
        ))}
      </ul>
    );
  }
  if (block.type === "table") {
    return (
      <div className="markdown-table-wrap" key={index}>
        <table className="markdown-table">
          <thead>
            <tr>
              {block.headers.map((header, headerIndex) => (
                <th key={headerIndex} scope="col">
                  {renderInlineWithBreaks(tableCellText(header), `t-${index}-h-${headerIndex}`, inline)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {block.rows.map((row, rowIndex) => (
              <tr key={rowIndex}>
                {block.headers.map((_, cellIndex) => (
                  <td key={cellIndex}>{renderInlineWithBreaks(tableCellText(row[cellIndex] ?? ""), `t-${index}-${rowIndex}-${cellIndex}`, inline)}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  }
  if (block.type === "paragraph") {
    return <p key={index}>{renderInlineWithBreaks(block.lines.join("\n"), `p-${index}`, inline)}</p>;
  }
  if (block.type === "quote") {
    return (
      <blockquote className="markdown-quote" key={index}>
        {block.blocks.map((inner, innerIndex) => renderMarkdownBlock(inner, innerIndex, inline))}
      </blockquote>
    );
  }
  return null;
}

/** A table cell's text with its "<br>" as a line break: a cell has no other
 *  way to hold one (GitHub draws it so). Inside code it stays as written. */
function tableCellText(text: string): string {
  return text.split(/(`[^`]*`)/).map((part, index) => (index % 2 === 1 ? part : part.replace(/<br\s*\/?>/gi, "\n"))).join("");
}

function renderInlineWithBreaks(text: string, keyPrefix: string, inline: InlineOptions): ReactNode[] {
  return text.split("\n").flatMap((line, index, lines) => {
    const nodes = renderInline(line, `${keyPrefix}-${index}`, inline);
    return index < lines.length - 1 ? [...nodes, <br key={`${keyPrefix}-br-${index}`} />] : nodes;
  });
}

export function renderInline(text: string, keyPrefix: string, inline: InlineOptions): ReactNode[] {
  const nodes = parseMarkdownInline(text, { recognizedCommand: inline.recognizedCommand });
  return renderInlineNodes(inline.sessionsLinks ? withSessionsMentions(nodes, inline.sessionsLinks) : nodes, keyPrefix, inline);
}

function renderInlineNodes(nodes: readonly MarkdownInlineNode[], keyPrefix: string, inline: InlineOptions): ReactNode[] {
  return renderAroundChips(nodes, Boolean(inline.sessionsLinks), (node, index) => renderInlineNode(node, `${keyPrefix}-${index}`, inline));
}

function renderInlineNode(node: MarkdownInlineNode, key: string, inline: InlineOptions): ReactNode {
  if (node.type === "text") {
    return node.text;
  }
  if (node.type === "strong") {
    return <strong key={key}>{renderInlineNodes(node.children, key, inline)}</strong>;
  }
  if (node.type === "code") {
    const fileTarget = parseInlineCodeFileLinkTarget(node.text);
    if (fileTarget) {
      return (
        <FileLink
          key={key}
          path={fileTarget.path}
          label={node.text}
          line={fileTarget.line}
          column={fileTarget.column}
          variant="inline-code"
        />
      );
    }
    return <InlineCode key={key} text={node.text} />;
  }
  if (node.type === "command") {
    return <span key={key} className="chat-command-token">/{node.command}</span>;
  }
  if (node.type === "mention") {
    return <Mention key={key} handle={node.handle} />;
  }
  if (node.type === "messageLink") {
    return <MessageLink key={key} messageId={node.messageId} label={node.label ?? "↳ message"} />;
  }
  if (node.type === "artifactLink") {
    return <ArtifactLink key={key} artifactId={node.artifactId} label={node.label} />;
  }
  if (node.type === "chatLink") {
    return <ChatLink key={key} conversationId={node.conversationId} label={node.label} />;
  }
  if (node.type === "fileLink") {
    return <FileLink key={key} path={node.path} label={node.label} line={node.line} column={node.column} />;
  }
  if (node.type === "externalLink") {
    return <ExternalLink key={key} url={node.url} label={node.label} />;
  }
  return null;
}

