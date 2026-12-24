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

const isChip = (node: MarkdownInlineNode | undefined, memberChips: boolean): boolean =>
  node?.type === "chatLink" || (memberChips && node?.type === "mention");

/** A chip at this end of a node: the node itself, or the last one of bold text. */
const chipAt = (node: MarkdownInlineNode | undefined, end: 0 | -1, memberChips: boolean): boolean =>
  node?.type === "strong" ? chipAt(node.children.at(end), end, memberChips) : isChip(node, memberChips);

/** A line's nodes, each chip on one line with the marks around it (chipEdges);
 *  bold text with a chip at its end takes the marks beside it in. */
export function renderAroundChips(
  nodes: readonly MarkdownInlineNode[], keyPrefix: string, memberChips: boolean, render: (node: MarkdownInlineNode, key: string) => ReactNode
): ReactNode[] {
  const texts = nodes.map((node) => (node.type === "text" ? node.text : ""));
  const edges = nodes.map((node, index) => {
    const before = chipAt(node, 0, memberChips) ? chipEdges(texts[index - 1] ?? "", "")[0] : "";
    const after = chipAt(node, -1, memberChips) ? chipEdges("", texts[index + 1] ?? "")[1] : "";
    if (before) texts[index - 1] = texts[index - 1]!.slice(0, -before.length);
    if (after) texts[index + 1] = texts[index + 1]!.slice(after.length);
    return { before, after };
  });
  return nodes.map((node, index) => {
    const key = `${keyPrefix}-${index}`;
    const { before, after } = edges[index]!;
    if (isChip(node, memberChips)) return <span key={key} className="chat-chip-line">{before}{render(node, key)}{after}</span>;
    if (node.type === "text") return texts[index];
    if (node.type !== "strong" || !(before || after)) return render(node, key);
    return render({ ...node, children: [{ type: "text", text: before }, ...node.children, { type: "text", text: after }] }, key);
  });
}
