import { useState } from "react";
import { act, type ReactTestInstance } from "react-test-renderer";
import type { AgentHealth, AppSettings, ChatParticipantConfig, ChatSkillMention, ProviderModelCatalog, RepoFileMention } from "../../../shared/types";
import { defaultChatAgentPermissions } from "../../../shared/agentPermissions";
import { resetMemberModelCatalogs } from "./chat-member-model-name";
import type { ChatParticipantRuntimeOverride } from "./chat-participant-drafts";
import { NewChatScreen } from "./new-chat-screen";
import type { DraftPluginMention } from "./chat-composer-draft-utils";
import type { PendingChatImage } from "./use-chat-composer-images";
import { EMPTY_MOBILE_CONTROL_SETTINGS } from "../../../shared/mobilePairing";

export const SETTINGS: AppSettings = {
  roundLimitDefault: 2,
  betaUpdates: false, agentsAfterRestart: "ask",
  crashReports: true,
  crashReportsNotice: false,
  cliAgentRunTimeoutMs: 86_400_000,
  chatParticipantRequestMaxDepth: 2,
  chatParticipantRequestPromptMaxChars: 50_000,
  chatAutoWatchWakeLimit: 3,
  chatPromptContext: { thread: { mode: "off" }, timeline: { mode: "off" } },
  mobileControl: EMPTY_MOBILE_CONTROL_SETTINGS,
  cloudRuns: {
    enabled: false,
    mode: "ssh",
    worker: {},
    hasAwsCredentials: false,
    awsInstanceType: "t3.small",
    awsRootVolumeSizeGb: 8,
    maxRuntimeMs: 86_400_000,
    pollIntervalMs: 2_500
  },
  providers: [
    { kind: "gemini-cli", label: "Antigravity", enabled: true },
    { kind: "claude-code", label: "Claude Code", enabled: true },
    { kind: "codex-cli", label: "Codex", enabled: true }
  ],
  chatRoleConfigs: [{
    id: "main-session",
    label: "Main session",
    instructions: "Work on the user's requests.",
    version: 1,
    appToolCapabilities: [],
    builtIn: true,
    updatedAt: "2026-11-20T00:00:00.000Z"
  }, {
    id: "administrator",
    label: "Chat Assistant",
    instructions: "Assist the user.",
    version: 1,
    appToolCapabilities: [],
    builtIn: true,
    updatedAt: "2026-07-13T00:00:00.000Z"
  }, {
    id: "main-session",
    label: "Main session",
    instructions: "Work on the User's requests.",
    version: 1,
    appToolCapabilities: ["participants.manage", "participants.delegate", "accord.start"],
    builtIn: true,
    participantDefaults: { requestParticipants: "allow", manageRolesParticipants: "allow" },
    updatedAt: "2026-11-20T00:00:00.000Z"
  }],
  chatBehaviorRules: [],
  chatSavedPrompts: [],
  chatParticipantConfigs: [],
  cliProviderHosts: [],
};

// A settings file from before may still name the classic view for new
// chats: it is ignored (the User, 2026-11-22: every new chat opens in the
// sessions view).
export const LEGACY_CLASSIC = { ...SETTINGS, defaultChatView: "classic" } as unknown as AppSettings;

export const CATALOGS: Record<string, ProviderModelCatalog> = {
  "codex-cli": {
    kind: "codex-cli", authoritative: true, fetchedAt: "2026-11-21T00:00:00.000Z",
    models: [
      { id: "gpt-5.5", label: "GPT-5.5 (gpt-5.5)", recommended: true, source: "cli",
        supportedReasoningEfforts: [{ id: "low", label: "Low" }, { id: "medium", label: "Medium" }, { id: "high", label: "High" }] },
      { id: "gpt-5.5-mini", label: "GPT-5.5 mini", source: "cli" }
    ]
  },
  "claude-code": {
    kind: "claude-code", authoritative: true, fetchedAt: "2026-11-21T00:00:00.000Z",
    models: [
      { id: "opus", label: "Opus 5.5", recommended: true, source: "cli" },
      { id: "haiku", label: "Haiku 5.5", source: "cli" }
    ]
  },
  "gemini-cli": { kind: "gemini-cli", authoritative: true, fetchedAt: "2026-11-21T00:00:00.000Z", models: [{ id: "gemini-3.5-pro", label: "Gemini 3.5 Pro", recommended: true, source: "cli" }] }
};

export function installModelBridge(): void {
  resetMemberModelCatalogs();
  installWindowBridge({
    listProviderModels: async (kind: string) => CATALOGS[kind],
    listMachines: async () => ({ machines: [] })
  });
  // When running outside jsdom, give the menu a minimal document stub.
  if (!(globalThis as { ACCORD_RENDERER_JSDOM?: boolean }).ACCORD_RENDERER_JSDOM) {
    (globalThis as any).document = { addEventListener: () => undefined, removeEventListener: () => undefined, querySelector: () => null };
  }
}

export async function settle(): Promise<void> {
  await act(async () => { await new Promise<void>((resolve) => setTimeout(resolve, 0)); });
}

/** One of the New chat composer's controls (model, effort, mode, plan). */
export const control = (root: ReactTestInstance, part: string): ReactTestInstance => root.findByProps({ "data-testid": `new-chat-controls-${part}` });
export const rowsOf = (root: ReactTestInstance, testId: string): ReactTestInstance[] => root.findAllByProps({ "data-testid": testId }).filter((node) => typeof node.type === "string");
export const rowLabel = (row: ReactTestInstance): string => textOf(row.findByProps({ className: "composer-menu-item-label" }));

/** The New chat screen as App keeps it: its chip's provider, the main
 *  session's settings and which provider they were made for live outside it. */
export function trackedHarness(settingsFor: () => AppSettings, agentsFor: () => AgentHealth[] = readyAgents) {
  const state: {
    provider?: { kind: AgentHealth["kind"]; hostId?: string };
    overrides: Record<string, ChatParticipantRuntimeOverride>;
    madeFor?: string;
  } = { overrides: {} };
  // The state outlives the screen (App keeps it), so a write made as the
  // screen goes away still lands.
  function setter<K extends keyof typeof state>(key: K, force: () => void) {
    return (value: unknown) => {
      state[key] = (typeof value === "function" ? (value as (current: unknown) => unknown)(state[key]) : value) as (typeof state)[K];
      force();
    };
  }
  function Harness(): JSX.Element {
    const [, setTick] = useState(0);
    const force = (): void => setTick((tick) => tick + 1);
    return <NewChatScreen {...baseProps(agentsFor(), {
      settings: settingsFor(),
      mainSessionProvider: state.provider,
      onMainSessionProviderChange: setter("provider", force),
      selectedParticipantRuntimeOverrides: state.overrides,
      onSelectedParticipantRuntimeOverridesChange: setter("overrides", force),
      mainSessionOverrideFor: state.madeFor,
      onMainSessionOverrideForChange: setter("madeFor", force)
    })} />;
  }
  return { state, Harness };
}

export const modeRows = (root: ReactTestInstance): ReactTestInstance[] => rowsOf(root, "chat-access-option");
export const checkedMode = (root: ReactTestInstance): string | undefined => {
  const row = modeRows(root).find((candidate) => candidate.props["aria-checked"] === true);
  return row ? rowLabel(row) : undefined;
};
export async function openModes(root: ReactTestInstance): Promise<void> {
  if (modeRows(root).length === 0) await click(control(root, "mode"));
}

export function savedMember(): ChatParticipantConfig {
  return {
    id: "saved-drew", handle: "drew", roleConfigId: "main-session-reviewer", behaviorRuleIds: [], kind: "claude-code",
    agentMode: "default", permissions: defaultChatAgentPermissions(), remoteExecution: "local", updatedAt: "2026-11-20T00:00:00.000Z"
  } as ChatParticipantConfig;
}

export function hasClass(name: string) {
  return (node: ReactTestInstance): boolean => typeof node.type === "string" && typeof node.props.className === "string" && node.props.className.split(" ").includes(name);
}

export function GoalCommandHarness(): JSX.Element {
  const [prompt, setPrompt] = useState("");
  return <NewChatScreen {...baseProps(readyAgents(), {
    prompt,
    onPromptChange: setPrompt
  })} />;
}

export function baseProps(agents: AgentHealth[], patch: Record<string, unknown> = {}) {
  return {
    prompt: "Draft",
    pendingImages: [] as PendingChatImage[],
    selectedFileMentions: [] as RepoFileMention[],
    selectedPluginMentions: [] as DraftPluginMention[],
    selectedSkillMentions: [] as ChatSkillMention[],
    repoPath: "",
    selectedParticipantIds: new Set<string>(),
    selectedParticipantRunLocations: {},
    selectedParticipantRuntimeOverrides: {},
    settings: SETTINGS,
    summaries: [],
    agents,
    busy: false,
    renderParticipantAvatar: () => null,
    participantRoleLabel: () => "Role",
    onPromptChange: () => undefined,
    onPendingImagesChange: () => undefined,
    onSelectedFileMentionsChange: () => undefined,
    onSelectedPluginMentionsChange: () => undefined,
    onSelectedSkillMentionsChange: () => undefined,
    onRepoPathChange: () => undefined,
    onRepoBlur: () => undefined,
    onSelectRepo: () => undefined,
    onSelectedParticipantIdsChange: () => undefined,
    onSelectedParticipantRunLocationsChange: () => undefined,
    onSelectedParticipantRuntimeOverridesChange: () => undefined,
    onOpenProviderSettings: () => undefined,
    onRefreshAgents: async () => agents,
    onStart: async () => true,
    ...patch
  };
}

export function readyAgents(): AgentHealth[] {
  return [readyAgent("gemini-cli"), readyAgent("claude-code"), readyAgent("codex-cli")];
}

export function readyAgent(kind: AgentHealth["kind"]): AgentHealth {
  return {
    kind,
    label: kind,
    installed: true,
    detection: "detected",
    runnable: "ready",
    authentication: "ready",
    platform: "darwin"
  };
}

export function installWindowBridge(consensusPatch: Record<string, unknown> = {}): void {
  const consensus = {
    searchRepoFiles: async () => [],
    searchUserSkills: async () => ({ target: { participantIds: [], providerKinds: [], hasClearTargets: false }, skills: [] }),
    listPlugins: async () => ({ plugins: [], diagnostics: { checkedSources: [], errors: [], updatedAt: "" } }),
    openTerminal: async () => undefined,
    openExternal: async () => undefined,
    getMachineStarts: async () => ({ requests: [] }),
    onMachineStartsChanged: () => () => undefined,
    ...consensusPatch
  };
  if ((globalThis as { ACCORD_RENDERER_JSDOM?: boolean }).ACCORD_RENDERER_JSDOM) {
    (window as unknown as { consensus: unknown }).consensus = consensus;
    return;
  }
  (globalThis as any).window = {
    consensus,
    setTimeout,
    clearTimeout,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    requestAnimationFrame: (callback: () => void) => setTimeout(callback, 0),
    cancelAnimationFrame: (id: ReturnType<typeof setTimeout>) => clearTimeout(id)
  };
}

export async function click(node: ReactTestInstance): Promise<void> {
  await act(async () => {
    await node.props.onClick();
    await new Promise<void>((resolve) => setImmediate(resolve));
  });
}

export function textOf(node: ReactTestInstance | string): string {
  return typeof node === "string"
    ? node
    : node.children.map((child) => textOf(child as ReactTestInstance | string)).join("");
}
