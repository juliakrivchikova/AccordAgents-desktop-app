import type {
  ChatAgentMode,
  ChatAgentPermissions,
  ChatParticipantConfig,
  ChatProviderKind,
  ChatReasoningEffort
} from "../../../shared/types";
import type { AppText } from "../../lib/i18n";

export interface ChatParticipantDraft {
  participantConfigId?: string;
  handle: string;
  roleConfigId: string;
  behaviorRuleIds: string[];
  kind: ChatProviderKind;
  model?: string;
  reasoningEffort?: ChatReasoningEffort;
  avatarId?: string;
  /** Added provider the member runs through; must run through `kind`. */
  hostId?: string;
  agentMode: ChatAgentMode;
  permissions: ChatAgentPermissions;
  remoteExecution?: ChatParticipantConfig["remoteExecution"];
  /** Machine that hosts this member (machines transport); undefined = this computer. */
  homeMachineId?: string;
  cloudRun?: ChatParticipantConfig["cloudRun"];
  skipToolchainPreflight: boolean;
  autoWatch: boolean;
}

export type ChatParticipantRuntimeOverride = Partial<Pick<
  ChatParticipantDraft,
  "model" | "reasoningEffort" | "agentMode" | "permissions" | "remoteExecution" | "cloudRun" | "homeMachineId" | "skipToolchainPreflight" | "autoWatch"
>>;

export interface AddableSavedParticipantConfig {
  config: ChatParticipantConfig;
  invalidReason?: AppText;
  /** What keeps the member from being added wherever it runs (its role, rules or handle). */
  configReason?: AppText;
  /** What keeps it from running on this computer: its CLI here is not ready. */
  localCliReason?: AppText;
}
