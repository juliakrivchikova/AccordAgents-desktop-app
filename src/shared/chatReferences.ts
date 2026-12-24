import { markdownBlocks, type MarkdownBlock } from "./markdownBlocks";
import { parseMarkdownInline, type MarkdownInlineNode } from "./markdownInline";

/*
 * A member's reference to another chat, `[title](#chat:<conversationId>)`:
 * the text keeps the words, and under the reply each chat has a card that
 * opens it, on the desktop and on the phone (docs/cross-chat-messages.md).
 */

/** How the tools that give a member a chat's id say it is written. It says
 *  what the reference is and nothing on when to use one: that is the
 *  member's own to decide (the User, 2026-12-24). */
export const CHAT_REFERENCE_SYNTAX =
  "In a reply, [title](#chat:<conversationId>) refers to a chat: User sees the title in the text and, under the reply, a card that opens that chat.";

const NO_CHATS: readonly string[] = [];

/** The chats a reply refers to in the texts it is drawn as (its earlier words
 *  and posts, then its final text), each once, in the order it names them.
 *  Read from the blocks each text is drawn as, so what stands in code is an
 *  example, not a reference. */
export function chatReferencesOf(texts: readonly string[]): readonly string[] {
  if (!texts.some((text) => text.includes("#chat:"))) return NO_CHATS;
  const chats = new Set<string>();
  for (const text of texts) {
    for (const block of markdownBlocks(text)) {
      for (const line of linesOf(block)) collectChats(parseMarkdownInline(line), chats);
    }
  }
  return [...chats];
}

/** A block's lines of inline markdown, none for code. */
function linesOf(block: MarkdownBlock): readonly string[] {
  switch (block.type) {
    case "code": return [];
    case "heading": return [block.text];
    case "paragraph": return block.lines;
    case "ul":
    case "ol": return block.items;
    case "table": return [...block.headers, ...block.rows.flat()];
    case "quote": return block.blocks.flatMap(linesOf);
  }
}

function collectChats(nodes: readonly MarkdownInlineNode[], chats: Set<string>): void {
  for (const node of nodes) {
    if (node.type === "chatLink") chats.add(node.conversationId);
    else if (node.type === "strong") collectChats(node.children, chats);
  }
}
