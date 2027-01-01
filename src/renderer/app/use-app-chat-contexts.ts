import { leaveByLink } from "../components/chat/chat-reading-place";
import { openTaskChat } from "../components/tasks/open-task-chat";
import { type SubagentProvidersActions } from "../components/chat/subagent-providers-context";
import * as React from "react";
import type { AppState } from "./app-state";
import type { AppNavigation } from "./use-app-navigation";
import type { ChatActions } from "./chat-action-types";

export function useAppChatContexts(state: AppState, chatActions: ChatActions, navigation: AppNavigation) {
  // Fork to new chat: a fork made after she went to another chat or screen
  // is opened from its notice as the sidebar opens a chat, as navigation
  // stands when she clicks it.
  const openChatRef = React.useRef(navigation.openChat);
  openChatRef.current = navigation.openChat;
  const openChat = React.useCallback((conversationId: string): void => openChatRef.current(conversationId), []);
  const forkToNewChat = (participantId: string): void => {
    void chatActions.forkChatParticipantToNewChat(participantId, { openChat });
  };
  const { openSettingsSection } = navigation;
  // The side panel's Agents (sub-agent providers): the CLIs found here and the
  // change, through a ref so the context changes only with what it shows.
  const updateSubagentsRef = React.useRef(chatActions.updateChatSubagentProviders);
  updateSubagentsRef.current = chatActions.updateChatSubagentProviders;
  const addMemberRef = React.useRef(chatActions.addChatAgentMember);
  addMemberRef.current = chatActions.addChatAgentMember;
  const subagentActions = React.useMemo<SubagentProvidersActions>(() => ({
    agents: state.agents,
    providers: state.settings.providers,
    hosts: state.settings.cliProviderHosts ?? [],
    update: (change) => updateSubagentsRef.current(change),
    addMember: (kind) => addMemberRef.current(kind),
    openSetup: () => openSettingsSection("general"),
    openPlugins: () => openSettingsSection("plugins"),
    openEnvironment: () => openSettingsSection("environment")
  }), [state.agents, state.settings.providers, state.settings.cliProviderHosts, openSettingsSection]);
  const urgentAlertActions = React.useMemo(() => ({
    openAlertSettings: () => openSettingsSection("alerts"),
    openServerSettings: () => openSettingsSection("machines")
  }), [openSettingsSection]);
  const listedChats = React.useMemo(
    () => new Map(state.summaries.filter((summary) => summary.kind === "chat").map((summary) => [summary.id, summary])),
    [state.summaries]
  );
  const listedRef = React.useRef(listedChats);
  listedRef.current = listedChats;
  const openLinkedChat = React.useCallback((conversationId: string): void => {
    // Not in the list, it may not be on this computer: that is asked first.
    if (!listedRef.current.has(conversationId)) return void openTaskChat({ conversationId });
    leaveByLink(conversationId);
    openChat(conversationId);
  }, [openChat]);
  return { forkToNewChat, openChat: openLinkedChat, listedChats, subagentActions, urgentAlertActions };
}
