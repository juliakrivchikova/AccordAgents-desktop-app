import { ChatCircleIcon } from "@phosphor-icons/react";
import { useContext, type ReactNode } from "react";

import { chipEdges, type MarkdownInlineNode } from "../../../shared/markdownInline";
import { ListedChatsContext, MessageChatContext, OpenChatContext } from "../chat/listed-chats-context";

/** A reference to another chat in a message, `[title](#chat:<id>)`: a chip in
 *  the text, as a member's mention is, with the chat's title as it is now; it
 *  opens the chat (the User, 2026-12-24). Only its words where there is
 *  nothing to open: the chat on screen, or one not in the list. */
export const ChatLink = ({ conversationId, label }: { conversationId: string; label: string }): JSX.Element => {
  const messageChat = useContext(MessageChatContext);
  const chat = useContext(ListedChatsContext).get(conversationId);
  const openChat = useContext(OpenChatContext);
  if (!messageChat || messageChat === conversationId || !chat || !openChat) return <>{label}</>;
  return (
    <button type="button" className="chat-member-chip" aria-label={`Open chat ${chat.title}`} data-testid="chat-link" onClick={() => openChat(conversationId)}>
      <ChatCircleIcon size={14} aria-hidden />
      <span>{chat.title}</span>
    </button>
  );
};

/** A node drawn as a chip, bold or not. */
const isChip = (node: MarkdownInlineNode, memberChips: boolean): boolean =>
  node.type === "chatLink" || (memberChips && node.type === "mention") ||
  (node.type === "strong" && node.children.length === 1 && isChip(node.children[0]!, memberChips));

/** A line's nodes, each chip on one line with the marks around it (chipEdges). */
export function renderAroundChips(
  nodes: readonly MarkdownInlineNode[], keyPrefix: string, memberChips: boolean, render: (node: MarkdownInlineNode, key: string) => ReactNode
): ReactNode[] {
  const texts = nodes.map((node) => (node.type === "text" ? node.text : ""));
  const edges = nodes.map((node, index) => {
    if (!isChip(node, memberChips)) return undefined;
    const [before, after] = chipEdges(texts[index - 1] ?? "", texts[index + 1] ?? "");
    if (before) texts[index - 1] = texts[index - 1]!.slice(0, -before.length);
    if (after) texts[index + 1] = texts[index + 1]!.slice(after.length);
    return { before, after };
  });
  return nodes.map((node, index) => {
    const key = `${keyPrefix}-${index}`;
    const edge = edges[index];
    if (edge) return <span key={key} className="chat-chip-line">{edge.before}{render(node, key)}{edge.after}</span>;
    return node.type === "text" ? texts[index] : render(node, key);
  });
}
