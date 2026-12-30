import { Fragment, useState } from "react";
import { Switch } from "@/components/ui/switch";

import type {
  AgentHealth,
  ChatProviderKind,
  NewChatDefaults,
  NewChatDefaultsUpdate,
  SubagentDefaultUpdate,
  SubagentProviderEntry,
  CliProviderHost,
  CliProviderHostUpdate,
  ChatPromptContextSettings,
  MobileControlSettings,
  ProviderKind,
  ProviderSettings,
  RepoFileOpenAction
} from "../../../shared/types";
import type { AgentsAfterRestart } from "../../../shared/cutMembers";
import { AgentsAfterRestartRow } from "./agents-after-restart-row";
import { BetaUpdatesRow } from "./beta-updates-row";
import { LanguageSettingsRow } from "./language-settings-row";
import { t, useLocale, type AppText, appSentence, tMessage } from "../../lib/i18n";
import { SpeechToTextRow } from "./speech-to-text-row";
import { SemanticSearchRow } from "./semantic-search-row";
import { BrowserSettingsCard } from "./browser-settings-card";
import { ClaudeChromeRow } from "./claude-chrome-row";
import { ClaudeProgressRow } from "./claude-progress-row";
import { DevicePairingSection } from "./device-pairing-section";
import { HubServerSection } from "./hub-server-section";
import { MachinesSection } from "./machines-section";
import { deriveAgentReadiness, readinessForParticipant } from "../../../shared/cliReadiness";
import { FileOpenDropdown } from "./file-open-dropdown";
import { ProviderHostEditorDialog, ProviderHostRows, type ProviderHostEditorState } from "./provider-hosts-section";
import {
  AUTO_WATCH_WAKE_LIMIT_HELP,
  AutoWatchWakeLimitControl,
  CliAgentRunTimeoutControl,
  PARTICIPANT_REQUEST_DEPTH_HELP,
  PARTICIPANT_REQUEST_PROMPT_MAX_HELP,
  ParticipantRequestDepthControl,
  ParticipantRequestPromptMaxControl,
  PromptContextControl
} from "./general-settings-controls";
import { NewChatDefaultsRows, providerDisplayLabel } from "./new-chat-defaults-rows";
import { SUBAGENT_DEFAULTS_DESCRIPTION, SubagentDefaultsRows } from "./subagent-defaults-rows";
import { Card } from "./aws-row";

const SHOW_MACHINES_SETTINGS = false;

const CLI_ICON_URLS: Partial<Record<ProviderKind, string>> = {
  "codex-cli": new URL("../../assets/codex-cli.svg", import.meta.url).href,
  "claude-code": new URL("../../assets/claude-avatar.png", import.meta.url).href,
  "gemini-cli": new URL("../../assets/antigravity-logo.png", import.meta.url).href,
  "grok-cli": new URL("../../assets/grok-logo.png", import.meta.url).href
};


export function GeneralSettingsSection(props: {
  providers: ProviderSettings[];
  cliProviderHosts: CliProviderHost[];
  saveCliProviderHost: (update: CliProviderHostUpdate) => Promise<void>;
  deleteCliProviderHost: (id: string) => Promise<void>;
  agents: AgentHealth[];
  assistantProviderKind?: ChatProviderKind;
  newChatDefaults?: NewChatDefaults;
  subagentDefaults?: SubagentProviderEntry[];
  repoFileOpenAction?: RepoFileOpenAction;
  betaUpdates: boolean;
  agentsAfterRestart: AgentsAfterRestart;
  crashReports: boolean;
  cliAgentRunTimeoutMs: number;
  chatParticipantRequestMaxDepth: number;
  chatParticipantRequestPromptMaxChars: number;
  chatAutoWatchWakeLimit: number;
  chatPromptContext: ChatPromptContextSettings;
  mobileControl?: MobileControlSettings;
  updateProvider: (provider: ProviderSettings, patch: { enabled?: boolean }) => Promise<void>;
  setAssistantProviderKind: (kind: ChatProviderKind) => Promise<void>;
  setNewChatDefaults: (update: NewChatDefaultsUpdate) => Promise<void>;
  setSubagentDefault: (update: SubagentDefaultUpdate) => Promise<void>;
  setRepoFileOpenPreference: (action: RepoFileOpenAction | null) => Promise<void>;
  setBetaUpdates: (enabled: boolean) => Promise<void>;
  setAgentsAfterRestart: (choice: AgentsAfterRestart) => Promise<void>;
  setCrashReports: (enabled: boolean) => Promise<void>;
  setCliAgentRunTimeoutMs: (timeoutMs: number) => Promise<void>;
  setChatParticipantRequestMaxDepth: (maxDepth: number) => Promise<void>;
  setChatParticipantRequestPromptMaxChars: (maxChars: number) => Promise<void>;
  setChatAutoWatchWakeLimit: (limit: number) => Promise<void>;
  setChatPromptContext: (settings: ChatPromptContextSettings) => Promise<void>;
}): JSX.Element {
  useLocale();
  const [hostEditor, setHostEditor] = useState<ProviderHostEditorState | undefined>();
  const readyCount = props.providers.filter(
    (provider) => deriveAgentReadiness(
      props.agents.find((agent) => agent.kind === provider.kind),
      provider.enabled
    ) === "ready"
  ).length + props.cliProviderHosts.filter(
    (host) => readinessForParticipant({ kind: host.cli, host }, props.agents, props.providers) === "ready"
  ).length;
  const totalCount = props.providers.length + props.cliProviderHosts.length;
  return (
    <>
      <section className="gen-section">
        <div className="gen-section-head">
          <h2 className="gen-section-title">{t("Local CLI setup")}</h2>
          <span className="gen-section-meta">{t(appSentence(`${readyCount} of ${totalCount} ready`))}</span>
        </div>
        <div className="gen-card">
          <ProviderHostEditorDialog
            editor={hostEditor}
            hosts={props.cliProviderHosts}
            onSave={props.saveCliProviderHost}
            onDelete={props.deleteCliProviderHost}
            onClose={() => setHostEditor(undefined)}
          />
          {props.providers.map((provider, index) => {
            const health = props.agents.find((agent) => agent.kind === provider.kind);
            const iconUrl = CLI_ICON_URLS[provider.kind];
            const displayLabel = providerDisplayLabel(provider);
            return (
              <Fragment key={provider.kind}>
                {index > 0 && <div className="gen-card-divider" />}
                <div className="gen-cli-row" data-provider-kind={provider.kind}>
                  <span className={`gen-cli-icon gen-cli-icon-${provider.kind}${provider.kind === "claude-code" ? " gen-cli-icon-full" : ""}`}>
                    {iconUrl ? <img src={iconUrl} alt="" /> : null}
                  </span>
                  <div className="gen-cli-text">
                    <div className="gen-cli-name">{displayLabel}</div>
                    <div className="gen-cli-sub">{healthLine(provider.enabled, health)}</div>
                  </div>
                  <Switch
                    data-testid={`provider-toggle-${provider.kind}`}
                    checked={provider.enabled}
                    onChange={(event) => void props.updateProvider(provider, { enabled: event.target.checked })}
                  />
                </div>
              </Fragment>
            );
          })}
          <ProviderHostRows
            hosts={props.cliProviderHosts}
            agents={props.agents}
            providers={props.providers}
            onAdd={() => setHostEditor({ type: "create" })}
            onEdit={(host) => setHostEditor({ type: "edit", host })}
          />
          <ClaudeChromeRow />
          <ClaudeProgressRow />
        </div>
      </section>

      <section className="gen-section" data-testid="new-chats-section">
        <h2 className="gen-section-title gen-section-title-solo">{t("New chats")}</h2>
        <div className="gen-card">
          <NewChatDefaultsRows
            providers={props.providers}
            agents={props.agents}
            assistantProviderKind={props.assistantProviderKind}
            newChatDefaults={props.newChatDefaults}
            setAssistantProviderKind={props.setAssistantProviderKind}
            setNewChatDefaults={props.setNewChatDefaults}
          />
        </div>
      </section>

      <section className="gen-section" data-testid="agents-defaults-section">
        <h2 className="gen-section-title">{t("Agents")}</h2>
        <p className="gen-section-desc">{t(SUBAGENT_DEFAULTS_DESCRIPTION)}</p>
        <div className="gen-card">
          <SubagentDefaultsRows
            providers={props.providers}
            agents={props.agents}
            subagentDefaults={props.subagentDefaults}
            homeMachineId={props.newChatDefaults?.homeMachineId}
            setSubagentDefault={props.setSubagentDefault}
          />
        </div>
      </section>

      <Card title={t("General")}>
        <LanguageSettingsRow />
        <div className="gen-row">
          <div className="gen-row-text">
            <div className="gen-row-title">{t("Default file open destination")}</div>
            <div className="gen-row-desc">
              {t("Where files open when you click them in chat or the side panel. With the side panel, files inside and outside the workspace open there and can be edited the same way; other apps ask first for links outside the workspace.")}
            </div>
          </div>
          <FileOpenDropdown action={props.repoFileOpenAction ?? null} ariaLabel={t("Default file open destination")} onChange={props.setRepoFileOpenPreference} />
        </div>
        <SpeechToTextRow />
        <SemanticSearchRow />
        <AgentsAfterRestartRow choice={props.agentsAfterRestart} onChange={props.setAgentsAfterRestart} />
        <BetaUpdatesRow enabled={props.betaUpdates} onChange={props.setBetaUpdates} />
        <div className="gen-card-divider" />
        <div className="gen-row">
          <div className="gen-row-text">
            <div className="gen-row-title">{t("Crash and usage reports")}</div>
            <div className="gen-row-desc">
              {t("Send error reports (the error, what the app did just before it, the app version and your operating system; when the window crashes or the system closes it, also its exit code, how much memory it used, which screen was open, whether it was visible and how long it had stopped responding) and usage statistics to Sentry: active installs, operating system and language, which supported CLIs are set up, which first steps you have reached (like your first chat), which features you use (like roles and documents), how many members and roles you have, and which model providers you connect. Each record carries a random ID kept on this computer, so records of one installation can be tied together. Usage statistics never include your messages, code, file names or keys; in error reports, file paths, links and secrets are masked and error text is cut to 300 characters. Turning on applies on next restart.")}
            </div>
          </div>
          <Switch
            data-testid="crash-reports-toggle"
            checked={props.crashReports}
            onChange={(event) => void props.setCrashReports(event.target.checked)}
          />
        </div>
        <div className="gen-card-divider" />
        <div className="gen-row">
          <div className="gen-row-text">
            <div className="gen-row-title">{t("Run timeout")}</div>
            <div className="gen-row-desc">{t("Automatically stop an agent run after this many hours.")}</div>
          </div>
          <CliAgentRunTimeoutControl timeoutMs={props.cliAgentRunTimeoutMs} onChange={props.setCliAgentRunTimeoutMs} />
        </div>
        <div className="gen-card-divider" />
        <div className="gen-row">
          <div className="gen-row-text">
            <div className="gen-row-title">{t("Prompt context")}</div>
            <div className="gen-row-desc">
              {t("Automatically include unseen chat messages when an agent starts. Set Thread and Timeline to Off or 0 to send only the message that started the run.")}
            </div>
          </div>
          <PromptContextControl settings={props.chatPromptContext} onChange={props.setChatPromptContext} />
        </div>
        <div className="gen-card-divider" />
        <div className="gen-row">
          <div className="gen-row-text">
            <div className="gen-row-title" title={t(AUTO_WATCH_WAKE_LIMIT_HELP)}>{t("Auto-watch run limit")}</div>
            <div className="gen-row-desc">
              {t(AUTO_WATCH_WAKE_LIMIT_HELP)}
            </div>
          </div>
          <AutoWatchWakeLimitControl
            limit={props.chatAutoWatchWakeLimit}
            onChange={props.setChatAutoWatchWakeLimit}
          />
        </div>
        <div className="gen-card-divider" />
        <div className="gen-row">
          <div className="gen-row-text">
            <div className="gen-row-title" title={t(PARTICIPANT_REQUEST_DEPTH_HELP)}>{t("Member request depth")}</div>
            <div className="gen-row-desc">
              {t(PARTICIPANT_REQUEST_DEPTH_HELP)} {t("Use 1 to prevent requested members from asking others.")}
            </div>
          </div>
          <ParticipantRequestDepthControl
            maxDepth={props.chatParticipantRequestMaxDepth}
            onChange={props.setChatParticipantRequestMaxDepth}
          />
        </div>
        <div className="gen-card-divider" />
        <div className="gen-row">
          <div className="gen-row-text">
            <div className="gen-row-title" title={t(PARTICIPANT_REQUEST_PROMPT_MAX_HELP)}>{t("Member request prompt limit")}</div>
            <div className="gen-row-desc">
              {t(PARTICIPANT_REQUEST_PROMPT_MAX_HELP)}
            </div>
          </div>
          <ParticipantRequestPromptMaxControl
            maxChars={props.chatParticipantRequestPromptMaxChars}
            onChange={props.setChatParticipantRequestPromptMaxChars}
          />
        </div>
      </Card>

      <BrowserSettingsCard />

      <HubServerSection />

      <DevicePairingSection mobileControl={props.mobileControl} />

      {SHOW_MACHINES_SETTINGS && <MachinesSection />}
    </>
  );
}


function healthLine(enabled: boolean, health: AgentHealth | undefined): string {
  const readiness = deriveAgentReadiness(health, enabled);
  const status: AppText = readiness === "not-detected"
    ? "Not detected"
    : readiness === "failed-to-run"
      ? "Failed to run"
      : readiness === "sign-in-required"
        ? "Sign-in required"
        : readiness === "could-not-verify"
          ? "Could not verify"
          : readiness === "disabled"
            ? "Disabled"
            : readiness === "checking"
              ? "Checking"
              : "Ready";
  const syncIssue = appSkillSyncIssueLine(health?.appSkillSync);
  return [
    t(status),
    readiness === "ready" ? health?.version : undefined,
    health?.checking && readiness !== "checking" ? t("Checking") : undefined,
    syncIssue ? tMessage(syncIssue) : undefined
  ].filter(Boolean).join(" · ");
}

function appSkillSyncIssueLine(sync: AgentHealth["appSkillSync"]): string | undefined {
  if (!sync || sync.status === "not-installed" || sync.status === "synced" || sync.status === "skipped") {
    return undefined;
  }
  if (sync.status === "collision") {
    return sync.message ?? "App skill collision";
  }
  return sync.message ?? "App skill sync failed";
}
