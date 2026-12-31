import { memo, useMemo, type ReactNode } from "react";
import { Markdown, type MarkdownParts, type MarkdownPiece } from "@/components/content/markdown";
import { t, useLocale } from "@/renderer/lib/i18n";
import { sessionsMentionPieces } from "../../../shared/mainSessionView";
import { parseInlineCodeFileLinkTarget } from "../../../shared/markdownInline";
import { FileLink } from "./local-file-link";
import { useChatSessionsLinks, type ChatSessionsLinks } from "../chat/chat-sessions-links";
import { CopyButton } from "../primitives";
import { ArtifactLink, ExternalLink, MessageLink } from "./markdown-links";
import { ChatLink } from "./markdown-chips";
import { Mention } from "./markdown-mentions";
import { InlineVisualization } from "./inline-visualization";

export { MessageLinkContext, useFocusChatMessage, markRenderedMessage, ExternalLink } from "./markdown-links";

/** A message's markdown. `recognizedCommand`: `/goal` is read as the command it starts. */
interface MarkdownTextProps {
  content: string;
  recognizedCommand?: "goal";
  visualizationMessageId?: string;
}

export const MarkdownText = memo(({ content, recognizedCommand, visualizationMessageId }: MarkdownTextProps): JSX.Element => {
  useLocale();
  return <Markdown content={content} parts={useMarkdownParts(recognizedCommand, visualizationMessageId)} />;
});
MarkdownText.displayName = "MarkdownText";

/** How the desktop draws a message's code, links and members; in the sessions view members' handles go by the shared rule. */
export const useMarkdownParts = (recognizedCommand?: "goal", messageId?: string): MarkdownParts => {
  const locale = useLocale();
  const links = useChatSessionsLinks();
  return useMemo(() => ({
    code: drawCode, piece: drawPiece, inline: { recognizedCommand }, mentions: links && mentionsOf(links),
    visualization: messageId ? (path: string) => <InlineVisualization key={messageId + path} messageId={messageId} path={path} /> : undefined
  }), [links, locale, recognizedCommand, messageId]);
};

const mentionsOf = ({ byHandle, mainHandle }: ChatSessionsLinks): MarkdownParts["mentions"] =>
  (text) => sessionsMentionPieces(text, (handle) => byHandle.has(handle), (handle) => handle === mainHandle?.toLowerCase());

/** A code block with its own copy button at its top right, shown while the
 *  block is hovered, as Claude shows it (the User, 2026-11-28). */
const drawCode = (content: string, _language?: string, words?: ReactNode): ReactNode => (
  <div className="markdown-code-block">
    <pre className="markdown-code">
      <code>{words ?? content}</code>
    </pre>
    <CopyButton text={content} label={t("Copy code")} size="xs" floating className="markdown-code-copy" data-testid="markdown-code-copy" />
  </div>
);

const drawPiece = (piece: MarkdownPiece): ReactNode => {
  switch (piece.type) {
    case "code": {
      const file = parseInlineCodeFileLinkTarget(piece.text);
      return file ? <FileLink {...file} label={piece.text} variant="inline-code" /> : <code>{piece.text}</code>;
    }
    case "command":
      return <span className="chat-command-token">/{piece.command}</span>;
    case "mention":
      return <Mention handle={piece.handle} />;
    case "messageLink":
      return <MessageLink messageId={piece.messageId} label={piece.label ?? t("↳ message")} />;
    case "artifactLink":
      return <ArtifactLink artifactId={piece.artifactId} label={piece.label} />;
    case "chatLink":
      return <ChatLink conversationId={piece.conversationId} label={piece.label} />;
    case "fileLink":
      return <FileLink path={piece.path} label={piece.label} line={piece.line} column={piece.column} />;
    // Only a paper reads pictures (decision-card.tsx).
    case "picture":
      return piece.label || piece.name;
    case "externalLink":
      return <ExternalLink url={piece.url} label={piece.label} />;
  }
};
