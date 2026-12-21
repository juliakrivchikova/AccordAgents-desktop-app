import { PORTABLE_AGENT_SETUP_VERSION } from "./constants";

export interface PortableAgentSetupInvocation {
  fingerprint: string;
  codexConfigOverrides?: string[];
  claudeMcpServers?: Record<string, unknown>;
  advisories?: string[];
}

export interface PortableAgentSetupManifestLink {
  source: string;
  root: "codex" | "agents" | "claude" | "gemini";
  target: string;
}

export interface PortableAgentSetupManifest {
  version: typeof PORTABLE_AGENT_SETUP_VERSION;
  fingerprint: string;
  sourceFingerprint: string;
  fileCount: number;
  totalBytes: number;
  links: PortableAgentSetupManifestLink[];
}

export interface PortableAgentSetupBundle extends PortableAgentSetupInvocation {
  localPath: string;
  manifest: PortableAgentSetupManifest;
  cleanup(): Promise<void>;
}

export interface PortableAgentSetupBuildOptions {
  homeDir?: string;
  codexHomeDir?: string;
  claudeConfigDir?: string;
  geminiConfigDir?: string;
  tempDir?: string;
  signal?: AbortSignal;
  sourceFingerprint?: string;
  preparedInvocation?: PortableAgentSetupPreparedInvocation;
}

export interface PortableAgentSetupRoots {
  homeDir: string;
  codexHomeDir: string;
  claudeConfigDir: string;
  geminiConfigDir: string;
  agentsHomeDir: string;
}

export interface PortableCopyBudget {
  fileCount: number;
  totalBytes: number;
  signal?: AbortSignal;
}

export interface PortableAgentSetupPreparedInvocation {
  codexConfigOverrides?: string[];
  claudeMcpServers?: Record<string, unknown>;
  advisories?: string[];
}
