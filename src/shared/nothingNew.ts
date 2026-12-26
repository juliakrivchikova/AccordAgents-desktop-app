import type { ChatMessage, ChatMessageMetadata } from "./types";

/** What the main session ends a turn with when nothing in it is new for the
 *  User (the User, 2026-12-26). Asked to write nothing at all, Claude Code
 *  still wrote a line in most turns: it asks its model again after an empty
 *  answer. The app takes these words out of the reply; nobody is shown them. */
export const NOTHING_NEW = "[[nothing new]]";

const ON_ITS_OWN_LINE = /^[ \t]*[`"'*_]*\[\[nothing new\]\][`"'*_.]*[ \t]*$/gim;
const AT_THE_END = /[`"'*_]*\[\[nothing new\]\][`"'*_.]*\s*$/i;

/** A reply without those words. */
export function withoutNothingNew(text: string): string {
  const rest = text.replace(ON_ITS_OWN_LINE, "").replace(AT_THE_END, "");
  return rest === text ? text : rest.trim();
}

/** A reply still being written without them, nor their beginning. */
export function withoutNothingNewYet(text: string): string {
  const rest = text.replace(ON_ITS_OWN_LINE, "").replace(AT_THE_END, "");
  const lineStart = rest.lastIndexOf("\n") + 1;
  const line = rest.slice(lineStart).replace(/^[\s`"'*_]+/, "").toLowerCase();
  if (line && NOTHING_NEW.startsWith(line)) return rest.slice(0, lineStart).trimEnd();
  return rest === text ? text : rest.trimEnd();
}

/** Whether a member's finished reply tells the User something: she is
 *  notified of it and its chat turns unread. Not one that ended with nothing
 *  new, nor, in a chat with a main session, what members ask each other and
 *  answer: the main session reads that and tells her what matters. */
export function isReplyNews(message: Pick<ChatMessage, "metadata">, hasMainSession: boolean): boolean {
  const metadata: ChatMessageMetadata | undefined = message.metadata;
  return !metadata?.nothingNew && !(hasMainSession && (metadata?.requestAnswer || metadata?.participantRequest?.source === "mcp"));
}
