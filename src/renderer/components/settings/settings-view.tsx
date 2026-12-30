import { type ReactNode, useState } from "react";
import { ArrowLeftIcon, XIcon } from "@phosphor-icons/react";
import type {
  AgentEnvironmentSnapshot,
  AgentHealth,
  AppSettings,
  CliProviderHostUpdate,
  ChatProviderKind,
  NewChatDefaultsUpdate,
  SubagentDefaultUpdate,
  ChatPromptContextSettings,
  ChatSavedPromptConfigUpdate,
  CloudRunsSettingsUpdate,
  DeleteAgentEnvironmentVariableRequest,
  PluginCatalogItem,
  ProviderSettings,
  RepoFileOpenAction,
  SaveAgentEnvironmentVariableRequest
} from "../../../shared/types";
import type { AgentsAfterRestart } from "../../../shared/cutMembers";
import { t, useLocale } from "../../lib/i18n";
import { IconButton } from "../primitives";
import { TopBarPlanUsage } from "../chat/plan-usage/top-bar-plan-usage";
import { TitleRowControls } from "../shell/title-row-controls";
import { GeneralSettingsSection } from "./general-settings-section";
import { AppearanceSettingsSection } from "./appearance-settings-section";
import { SavedPromptsSettingsSection } from "./saved-prompts-settings-section";
import { EnvironmentSettingsSection } from "./environment-settings-section";
import { PluginsSettingsSection } from "./plugins/plugins-settings-section";
import { type MachinePage, MachinesSettingsPage } from "./machines-settings-page";
import { ScriptsSettingsSection } from "./scripts-settings-section";
import { AlertsSettingsSection } from "./alerts-settings-section";
import { MemorySettingsSection } from "./memory-settings-section";

export type SettingsSection = "general" | "appearance" | "machines" | "environment" | "scripts" | "alerts" | "saved-prompts" | "plugins" | "memory";

export function SettingsView(props: {
  section: SettingsSection;
  settings: AppSettings;
  agents: AgentHealth[];
  updateProvider: (provider: ProviderSettings, patch: { enabled?: boolean }) => Promise<void>;
  setAssistantProviderKind: (kind: ChatProviderKind) => Promise<void>;
  setNewChatDefaults: (update: NewChatDefaultsUpdate) => Promise<void>;
  setSubagentDefault: (update: SubagentDefaultUpdate) => Promise<void>;
  saveChatSavedPromptConfig: (update: ChatSavedPromptConfigUpdate) => Promise<void>;
  deleteChatSavedPromptConfig: (id: string) => Promise<void>;
  saveCliProviderHost: (update: CliProviderHostUpdate) => Promise<void>;
  deleteCliProviderHost: (id: string) => Promise<void>;
  setRepoFileOpenPreference: (action: RepoFileOpenAction | null) => Promise<void>;
  setBetaUpdates: (enabled: boolean) => Promise<void>;
  setAgentsAfterRestart: (choice: AgentsAfterRestart) => Promise<void>;
  setCrashReports: (enabled: boolean) => Promise<void>;
  setCliAgentRunTimeoutMs: (timeoutMs: number) => Promise<void>;
  setChatParticipantRequestMaxDepth: (maxDepth: number) => Promise<void>;
  setChatParticipantRequestPromptMaxChars: (maxChars: number) => Promise<void>;
  setChatAutoWatchWakeLimit: (limit: number) => Promise<void>;
  setChatPromptContext: (settings: ChatPromptContextSettings) => Promise<void>;
  saveCloudRunsSettings: (update: CloudRunsSettingsUpdate) => Promise<void>;
  getAgentEnvironment: () => Promise<AgentEnvironmentSnapshot>;
  saveAgentEnvironmentVariable: (request: SaveAgentEnvironmentVariableRequest) => Promise<AgentEnvironmentSnapshot>;
  deleteAgentEnvironmentVariable: (request: DeleteAgentEnvironmentVariableRequest) => Promise<AgentEnvironmentSnapshot>;
  refreshAgentEnvironment: () => Promise<AgentEnvironmentSnapshot>;
  onTryPluginInChat: (plugin: PluginCatalogItem) => void;
  sidebarCollapsed: boolean;
  onExpandSidebar: () => void;
  onClose: () => void;
}): JSX.Element {
  useLocale();
  const [headerAction, setHeaderAction] = useState<ReactNode>();
  // The machine whose page is open; leaving Machines closes it.
  const [machinePage, setMachinePage] = useState<MachinePage>();
  const [pageSection, setPageSection] = useState(props.section);
  if (pageSection !== props.section) {
    setPageSection(props.section);
    setMachinePage(undefined);
  }
  const rawTitle = props.section === "general"
    ? "General"
    : props.section === "appearance"
      ? "Appearance"
    : props.section === "machines"
      ? machinePage?.title ?? "Machines"
    : props.section === "environment"
      ? "Environment"
    : props.section === "scripts"
      ? "Scheduled Tasks"
    : props.section === "alerts"
      ? "Alerts"
      : props.section === "saved-prompts"
        ? "Prompts"
        : props.section === "plugins" ? "Plugins & Skills" : "Memory";
  const title = rawTitle;
  const sectionClass = props.section === "memory" ? "settings-view-roles" : "";
  return (
    <section className={`settings-view ${sectionClass}`}>
      <div className="settings-view-inner">
        <div className="settings-view-head" data-titlebar>
          <div className="settings-view-head-lead">
            {props.sidebarCollapsed && <span className="settings-view-sidebar-toggle"><TitleRowControls sidebarExpanded={false} onToggleSidebar={props.onExpandSidebar} /></span>}
            {machinePage ? (
              <IconButton size="sm" icon={ArrowLeftIcon} label={t("Back to machines")} tooltip={t("Back to machines")}
                data-testid="machines-page-back" onClick={() => setMachinePage(undefined)} />
            ) : null}
            <h1>{title}</h1>
          </div>
          <div className="settings-view-head-actions">
            {(props.section === "plugins" || props.section === "environment") && headerAction}
            <TopBarPlanUsage agents={props.agents} providers={props.settings.providers} />
            <IconButton
              size="sm"
              icon={XIcon}
              label={t("Close settings")}
              tooltip={t("Close settings")}
              onClick={props.onClose}
            />
          </div>
        </div>
        {props.section === "saved-prompts" && (
          <SavedPromptsSettingsSection
            settings={props.settings}
            onSave={props.saveChatSavedPromptConfig}
            onDelete={props.deleteChatSavedPromptConfig}
          />
        )}
        {props.section === "environment" && (
          <EnvironmentSettingsSection
            getAgentEnvironment={props.getAgentEnvironment}
            saveAgentEnvironmentVariable={props.saveAgentEnvironmentVariable}
            deleteAgentEnvironmentVariable={props.deleteAgentEnvironmentVariable}
            refreshAgentEnvironment={props.refreshAgentEnvironment}
            onHeaderActionChange={setHeaderAction}
          />
        )}
        {props.section === "scripts" && <ScriptsSettingsSection />}
        {props.section === "alerts" && <AlertsSettingsSection />}
        {props.section === "memory" && <MemorySettingsSection />}
        {props.section === "plugins" && (
          <PluginsSettingsSection
            repoPath={props.settings.lastRepoPath}
            onTryPluginInChat={props.onTryPluginInChat}
            onHeaderActionChange={setHeaderAction}
          />
        )}
        {props.section === "appearance" && <AppearanceSettingsSection />}
        {props.section === "general" && (
          <GeneralSettingsSection
            providers={props.settings.providers}
            cliProviderHosts={props.settings.cliProviderHosts}
            saveCliProviderHost={props.saveCliProviderHost}
            deleteCliProviderHost={props.deleteCliProviderHost}
            agents={props.agents}
            assistantProviderKind={props.settings.assistantProviderKind}
            newChatDefaults={props.settings.newChatDefaults}
            subagentDefaults={props.settings.subagentDefaults}
            repoFileOpenAction={props.settings.repoFileOpenAction}
            betaUpdates={props.settings.betaUpdates}
            agentsAfterRestart={props.settings.agentsAfterRestart}
            crashReports={props.settings.crashReports}
            cliAgentRunTimeoutMs={props.settings.cliAgentRunTimeoutMs}
            chatParticipantRequestMaxDepth={props.settings.chatParticipantRequestMaxDepth}
            chatParticipantRequestPromptMaxChars={props.settings.chatParticipantRequestPromptMaxChars}
            chatAutoWatchWakeLimit={props.settings.chatAutoWatchWakeLimit}
            chatPromptContext={props.settings.chatPromptContext}
            mobileControl={props.settings.mobileControl}
            updateProvider={props.updateProvider}
            setAssistantProviderKind={props.setAssistantProviderKind}
            setNewChatDefaults={props.setNewChatDefaults}
            setSubagentDefault={props.setSubagentDefault}
            setRepoFileOpenPreference={props.setRepoFileOpenPreference}
            setBetaUpdates={props.setBetaUpdates}
            setAgentsAfterRestart={props.setAgentsAfterRestart}
            setCrashReports={props.setCrashReports}
            setCliAgentRunTimeoutMs={props.setCliAgentRunTimeoutMs}
            setChatParticipantRequestMaxDepth={props.setChatParticipantRequestMaxDepth}
            setChatParticipantRequestPromptMaxChars={props.setChatParticipantRequestPromptMaxChars}
            setChatAutoWatchWakeLimit={props.setChatAutoWatchWakeLimit}
            setChatPromptContext={props.setChatPromptContext}
          />
        )}
        {props.section === "machines" && (
          <MachinesSettingsPage
            settings={props.settings.cloudRuns}
            onAwsDeleted={() => props.saveCloudRunsSettings({ mode: "aws" })}
            page={machinePage}
            onPage={setMachinePage}
          />
        )}
      </div>
    </section>
  );
}
