import type { AgentHealth, AppSettings } from "../../shared/types";

export function staleReadyAgent(kind: AgentHealth["kind"] = "claude-code"): AgentHealth {
  return {
    kind,
    label: kind,
    installed: true,
    detection: "detected",
    runnable: "ready",
    authentication: "ready",
    lastCheckedAt: "2020-01-01T00:00:00.000Z"
  };
}

export function readyAgent(kind: AgentHealth["kind"] = "claude-code"): AgentHealth {
  return {
    ...staleReadyAgent(kind),
    lastCheckedAt: new Date().toISOString()
  };
}

export function settings(): AppSettings {
  return {
    roundLimitDefault: 2,
    betaUpdates: false, agentsAfterRestart: "ask",
    crashReports: true,
    crashReportsNotice: false,
    cliAgentRunTimeoutMs: 86_400_000,
    chatParticipantRequestMaxDepth: 2,
    chatParticipantRequestPromptMaxChars: 50_000,
    chatAutoWatchWakeLimit: 3,
    chatPromptContext: { thread: { mode: "off" }, timeline: { mode: "off" } },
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
    providers: [{ kind: "claude-code", label: "Claude Code", enabled: true }],
    chatRoleConfigs: [{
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
}
