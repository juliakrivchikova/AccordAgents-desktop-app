import type { ChatParticipantInput } from "./members";
import type { ChatProviderKind } from "./providers";
import type { PluginPlace } from "../pluginMirror";

export type UserSkillScope = "personal" | "repo";

export type UserSkillCapabilityState = "invocable" | "discovery-only" | "unsupported";

export interface ChatSkillMentionVariant {
  providerKind: ChatProviderKind;
  scope: UserSkillScope;
  rootKind: UserSkillScope;
  sourceKey: string;
  frontmatterName: string;
  contentHash: string;
  capabilityState: UserSkillCapabilityState;
}

export interface ChatSkillMention {
  skillId: string;
  displayName: string;
  frontmatterName: string;
  description?: string;
  contentHash: string;
  capabilityState: UserSkillCapabilityState;
  variants: ChatSkillMentionVariant[];
}

export interface UserSkillSummary extends ChatSkillMention {
  providerKinds: ChatProviderKind[];
  scopeKinds: UserSkillScope[];
  statusMessage?: string;
  ambiguous?: boolean;
}

export interface UserSkillSearchRequest {
  conversationId?: string;
  repoPath?: string;
  participants?: ChatParticipantInput[];
  assistantProviderKind?: ChatProviderKind;
  query: string;
  content?: string;
  limit?: number;
}

export interface UserSkillTargetSummary {
  participantIds: string[];
  providerKinds: ChatProviderKind[];
  hasClearTargets: boolean;
}

export interface UserSkillSearchResult {
  target: UserSkillTargetSummary;
  skills: UserSkillSummary[];
}

export interface UserSkillListRequest {
  repoPath?: string;
  query?: string;
  limit?: number;
}

export interface UserSkillDiagnosticsRequest {
  conversationId?: string;
}

export interface UserSkillDiagnosticRoot {
  label: string;
  providerKind: ChatProviderKind;
  scope: UserSkillScope;
  exists: boolean;
  visibleCount: number;
  hiddenInternalCount: number;
  malformedCount: number;
  unsafeSymlinkCount: number;
  lastError?: string;
}

export interface UserSkillDiagnostics {
  roots: UserSkillDiagnosticRoot[];
  visibleCount: number;
  hiddenInternalCount: number;
  malformedCount: number;
  unsafeSymlinkCount: number;
  providerCapabilities: Array<{
    providerKind: ChatProviderKind;
    capabilityState: UserSkillCapabilityState;
    runCondition: string;
    message?: string;
  }>;
  lastScanError?: string;
}

export interface UserSkillListResult {
  skills: UserSkillSummary[];
  diagnostics: UserSkillDiagnostics;
}

export type PluginSourceScope = "personal" | "workspace" | "bundled" | "marketplace";

export type PluginInvocationKind = "skill-mention" | "prompt-insert" | "mcp-passive";

export type PluginProviderStatus = "invocable" | "available" | "needs-setup" | "unsupported" | "malformed";

export interface PluginInstallRecord {
  providerKind: ChatProviderKind;
  key: string;
  enabled: boolean;
  sourceLabel: string;
  scope?: string;
  version?: string;
  installedAt?: string;
  installPath?: string;
}

export interface PluginProviderAvailability {
  providerKind: ChatProviderKind;
  status: PluginProviderStatus;
  capabilityState: UserSkillCapabilityState;
  message?: string;
}

export type PluginInvocationDescriptor =
  | {
      kind: "skill-mention";
      skill: UserSkillSummary;
    }
  | {
      kind: "prompt-insert";
      prompt: string;
    }
  | {
      kind: "mcp-passive";
    };

export interface PluginCatalogItem {
  id: string;
  name: string;
  displayName: string;
  description?: string;
  category?: string;
  iconUrl?: string;
  brandColor?: string;
  providerKind: ChatProviderKind;
  sourceScope: PluginSourceScope;
  sourceLabel: string;
  manifestPath?: string;
  pluginPath?: string;
  installRecords: PluginInstallRecord[];
  installedProviderKinds: ChatProviderKind[];
  invocation: PluginInvocationDescriptor;
  providerAvailability: PluginProviderAvailability[];
  statusMessage?: string;
  /** The CLI's own id, for Install and Remove (shared/pluginMirror.ts). */
  installTarget?: { providerKind: ChatProviderKind; pluginId: string };
  /** Where it stands on each of the User's computers, when she has machines. */
  places?: PluginPlace[];
}

export interface PluginListDiagnostics {
  checkedSources: string[];
  errors: string[];
  updatedAt: string;
}

export interface PluginListRequest {
  conversationId?: string;
  repoPath?: string;
  participants?: ChatParticipantInput[];
  assistantProviderKind?: ChatProviderKind;
  query?: string;
  content?: string;
  limit?: number;
  /** Settings → Plugins: also what the CLIs offer to install. */
  includeAvailable?: boolean;
}

export interface PluginListResult {
  plugins: PluginCatalogItem[];
  diagnostics: PluginListDiagnostics;
}

/** Install from Settings → Plugins: on this computer by its CLI, then on
 *  every machine it set up. `acceptCommandSha256`: the User saw and allowed
 *  the command the marketplace runs to install it. */
export interface PluginInstallRequest {
  providerKind: ChatProviderKind;
  pluginId: string;
  acceptCommandSha256?: string;
}

export interface PluginRemoveRequest {
  providerKind: ChatProviderKind;
  pluginId: string;
}

/** The CLI's answer. `review`: it installs by running this command, which
 *  the User must see before it runs. */
export type PluginChangeResult =
  | { ok: true }
  | { ok: false; message: string; review?: { command: string; sha256: string } };

export type AppSkillSyncStatus = "not-installed" | "synced" | "skipped" | "collision" | "error";

export interface AppSkillSyncHealth {
  status: AppSkillSyncStatus;
  skillCount: number;
  updatedAt?: string;
  message?: string;
}
