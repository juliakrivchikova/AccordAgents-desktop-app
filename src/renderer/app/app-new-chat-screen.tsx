import { NewChatScreen } from "../components/chat/new-chat-screen";
import { renderNewChatMemberMark } from "../components/chat/chat-member-mark";
import { chatRoleLabel } from "../components/chat/chat-conversation-data";
import type { AppState } from "./app-state";
import type { ConversationActions } from "./use-conversation-actions";
import type { ChatActions } from "./chat-action-types";
import type { AppNavigation } from "./use-app-navigation";
import type { usePluginNewChat } from "./use-plugin-new-chat";

export function AppNewChatScreen({ state, conversationActions, chatActions, navigation, newChatPrefill }: {
  state: AppState;
  conversationActions: ConversationActions;
  chatActions: ChatActions;
  navigation: AppNavigation;
  newChatPrefill: ReturnType<typeof usePluginNewChat>["newChatPrefill"];
}): JSX.Element {
  const { openSettingsSection } = navigation;
  return (
              <NewChatScreen
                prompt={state.question}
                pendingImages={state.newChatPendingImages}
                selectedFileMentions={state.newChatRepoFileMentions}
                selectedPluginMentions={state.newChatPluginMentions}
                selectedSkillMentions={state.newChatSkillMentions}
                repoPath={state.repoPath}
                repoInfo={state.repoInfo}
                selectedParticipantIds={state.selectedChatParticipantConfigIds}
                selectedParticipantRuntimeOverrides={state.selectedChatParticipantRuntimeOverrides}
                mainSessionProvider={state.newChatMainSessionProvider}
                onMainSessionProviderChange={state.setNewChatMainSessionProvider}
                mainSessionOverrideFor={state.newChatMainSessionOverrideFor}
                onMainSessionOverrideForChange={state.setNewChatMainSessionOverrideFor}
                onMainSessionStartAccessChange={state.setNewChatMainSessionStartAccess}
                settings={state.settings}
                summaries={state.summaries}
                agents={state.agents}
                initialPluginMentions={newChatPrefill?.pluginMentions}
                initialSkillMentions={newChatPrefill?.skillMentions}
                prefillPrompt={newChatPrefill?.prompt}
                prefillRequestKey={newChatPrefill?.key}
                busy={state.busy}
                onOpenChat={navigation.openChat}
                onRepoInfoChange={state.setRepoInfo}
                onBranchSwitch={conversationActions.keepNewChatBranch}
                onStopStart={() => void conversationActions.cancelReview()}
                renderParticipantAvatar={renderNewChatMemberMark}
                participantRoleLabel={(participant) => chatRoleLabel(state.settings.chatRoleConfigs, participant)}
                onPromptChange={state.setQuestion}
                onPendingImagesChange={state.setNewChatPendingImages}
                onSelectedFileMentionsChange={state.setNewChatRepoFileMentions}
                onSelectedPluginMentionsChange={state.setNewChatPluginMentions}
                onSelectedSkillMentionsChange={state.setNewChatSkillMentions}
                onRepoPathChange={conversationActions.chooseNewChatFolder}
                onRepoBlur={(path) => void conversationActions.inspectRepo(path)}
                onSelectRepo={() => void conversationActions.selectRepo()}
                onSelectedParticipantIdsChange={conversationActions.updateSelectedChatParticipantConfigIds}
                onSelectedParticipantRuntimeOverridesChange={state.setSelectedChatParticipantRuntimeOverrides}
                onOpenProviderSettings={() => openSettingsSection("general")}
                onRefreshAgents={() => conversationActions.refreshAgents({ force: true, trigger: "manual" })}
                onStart={(repoFileMentions, imageAttachments, skillMentions, fileAttachments, content) => chatActions.startChat({ repoFileMentions, imageAttachments, fileAttachments, skillMentions, content })}
                onStartAccord={(accord) => chatActions.startChat({ accord })}
              />
  );
}
