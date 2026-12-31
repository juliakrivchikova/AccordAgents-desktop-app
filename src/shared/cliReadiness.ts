import type {
  AgentHealth,
  AgentReadinessState,
  ChatProviderKind,
  CliProviderHost,
  CliSignInKind,
  CliSignInStatus,
  ProviderSettings
} from "./types";
import { CHAT_PROVIDER_PREFERENCE } from "./chatProviders";
import { type AppText, appSentence } from "./i18n/appText";

export const CLI_READINESS_STALE_MS = 30_000;

/** The platforms whose terminal Open Terminal opens: macOS's Terminal, and
 *  PowerShell on Windows. */
const CLI_TERMINAL_PLATFORMS = ["darwin", "win32"] as const;

export type CliTerminalPlatform = typeof CLI_TERMINAL_PLATFORMS[number];

export function isCliTerminalPlatform(platform: string | undefined): platform is CliTerminalPlatform {
  return CLI_TERMINAL_PLATFORMS.some((supported) => supported === platform);
}

export interface CliProviderSetupMetadata {
  kind: ChatProviderKind;
  label: string;
  executable: string;
  versionArgs: string[];
  loginCommand: string;
  guideUrl: string;
  installCommandByPlatform: Partial<Record<CliTerminalPlatform, string>>;
  probeStrategy: "codex-login-status" | "claude-auth-status" | "antigravity-models" | "grok-models";
}

export const CLI_PROVIDER_DISPLAY_ORDER: ChatProviderKind[] = [
  "gemini-cli",
  "claude-code",
  "codex-cli",
  "grok-cli"
];

export const CLI_PROVIDER_SETUP: Record<ChatProviderKind, CliProviderSetupMetadata> = {
  "gemini-cli": {
    kind: "gemini-cli",
    label: "Antigravity",
    executable: "agy",
    versionArgs: ["--version"],
    loginCommand: "agy",
    guideUrl: "https://antigravity.google/docs/cli-install",
    installCommandByPlatform: {
      darwin: "curl -fsSL https://antigravity.google/cli/install.sh | bash"
    },
    probeStrategy: "antigravity-models"
  },
  "claude-code": {
    kind: "claude-code",
    label: "Claude Code",
    executable: "claude",
    versionArgs: ["--version"],
    loginCommand: "claude auth login",
    guideUrl: "https://docs.anthropic.com/en/docs/claude-code/getting-started",
    installCommandByPlatform: {
      darwin: "npm install -g @anthropic-ai/claude-code",
      win32: "npm install -g @anthropic-ai/claude-code"
    },
    probeStrategy: "claude-auth-status"
  },
  "codex-cli": {
    kind: "codex-cli",
    label: "Codex",
    executable: "codex",
    versionArgs: ["--version"],
    loginCommand: "codex login",
    guideUrl: "https://github.com/openai/codex/blob/main/README.md",
    installCommandByPlatform: {
      darwin: "curl -fsSL https://chatgpt.com/codex/install.sh | sh",
      win32: "npm install -g @openai/codex"
    },
    probeStrategy: "codex-login-status"
  },
  "grok-cli": {
    kind: "grok-cli",
    label: "Grok",
    executable: "grok",
    versionArgs: ["--version"],
    loginCommand: "grok login",
    guideUrl: "https://docs.x.ai/build/overview",
    installCommandByPlatform: {
      darwin: "curl -fsSL https://x.ai/cli/install.sh | bash",
      win32: "irm https://x.ai/cli/install.ps1 | iex"
    },
    probeStrategy: "grok-models"
  }
};

/** The CLIs whose own sign-in the app can start: Claude Code and Codex.
 *  Antigravity has no sign-in command and is signed in from its app. */
export function isCliSignInKind(kind: unknown): kind is CliSignInKind {
  return kind === "claude-code" || kind === "codex-cli";
}

export function isCliSignInRunning(status: CliSignInStatus | undefined): boolean {
  return status === "starting" || status === "waiting" || status === "checking-code";
}

export function cliProviderMetadata(kind: ChatProviderKind): CliProviderSetupMetadata {
  return CLI_PROVIDER_SETUP[kind];
}

export function providerEnabled(
  providers: Array<Pick<ProviderSettings, "kind" | "enabled">>,
  kind: ChatProviderKind
): boolean {
  return providers.find((provider) => provider.kind === kind)?.enabled !== false;
}

export function deriveAgentReadiness(health: AgentHealth | undefined, enabled = true): AgentReadinessState {
  if (!enabled) {
    return "disabled";
  }
  if (!health) {
    return "checking";
  }

  const hasNormalizedFacts = Boolean(health.detection || health.runnable || health.authentication);
  if (health.checking && !health.detection && !health.runnable && !health.authentication) {
    return "checking";
  }
  if (!hasNormalizedFacts) {
    return health.installed ? "ready" : "not-detected";
  }
  if (health.detection === "unknown") {
    return "could-not-verify";
  }
  if (health.detection === "not-detected") {
    return "not-detected";
  }
  if (health.runnable === "failed") {
    return "failed-to-run";
  }
  if (health.runnable !== "ready") {
    return "could-not-verify";
  }
  if (health.authentication === "required") {
    return "sign-in-required";
  }
  if (health.authentication === "ready") {
    return "ready";
  }
  return "could-not-verify";
}

export function readinessForProvider(
  kind: ChatProviderKind,
  agents: AgentHealth[],
  providers: Array<Pick<ProviderSettings, "kind" | "enabled">>
): AgentReadinessState {
  return deriveAgentReadiness(
    agents.find((agent) => agent.kind === kind),
    providerEnabled(providers, kind)
  );
}

/** Readiness for one member. A member bound to an added provider brings its own
 *  credential (the provider's API key, checked when it runs), and the CLI itself
 *  reports it as signed in with that key in its environment, so the CLI's own
 *  sign-in does not count, whatever its check said; a provider without a key is
 *  the equivalent of "sign-in required". */
export function readinessForParticipant(
  participant: { kind: ChatProviderKind; host?: Pick<CliProviderHost, "cli" | "hasApiKey"> },
  agents: AgentHealth[],
  providers: Array<Pick<ProviderSettings, "kind" | "enabled">>
): AgentReadinessState {
  const host = participant.host && participant.host.cli === participant.kind ? participant.host : undefined;
  if (!host) {
    return readinessForProvider(participant.kind, agents, providers);
  }
  const health = agents.find((agent) => agent.kind === participant.kind);
  const state = deriveAgentReadiness(
    health?.authentication ? { ...health, authentication: "ready" } : health,
    providerEnabled(providers, participant.kind)
  );
  return state === "ready" && !host.hasApiKey ? "sign-in-required" : state;
}

export function readyProviderKinds(
  agents: AgentHealth[],
  providers: Array<Pick<ProviderSettings, "kind" | "enabled">>
): ChatProviderKind[] {
  return CLI_PROVIDER_DISPLAY_ORDER.filter((kind) => readinessForProvider(kind, agents, providers) === "ready");
}

export function preferredReadyAssistantProviderKind(
  agents: AgentHealth[],
  providers: Array<Pick<ProviderSettings, "kind" | "enabled">>
): ChatProviderKind | undefined {
  return CHAT_PROVIDER_PREFERENCE.find((kind) => readinessForProvider(kind, agents, providers) === "ready");
}

/** The CLI a new chat's Assistant runs on: the one saved in Settings when it
 *  is ready, otherwise a ready one. A saved CLI that is signed out or turned
 *  off does not stop a chat while another is ready, and the saved choice
 *  stays as it is (the User, 2026-11-07). */
export function resolveAssistantProviderKind(options: {
  agents: AgentHealth[];
  providers: Array<Pick<ProviderSettings, "kind" | "enabled">>;
  explicitKind?: ChatProviderKind;
}): ChatProviderKind | undefined {
  if (options.explicitKind && readinessForProvider(options.explicitKind, options.agents, options.providers) === "ready") {
    return options.explicitKind;
  }
  return preferredReadyAssistantProviderKind(options.agents, options.providers);
}

/** Why no chat can start: no CLI is ready, nor an added provider with its key.
 *  The same words on the computer and the phone. */
export const NO_READY_CLI_MESSAGE = "Set up and sign in to at least one CLI provider to start a chat.";

const SUBSTITUTE_REASON: Record<Exclude<AgentReadinessState, "ready">, string> = {
  disabled: "is turned off",
  "sign-in-required": "needs sign-in",
  "not-detected": "is not installed",
  "failed-to-run": "is not ready",
  "could-not-verify": "is not ready",
  checking: "is not ready"
};

/** The line a new chat shows when its main session runs on another CLI than the
 *  saved one; nothing when they are the same. Worded for the computer and the
 *  phone alike, so it names no screen. */
export function assistantSubstituteNote(options: {
  agents: AgentHealth[];
  providers: Array<Pick<ProviderSettings, "kind" | "enabled">>;
  explicitKind?: ChatProviderKind;
  /** Who takes the CLI when it is named ("The Assistant"); a new chat's main
   *  session is named by nothing: the CLI runs the chat. */
  subject?: string;
  /** The added provider the chat runs on when no CLI is ready, by name: it
   *  spends the User's own key, so New chat says so. */
  addedProvider?: string;
}): AppText | undefined {
  const saved = options.explicitKind;
  const usedKind = resolveAssistantProviderKind(options);
  const used = usedKind ? CLI_PROVIDER_SETUP[usedKind].label : options.addedProvider;
  if (!saved || !used || usedKind === saved) {
    return undefined;
  }
  const state = readinessForProvider(saved, options.agents, options.providers);
  const why = state === "ready" ? "is not ready" : SUBSTITUTE_REASON[state];
  return appSentence(options.subject
    ? `${options.subject} uses ${used} in this chat: ${CLI_PROVIDER_SETUP[saved].label}, your saved choice, ${why}.`
    : `${used} runs this chat: ${CLI_PROVIDER_SETUP[saved].label}, your saved choice, ${why}.`);
}

export function isAgentSnapshotStale(agents: AgentHealth[], now = Date.now()): boolean {
  if (agents.length === 0) {
    return true;
  }
  return agents.some((agent) => {
    const checkedAt = agent.lastCheckedAt ? Date.parse(agent.lastCheckedAt) : NaN;
    return !Number.isFinite(checkedAt) || now - checkedAt >= CLI_READINESS_STALE_MS;
  });
}

export function agentReadinessReason(state: AgentReadinessState, label: string): AppText | undefined {
  switch (state) {
    case "disabled":
      return appSentence(`${label} is disabled. Enable it in Settings.`);
    case "not-detected":
      return appSentence(`${label} was not detected. Set it up to continue.`);
    case "failed-to-run":
      return appSentence(`${label} was detected but failed to run.`);
    case "sign-in-required":
      return appSentence(`${label} requires sign-in.`);
    case "could-not-verify":
      return appSentence(`${label} readiness could not be verified.`);
    case "checking":
      return appSentence(`${label} readiness is being checked.`);
    case "ready":
    default:
      return undefined;
  }
}
