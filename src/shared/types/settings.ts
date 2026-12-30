import type { AppLanguage } from "../language";
import type { SubagentProviderEntry } from "./subagentProviders";
import type { MobileControlSettings } from "../mobilePairing";
import type { CustomAvatarSummary } from "../avatarStudio";
import type { CloudRunsSettings } from "./cloudRuns";
import type { RepoFileOpenAction } from "./files";
import type { ChatReasoningEffort } from "./members";
import type { ChatProviderKind, CliProviderHost, ProviderSettings } from "./providers";
import type { ChatBehaviorRuleConfig, ChatParticipantConfig, ChatRoleConfig, ChatSavedPromptConfig } from "./roles";

export type ChatPromptContextMode = "off" | "all_unseen" | "latest_unseen";

export interface ChatPromptContextScopeSettings {
  mode: ChatPromptContextMode;
  limit?: number;
}

export interface ChatPromptContextSettings {
  thread: ChatPromptContextScopeSettings;
  timeline: ChatPromptContextScopeSettings;
}

export interface AppSettings {
  language?: AppLanguage;
  roundLimitDefault: number;
  betaUpdates: boolean;
  /** Settings → General → Agents after a restart. */
  agentsAfterRestart: import("../cutMembers").AgentsAfterRestart;
  /** Error, crash and usage reports to the app's Sentry project; on unless
   *  the User turned them off. */
  crashReports: boolean;
  /** The notice that reports are sent and can be turned off is to be shown:
   *  once per installation, until it is closed or the choice is made. */
  crashReportsNotice: boolean;
  /** Members on Claude say what they are doing after a minute without a
   *  word (shared/claudeSilentTurnReminder.ts); on unless turned off. */
  claudeSilentTurnReminderEveryMinute: boolean;
  cliAgentRunTimeoutMs: number;
  chatParticipantRequestMaxDepth: number;
  chatParticipantRequestPromptMaxChars: number;
  chatAutoWatchWakeLimit: number;
  chatPromptContext: ChatPromptContextSettings;
  cloudRuns: CloudRunsSettings;
  mobileControl: MobileControlSettings;
  providers: ProviderSettings[];
  cliProviderHosts: CliProviderHost[];
  chatRoleConfigs: ChatRoleConfig[];
  chatBehaviorRules: ChatBehaviorRuleConfig[];
  chatSavedPrompts: ChatSavedPromptConfig[];
  chatParticipantConfigs: ChatParticipantConfig[];
  chatCustomAvatars: CustomAvatarSummary[];
  chatParticipantSeedState?: ChatParticipantSeedState;
  /** The CLI a new chat runs on (Settings → General → New chats). */
  assistantProviderKind?: ChatProviderKind;
  /** How a new chat starts besides its CLI (src/shared/newChatDefaults.ts). */
  newChatDefaults?: NewChatDefaults;
  /** Each CLI's model and effort for the agents a chat gives tasks to
   *  (Settings → General → Agents, src/shared/subagentProviders.ts); a CLI
   *  with nothing set runs on its own. */
  subagentDefaults?: SubagentProviderEntry[];
  lastSuccessfulChatProviderKind?: ChatProviderKind;
  lastRepoPath?: string;
  repoFileOpenAction?: RepoFileOpenAction;
}

export interface NewChatDefaults {
  /** The CLI the model, effort and mode were chosen for: they apply only
   *  while a new chat runs on that CLI's own sign-in. */
  kind?: ChatProviderKind;
  /** None: the model the CLI runs by default. */
  model?: string;
  /** None: the CLI's own effort. */
  reasoningEffort?: ChatReasoningEffort;
  /** The CLI's mode by its own id (chatAccessModes.ts); none: the mode the
   *  User's own config starts the CLI in where it runs. */
  access?: string;
  /** The machine a new chat runs on; none: this computer. */
  homeMachineId?: string;
  /** Compaction without a card (the agent's own request to compact its
   *  context). Off: it asks first. */
  compactWithoutAsking: boolean;
  /** Managing scheduled tasks without a card (creating, changing, switching on or off, deleting). Off (none): it asks first. */
  scheduleWithoutAsking?: true;
  /** A member saves a new variable into Settings → Environment
   *  (app_environment_save) without a card, in every chat while it is on,
   *  only in a mode that runs commands without asking (the User,
   *  2026-12-02). Replacing a variable, a deleted one, and a name that
   *  changes how programs start or which account they use always ask. Off
   *  (none): every save asks first. */
  saveEnvironmentWithoutAsking?: true;
  /** Every member of a chat, not only its main session, starts an Accord
   *  (app_chat_start_accord), in every chat while it is on (the User,
   *  2026-11-26). Off (none): only the main session does. */
  accordFromAnySession?: true;
}

/** A change from Settings: a value, `null` to go back to the CLI's own, or
 *  absent to keep it. Model, effort and mode name the CLI (`kind`) they are
 *  for. */
export interface NewChatDefaultsUpdate {
  kind?: ChatProviderKind;
  model?: string | null;
  reasoningEffort?: ChatReasoningEffort | null;
  access?: string | null;
  homeMachineId?: string | null;
  compactWithoutAsking?: boolean;
  scheduleWithoutAsking?: boolean;
  saveEnvironmentWithoutAsking?: boolean;
  accordFromAnySession?: boolean;
}

/** How a chat with a main session is shown (shared/mainSession.ts): "classic"
 *  is the timeline with avatars where every member's reply is on it;
 *  "sessions" shows only the main session on the timeline and each member's
 *  session in the right panel. A view only: the chat works the same in both.
 *  A chat made before the main session existed is always "classic". */
export type ChatViewMode = "classic" | "sessions";

export interface ChatParticipantSeedRecord {
  participantConfigId: string;
  updatedAt: string;
}

export interface ChatParticipantSeedState {
  seededProviders?: Partial<Record<ChatProviderKind, ChatParticipantSeedRecord>>;
  deletedSeedProviders?: Partial<Record<ChatProviderKind, ChatParticipantSeedRecord>>;
}

/** Claude in Chrome as this computer's Claude Code has it ("Enabled by
 *  default" in its `/chrome` dialog). */
export interface ClaudeChromeSetting {
  enabledByDefault: boolean;
  /** CLAUDE_CODE_ENABLE_CFC in the environment decides it instead, as in the
   *  CLI itself. */
  environmentDecides?: boolean;
}
