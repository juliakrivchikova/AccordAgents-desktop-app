import { revokePendingImageUrls } from "../components/chat/use-chat-composer-images";
import type { ChatSkillMention, PluginCatalogItem } from "../../shared/types";
import type { DraftPluginMention } from "../components/chat/chat-composer-draft-utils";
import { pluginNewChatDraft, pluginNewChatMentions } from "./plugin-new-chat";
import * as React from "react";
import type { AppState } from "./app-state";
import type { ConversationActions } from "./use-conversation-actions";

export function usePluginNewChat(state: AppState, conversationActions: ConversationActions) {
  const [newChatPrefill, setNewChatPrefill] = React.useState<{
    key: number;
    prompt: string;
    pluginMentions: DraftPluginMention[];
    skillMentions: ChatSkillMention[];
  }>();

  const tryPluginInNewChat = (plugin: PluginCatalogItem): void => {
    if (state.busy) {
      return;
    }
    const draft = pluginNewChatDraft(plugin);
    if (!draft.trim()) {
      return;
    }
    void conversationActions.newChatSession().then((started) => {
      if (!started) {
        return;
      }
      // The plugin's own draft: its text and picks replace what New chat
      // kept (picks without their token in the text drop by themselves).
      state.setQuestion(draft);
      state.setNewChatPendingImages((current) => {
        revokePendingImageUrls(current);
        return [];
      });
      const mentions = pluginNewChatMentions(plugin, draft);
      state.setNewChatPluginMentions(mentions.pluginMentions);
      state.setNewChatSkillMentions(mentions.skillMentions);
      setNewChatPrefill({
        key: Date.now(),
        prompt: draft,
        ...mentions
      });
      state.setRailView("chats");
      state.setSidebarCollapsed(false);
    });
  };
  return { newChatPrefill, tryPluginInNewChat };
}
