import { accordClosedLaunchIds, accordProgressStatus, dockedAccordOfMessages, type AccordProgress, type DockedAccord } from "../../shared/accordProgress";
import type { ChatMessage } from "../../shared/types";
import type { Chat } from "../protocol/chats";
import { isKind, type QueueEntry } from "../queue/entry";

/** The chat's newest Accord, until she folds it into the chat, on any device. */
export const openAccordOf = (chat: Chat, messages: readonly ChatMessage[], entries: readonly QueueEntry[]): DockedAccord | undefined => {
  const accord = dockedAccordOfMessages(messages);
  const folding = entries.filter((entry) => isKind(entry, "message.system")).filter((entry) => entry.conversationId === chat.id && entry.status !== "refused");
  const folded = [...chat.accordClosed ?? [], ...accordClosedLaunchIds([...messages, ...folding.map((entry) => entry.payload.message)])];
  return accord && !folded.includes(accord.launchId) ? accord : undefined;
};

/** Where it stands: "Drafts 1/2", "v2, 1/2 signed". */
export const accordState = (progress: AccordProgress): string => accordProgressStatus(progress).replace(" · ", ", ");
