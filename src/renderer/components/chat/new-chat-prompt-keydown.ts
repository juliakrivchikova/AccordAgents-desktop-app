import type { KeyboardEvent } from "react";

import type { useChatComposerMentions } from "./use-chat-composer-mentions";

/** Keys on the New chat prompt: they move through and pick from the open
 *  file, slash and member menus, Escape closes them, Enter starts the chat. */
export function handleNewChatPromptKeyDown(
  event: KeyboardEvent<HTMLTextAreaElement>,
  mentions: ReturnType<typeof useChatComposerMentions>,
  startChat: () => Promise<void>
): void {
  if (mentions.visibleFileOptions.length > 0 && event.key === "ArrowDown") {
    event.preventDefault();
    mentions.setFileIndex((current) => (current + 1) % mentions.visibleFileOptions.length);
    return;
  }
  if (mentions.visibleFileOptions.length > 0 && event.key === "ArrowUp") {
    event.preventDefault();
    mentions.setFileIndex((current) => (current - 1 + mentions.visibleFileOptions.length) % mentions.visibleFileOptions.length);
    return;
  }
  if (mentions.visibleFileOptions.length > 0 && (event.key === "Enter" || event.key === "Tab")) {
    event.preventDefault();
    mentions.insertFileMention(mentions.visibleFileOptions[mentions.fileIndex] ?? mentions.visibleFileOptions[0]);
    return;
  }
  if (mentions.slashNavCount > 0 && event.key === "ArrowDown") {
    event.preventDefault();
    mentions.moveSlashActive(1);
    return;
  }
  if (mentions.slashNavCount > 0 && event.key === "ArrowUp") {
    event.preventDefault();
    mentions.moveSlashActive(-1);
    return;
  }
  if (mentions.slashNavCount > 0 && (event.key === "Enter" || event.key === "Tab")) {
    event.preventDefault();
    mentions.activateSlashNavAtIndex(mentions.slashActiveIndex);
    return;
  }
  if (mentions.slashSearching && (event.key === "Enter" || event.key === "Tab")) {
    // Until the search answers, Enter would send the "/query" being typed.
    event.preventDefault();
    return;
  }
  if (mentions.mentionOptions.length > 0 && event.key === "ArrowDown") {
    event.preventDefault();
    mentions.setMentionIndex((current) => (current + 1) % mentions.mentionOptions.length);
    return;
  }
  if (mentions.mentionOptions.length > 0 && event.key === "ArrowUp") {
    event.preventDefault();
    mentions.setMentionIndex((current) => (current - 1 + mentions.mentionOptions.length) % mentions.mentionOptions.length);
    return;
  }
  if (mentions.mentionOptions.length > 0 && (event.key === "Enter" || event.key === "Tab")) {
    event.preventDefault();
    mentions.insertMention(mentions.mentionOptions[mentions.mentionIndex] ?? mentions.mentionOptions[0]);
    return;
  }
  if (event.key === "Escape") {
    mentions.setMentionQuery(undefined);
    mentions.setFileQuery(undefined);
    mentions.setSkillQuery(undefined);
    return;
  }
  if (event.key === "Enter" && !event.shiftKey) {
    event.preventDefault();
    if (event.repeat) return;
    void startChat();
  }
}
