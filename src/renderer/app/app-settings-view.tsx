import type { PluginCatalogItem } from "../../shared/types";
import { SettingsView } from "../components/settings/settings-view";
import type { AppState } from "./app-state";
import type { SettingsActions } from "./use-settings-actions";

export function AppSettingsView({ state, settingsActions, onTryPluginInChat, onExpandSidebar, onClose }: {
  state: AppState;
  settingsActions: SettingsActions;
  onTryPluginInChat: (plugin: PluginCatalogItem) => void;
  onExpandSidebar: () => void;
  onClose: () => void;
}): JSX.Element {
  return (
        <SettingsView
          section={state.activeSettingsSection}
          settings={state.settings}
          agents={state.agents}
          updateProvider={settingsActions.updateProvider}
          setAssistantProviderKind={settingsActions.setAssistantProviderKind}
          setNewChatDefaults={settingsActions.setNewChatDefaults}
          setSubagentDefault={settingsActions.setSubagentDefault}
          saveChatSavedPromptConfig={settingsActions.saveChatSavedPromptConfig}
          deleteChatSavedPromptConfig={settingsActions.deleteChatSavedPromptConfig}
          saveCliProviderHost={settingsActions.saveCliProviderHost}
          deleteCliProviderHost={settingsActions.deleteCliProviderHost}
          setRepoFileOpenPreference={settingsActions.setRepoFileOpenPreference}
          setRepoFileExternalOpenPreference={settingsActions.setRepoFileExternalOpenPreference}
          setBetaUpdates={settingsActions.setBetaUpdates}
          setCrashReports={settingsActions.setCrashReports}
          setCliAgentRunTimeoutMs={settingsActions.setCliAgentRunTimeoutMs}
          setChatParticipantRequestMaxDepth={settingsActions.setChatParticipantRequestMaxDepth}
          setChatParticipantRequestPromptMaxChars={settingsActions.setChatParticipantRequestPromptMaxChars}
          setChatAutoWatchWakeLimit={settingsActions.setChatAutoWatchWakeLimit}
          setChatPromptContext={settingsActions.setChatPromptContext}
          saveCloudRunsSettings={settingsActions.saveCloudRunsSettings}
          getAgentEnvironment={settingsActions.getAgentEnvironment}
          saveAgentEnvironmentVariable={settingsActions.saveAgentEnvironmentVariable}
          deleteAgentEnvironmentVariable={settingsActions.deleteAgentEnvironmentVariable}
          refreshAgentEnvironment={settingsActions.refreshAgentEnvironment}
          onTryPluginInChat={onTryPluginInChat}
          sidebarCollapsed={state.sidebarCollapsed}
          onExpandSidebar={onExpandSidebar}
          onClose={onClose}
        />
  );
}
