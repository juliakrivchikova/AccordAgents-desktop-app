import type { AgentContextUsageSource, AgentMcpServerReport, AgentToolSurface } from "./types";

export type { AgentMcpServerReport, AgentToolSurface } from "./types";

const MAX_NAME = 200;
const MAX_SERVERS = 100;
const MAX_TOOLS = 300;
/** What one report may weigh: it goes with every turn's end to the User's
 *  server and into every `app_chat_get_participant_activity` answer (about
 *  1.5 KB for a Claude Code member with 18 servers, measured 2026-12-04). */
export const MAX_AGENT_TOOL_SURFACE_JSON = 8_192;

function names(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const seen = new Set<string>();
  for (const item of value) {
    if (typeof item !== "string") continue;
    const name = item.trim();
    if (!name || name.length > MAX_NAME || seen.has(name)) continue;
    seen.add(name);
    if (seen.size >= MAX_TOOLS) break;
  }
  return [...seen];
}

function count(value: unknown): number | undefined {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : undefined;
}

function server(value: unknown): AgentMcpServerReport | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  const name = typeof record.name === "string" ? record.name.trim() : "";
  if (!name || name.length > MAX_NAME) return undefined;
  const status = typeof record.status === "string" && record.status.trim() && record.status.length <= MAX_NAME ? record.status.trim() : undefined;
  const toolCount = count(record.toolCount);
  return { name, ...(status ? { status } : {}), ...(toolCount !== undefined ? { toolCount } : {}) };
}

function fits(surface: AgentToolSurface): boolean {
  return JSON.stringify(surface).length <= MAX_AGENT_TOOL_SURFACE_JSON;
}

/** A report as the app keeps and sends it: known fields only, names trimmed
 *  and de-duplicated, within MAX_AGENT_TOOL_SURFACE_JSON. What does not fit
 *  is shortened, never dropped: the CLI's own tool names become their count,
 *  then servers past what fits become `moreServers`. Undefined when it is not
 *  a report. */
export function normalizeAgentToolSurface(value: unknown): AgentToolSurface | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  const source: AgentContextUsageSource | undefined = record.source === "codex-cli" || record.source === "claude-code" || record.source === "gemini-cli" || record.source === "grok-cli"
    ? record.source : undefined;
  const updatedAt = typeof record.updatedAt === "string" && record.updatedAt.trim() && record.updatedAt.length <= MAX_NAME
    ? record.updatedAt : undefined;
  if (!source || !updatedAt || !Array.isArray(record.mcpServers)) return undefined;
  const seen = new Set<string>();
  const mcpServers: AgentMcpServerReport[] = [];
  for (const item of record.mcpServers) {
    const report = server(item);
    if (!report || seen.has(report.name)) continue;
    seen.add(report.name);
    mcpServers.push(report);
  }
  const tools = names(record.tools);
  const incomingToolCount = count(record.toolCount);
  const toolCount = tools || incomingToolCount !== undefined ? Math.max(incomingToolCount ?? 0, tools?.length ?? 0) : undefined;
  const moreServers = (count(record.moreServers) ?? 0) + Math.max(0, mcpServers.length - MAX_SERVERS);
  const base = { source, updatedAt };
  const kept = mcpServers.slice(0, MAX_SERVERS);
  const full: AgentToolSurface = {
    ...base,
    ...(tools ? { tools } : toolCount !== undefined ? { toolCount } : {}),
    mcpServers: kept,
    ...(moreServers ? { moreServers } : {})
  };
  if (fits(full)) return full;
  const counted: AgentToolSurface = {
    ...base,
    ...(toolCount !== undefined ? { toolCount } : {}),
    mcpServers: kept,
    ...(moreServers ? { moreServers } : {})
  };
  for (let size = kept.length; size >= 0; size -= 1) {
    const shortened: AgentToolSurface = { ...counted, mcpServers: kept.slice(0, size), ...(moreServers + kept.length - size ? { moreServers: moreServers + kept.length - size } : {}) };
    if (fits(shortened)) return shortened;
  }
  return { ...base, ...(toolCount !== undefined ? { toolCount } : {}), mcpServers: [], moreServers: moreServers + kept.length };
}
