import type React from "react";
import type { useChatComposerMentions } from "./use-chat-composer-mentions";
import type { useChatComposerSuggestions } from "./use-chat-composer-suggestions";

/** Keys the composer's textarea answers before Enter sends: menus, suggestions, Escape. Plain Enter sends through `submit`. */
export function handleComposerKeyDown(
  event: React.KeyboardEvent<HTMLTextAreaElement>,
  args: {
    mentions: ReturnType<typeof useChatComposerMentions>;
    suggestions: ReturnType<typeof useChatComposerSuggestions>;
    onDraftChange: (value: string) => void;
    submit: (now: boolean, held: boolean) => Promise<void>;
  }
): void {
  const { mentions, suggestions, onDraftChange, submit } = args;
      if (mentions.visibleHashOptionCount > 0 && event.key === "ArrowDown") {
        event.preventDefault();
        mentions.setFileIndex((current) => (current + 1) % mentions.visibleHashOptionCount);
        return;
      }
      if (mentions.visibleHashOptionCount > 0 && event.key === "ArrowUp") {
        event.preventDefault();
        mentions.setFileIndex((current) => (current - 1 + mentions.visibleHashOptionCount) % mentions.visibleHashOptionCount);
        return;
      }
      if (mentions.visibleHashOptionCount > 0 && (event.key === "Enter" || event.key === "Tab")) {
        event.preventDefault();
        mentions.insertHashOptionAtIndex(mentions.fileIndex);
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
      const suggestionKey = suggestions.handleKey(event);
      if (suggestionKey) {
        event.preventDefault();
        if (suggestionKey === "accept" && suggestions.offered) {
          mentions.pendingCaretRef.current = { value: suggestions.offered, position: suggestions.offered.length };
          onDraftChange(suggestions.offered);
        }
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
        void submit(event.metaKey || event.ctrlKey, event.repeat);
      }
}
