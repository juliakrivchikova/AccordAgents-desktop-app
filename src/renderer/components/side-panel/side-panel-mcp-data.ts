import { CODEX_APPS_SERVER, normalizeAgentToolSurface } from "../../../shared/agentToolSurface";
import { CLI_PROVIDER_SETUP } from "../../../shared/cliReadiness";
import type { AgentMcpServerReport, ChatParticipant, ChatProviderKind, Conversation } from "../../../shared/types";

export type SidePanelMcpStatus =
  | "failed"
  | "needs-auth"
  | "mixed"
  | "pending"
  | "connected"
  | "disabled"
  | "unknown";

export interface SidePanelMcpMemberStatus {
  participantId: string;
  label: string;
  kind: ChatProviderKind;
  /** CLI status text as reported (title-cased for known values, verbatim otherwise). */
  statusLabel: string;
  normalizedStatus: Exclude<SidePanelMcpStatus, "mixed">;
  toolCount?: number;
  updatedAt: string;
}

/** What a row is to the User: a service connected in the member's account
 *  (claude.ai, ChatGPT), a server of the CLI's own config, or one a plugin
 *  brought. */
export type SidePanelMcpKind = "connector" | "server" | "plugin";

export interface SidePanelMcpServerRow {
  /** Unique in the list: the same service can be a connector and a server. */
  key: string;
  kind: SidePanelMcpKind;
  name: string;
  status: SidePanelMcpStatus;
  statusLabel: string;
  latestUpdatedAt?: string;
  members: SidePanelMcpMemberStatus[];
}

export interface SidePanelMcpSummary {
  /** Every row, those that need attention first. */
  servers: SidePanelMcpServerRow[];
  uninstrumentedProviders: ChatProviderKind[];
  latestUpdatedAt?: string;
  omittedServers: number;
  failedCount: number;
  needsAuthCount: number;
  connectedCount: number;
  hasAnyReport: boolean;
}

const INTERNAL_APP_MCP_SERVER = "accord_agents";
const INSTRUMENTED_PROVIDERS = new Set<ChatProviderKind>(["claude-code", "codex-cli"]);

const STATUS_PRIORITY: Record<SidePanelMcpStatus, number> = {
  failed: 0,
  "needs-auth": 1,
  mixed: 2,
  pending: 3,
  connected: 4,
  disabled: 5,
  unknown: 6
};

function isNewerIso(candidate: string, current: string | undefined): boolean {
  if (!current) return true;
  const candidateMs = Date.parse(candidate);
  const currentMs = Date.parse(current);
  if (Number.isFinite(candidateMs) && Number.isFinite(currentMs)) {
    return candidateMs > currentMs;
  }
  return candidate > current;
}

/** Normalizes both Claude Code (`connected`/`needs-auth`/`pending`/`failed`) and
 *  Codex AppServer (`authenticationRequired`/`starting`/`notStarted`/`ready`/`disabled`/`cancelled`)
 *  statuses into one canonical vocabulary without inventing connectivity when absent. */
export function classifyMcpServerStatus(rawStatus: string | undefined): {
  normalizedStatus: Exclude<SidePanelMcpStatus, "mixed">;
  statusLabel: string;
} {
  const trimmed = rawStatus?.trim() ?? "";
  if (!trimmed) {
    return { normalizedStatus: "unknown", statusLabel: "Reported" };
  }
  switch (trimmed.toLowerCase()) {
    case "connected":
    case "ready":
      // Match codexMcpServerStatus (appServerMcpSignIn.ts:32): Codex startup "ready" means connected.
      return { normalizedStatus: "connected", statusLabel: "Connected" };
    case "pending":
    case "starting":
    case "notstarted":
    case "not_started":
      return { normalizedStatus: "pending", statusLabel: "Pending" };
    case "needs-auth":
    case "needs_auth":
    case "authenticationrequired":
    case "notloggedin":
      return { normalizedStatus: "needs-auth", statusLabel: "Needs auth" };
    case "disabled":
      return { normalizedStatus: "disabled", statusLabel: "Disabled" };
    case "cancelled":
    case "canceled":
      return { normalizedStatus: "failed", statusLabel: "Cancelled" };
    case "failed":
      return { normalizedStatus: "failed", statusLabel: "Failed" };
    default:
      return { normalizedStatus: "unknown", statusLabel: trimmed };
  }
}

type McpEntry = { name: string; toolCount?: number } & (
  | { kind: Exclude<SidePanelMcpKind, "plugin"> }
  /** `plugin` without its marketplace ("acme@openai"), which only Codex names. */
  | { kind: "plugin"; plugin: string }
);

/** What one reported server stands for in the list. Claude Code names a
 *  connector "claude.ai Sentry" and a plugin's server "plugin:acme:sentry";
 *  Codex names the plugin apart, and the apps behind `codex_apps`. */
function mcpEntries(server: AgentMcpServerReport): McpEntry[] {
  const { name, toolCount } = server;
  if (name.toLowerCase() === CODEX_APPS_SERVER) {
    return server.apps
      ? server.apps.map((app) => ({ kind: "connector", ...app }))
      : [{ kind: "connector", name: "ChatGPT apps", toolCount }];
  }
  const connector = /^claude\.ai\s+(.+)$/i.exec(name);
  if (connector) return [{ kind: "connector", name: connector[1]!, toolCount }];
  const claudePlugin = /^plugin:([^:]+):(.+)$/i.exec(name);
  const plugin = claudePlugin?.[1] ?? server.plugin;
  if (plugin) return [{ kind: "plugin", name: claudePlugin?.[2] ?? name, plugin: plugin.replace(/(?<=.)@.*$/, ""), toolCount }];
  return [{ kind: "server", name, toolCount }];
}

/** What is one row for every member: a connector is one service under the
 *  names two CLIs give it ("Prism MCP", "prism_mcp"); a server is the name its
 *  config gives it ("dev-tools" and "dev_tools" are two); a plugin's server
 *  is that plugin's. */
function mcpEntryKey(entry: McpEntry): string {
  const name = entry.name.toLowerCase();
  switch (entry.kind) {
    case "connector": return `connector:${name.replace(/[\s_-]+/g, "") || name}`;
    case "server": return `server:${name}`;
    case "plugin": return `plugin:${entry.plugin.toLowerCase()}:${name}`;
  }
}

function memberDisplayLabel(
  participant: ChatParticipant,
  mainSessionId: string | undefined,
  memberTitle?: (participantId: string) => string
): string {
  if (participant.id === mainSessionId) {
    return CLI_PROVIDER_SETUP[participant.kind].label;
  }
  const resolved = memberTitle?.(participant.id)?.trim();
  if (resolved) return resolved;
  const title = participant.taskTitle?.trim();
  if (title) return title;
  return CLI_PROVIDER_SETUP[participant.kind].label;
}

export function buildSidePanelMcpSummary(
  conversation: Pick<Conversation, "metadata">,
  participants: readonly ChatParticipant[],
  memberTitle?: (participantId: string) => string
): SidePanelMcpSummary {
  const rawRecord = conversation.metadata.agentToolSurfaceByParticipant;
  const surfaces = rawRecord && typeof rawRecord === "object" && !Array.isArray(rawRecord)
    ? (rawRecord as Record<string, unknown>)
    : {};
  const mainSessionId = conversation.metadata.mainSessionParticipantId;
  const grouped = new Map<string, { entry: McpEntry; membersById: Map<string, SidePanelMcpMemberStatus> }>();
  const uninstrumented = new Set<ChatProviderKind>();
  let latestUpdatedAt: string | undefined;
  let omittedServers = 0;
  let hasAnyReport = false;

  for (const participant of participants) {
    if (!INSTRUMENTED_PROVIDERS.has(participant.kind)) {
      uninstrumented.add(participant.kind);
      continue;
    }
    const surface = normalizeAgentToolSurface(surfaces[participant.id]);
    // Ignore stale reports left over from a previous provider on the same participant id.
    if (!surface || surface.source !== participant.kind) {
      continue;
    }
    hasAnyReport = true;
    if (isNewerIso(surface.updatedAt, latestUpdatedAt)) {
      latestUpdatedAt = surface.updatedAt;
    }
    omittedServers = Math.max(omittedServers, surface.moreServers ?? 0);
    const label = memberDisplayLabel(participant, mainSessionId, memberTitle);
    for (const server of surface.mcpServers) {
      if (server.name.trim().toLowerCase() === INTERNAL_APP_MCP_SERVER) {
        continue;
      }
      const { normalizedStatus, statusLabel } = classifyMcpServerStatus(server.status);
      for (const entry of mcpEntries(server)) {
        const key = mcpEntryKey(entry);
        const row = grouped.get(key) ?? { entry, membersById: new Map<string, SidePanelMcpMemberStatus>() };
        const existing = row.membersById.get(participant.id);
        if (!existing || STATUS_PRIORITY[normalizedStatus] < STATUS_PRIORITY[existing.normalizedStatus]) {
          row.membersById.set(participant.id, {
            participantId: participant.id,
            label,
            kind: participant.kind,
            statusLabel,
            normalizedStatus,
            ...(entry.toolCount !== undefined ? { toolCount: entry.toolCount } : {}),
            updatedAt: surface.updatedAt
          });
        }
        grouped.set(key, row);
      }
    }
  }

  const pluginServerNames = [...grouped.values()].filter(({ entry }) => entry.kind === "plugin").map(({ entry }) => entry.name.toLowerCase());
  const servers: SidePanelMcpServerRow[] = [...grouped].map(([key, { entry, membersById }]) => {
    const { kind } = entry;
    // Two plugins may each bring a "docs": then each says whose it is.
    const name = entry.kind === "plugin" && pluginServerNames.filter((other) => other === entry.name.toLowerCase()).length > 1
      ? `${entry.name} (${entry.plugin})`
      : entry.name;
    const members = [...membersById.values()];
    let serverLatest: string | undefined;
    for (const member of members) {
      if (isNewerIso(member.updatedAt, serverLatest)) {
        serverLatest = member.updatedAt;
      }
    }
    const distinctStatuses = new Set(members.map((member) => member.normalizedStatus));
    const distinctLabels = new Set(members.map((member) => member.statusLabel));
    if (distinctStatuses.size > 1 || distinctLabels.size > 1) {
      return { key, kind, name, status: "mixed", statusLabel: "Mixed", ...(serverLatest ? { latestUpdatedAt: serverLatest } : {}), members };
    }
    const first = members[0]!;
    return { key, kind, name, status: first.normalizedStatus, statusLabel: first.statusLabel, ...(serverLatest ? { latestUpdatedAt: serverLatest } : {}), members };
  });

  servers.sort((left, right) =>
    STATUS_PRIORITY[left.status] - STATUS_PRIORITY[right.status]
    || left.name.toLowerCase().localeCompare(right.name.toLowerCase())
    || left.name.localeCompare(right.name)
  );

  let failedCount = 0;
  let needsAuthCount = 0;
  let connectedCount = 0;
  for (const server of servers) {
    if (server.status === "failed" || server.members.some((member) => member.normalizedStatus === "failed")) {
      failedCount += 1;
    } else if (server.status === "needs-auth" || server.members.some((member) => member.normalizedStatus === "needs-auth")) {
      needsAuthCount += 1;
    }
    if (server.status === "connected") {
      connectedCount += 1;
    }
  }

  return {
    servers,
    uninstrumentedProviders: [...uninstrumented],
    ...(latestUpdatedAt ? { latestUpdatedAt } : {}),
    omittedServers,
    failedCount,
    needsAuthCount,
    connectedCount,
    hasAnyReport
  };
}
