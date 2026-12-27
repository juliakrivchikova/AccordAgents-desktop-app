import { withChatReferenceWords } from "./markdownInline";
import { pickedElementLabel, splitPickedElements } from "./pickedElements";

/** Chats a server lists for the phone, newest first; beyond them only pins. */
export const MOBILE_CHAT_LIST_LIMIT = 100;

/** How the phone's chat list names a chat's group and its last words; the
 *  phone uses the same for a chat it started, until the server lists it. */
export function mobileChatGroupLabel(repoPath: string | undefined): string {
  if (!repoPath) {
    return "AccordAgents";
  }
  const parts = repoPath.split(/[\\/]+/).filter(Boolean);
  return parts[parts.length - 1] || "AccordAgents";
}

export function mobileSnippet(content: string | undefined): string {
  const { text, elements } = splitPickedElements(content ?? "");
  const words = text.trim() || elements.map((element) => pickedElementLabel(element)).map(({ tag, words }) => `${tag} ${words}`).join(", ");
  const normalized = withChatReferenceWords(words).replace(/\s+/g, " ").trim();
  if (!normalized) {
    return "No messages yet";
  }
  return normalized.length > 84 ? `${normalized.slice(0, 81)}...` : normalized;
}
