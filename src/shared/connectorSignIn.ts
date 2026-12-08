import type { ChatConnectorSignInRequest } from "./types";

/**
 * A member asking the User to sign in to an MCP server (a claude.ai connector
 * or one of the CLI's own) when its task needs it, the way Claude's apps show
 * a Connect card the moment a connector is needed, and never before. The
 * member names the server; the sign-in address comes from its CLI, and once
 * the User is done the server is connected in the member's live process, so
 * its tools are there for the rest of the same reply. Claude Code signs in
 * with `mcp_authenticate` and connects with `mcp_reconnect`; Codex signs in
 * with its app-server's `mcpServer/oauth/login`, as the Codex app does, and
 * starts the server again in the member's thread by itself. A server's own
 * sign-in returns to the CLI on the member's computer (a loopback address);
 * on a card shown elsewhere (a member on a cloud machine, any card on the
 * phone) the User pastes the address the browser landed on, and the member's
 * device hands it to the CLI (signInReturnAddress). Only those two
 * CLIs get the tool: Grok's live session does not see a sign-in made by
 * `grok mcp login`, and Antigravity signs in only in its own terminal
 * (memberToolCapabilities, `connectors.sign-in`).
 */

/** A server as the CLI's `mcp_status` lists it. */
export interface McpServerStatus {
  name: string;
  /** connected | failed | needs-auth | pending | disabled */
  status: string;
}

/** How long the member's call waits for the User, as a permission card does. */
export const CONNECTOR_SIGN_IN_WAIT_MS = 30 * 60_000;
/** One control request to the member's CLI. */
export const CONNECTOR_CONTROL_TIMEOUT_MS = 30_000;
/** A server the CLI is still connecting is given this long before it counts as failed. */
export const CONNECTOR_PENDING_WAIT_MS = 15_000;

const MAX_CONNECTOR_LENGTH = 200;
const MAX_REASON_LENGTH = 300;
const MAX_SUGGESTIONS = 8;

export function parseConnectorSignInInput(raw: unknown): { connector: string; reason?: string } {
  const record = raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
  const connector = typeof record.connector === "string" ? record.connector.trim() : "";
  if (!connector) throw new Error("connector is required: the MCP server's name as your CLI lists it, e.g. \"claude.ai Sentry\" in Claude Code.");
  if (connector.length > MAX_CONNECTOR_LENGTH) throw new Error("connector is too long.");
  const reason = typeof record.reason === "string" ? record.reason.trim().slice(0, MAX_REASON_LENGTH) : "";
  return { connector, ...(reason ? { reason } : {}) };
}

export function parseMcpServerStatuses(response: Record<string, unknown> | undefined): McpServerStatus[] {
  const servers = Array.isArray(response?.mcpServers) ? response!.mcpServers as unknown[] : [];
  return servers.flatMap((server) => {
    const record = server && typeof server === "object" ? server as Record<string, unknown> : {};
    return typeof record.name === "string" && typeof record.status === "string" ? [{ name: record.name, status: record.status }] : [];
  });
}

/** The name without the prefix the CLI gives a claude.ai connector or a
 *  plugin's server ("claude.ai Sentry", "plugin:acme:sentry" → "sentry"). */
function bareName(name: string): string {
  return name.replace(/^claude\.ai\s+/i, "").replace(/^plugin:[^:]+:/i, "").trim().toLowerCase();
}

function words(text: string): string[] {
  return text.toLowerCase().split(/[^a-z0-9]+/).filter((word) => word.length >= 3);
}

/** The server the member means: its exact name, or the one whose name
 *  without a connector or plugin prefix is it. Several equally good ones are
 *  ambiguous; none gives the names that look like it (never the whole list:
 *  an account can carry dozens of connectors). */
export function matchMcpServer(servers: McpServerStatus[], query: string):
  | { kind: "match"; server: McpServerStatus }
  | { kind: "ambiguous"; names: string[] }
  | { kind: "none"; suggestions: string[] } {
  const wanted = query.trim().toLowerCase();
  const exact = servers.filter((server) => server.name.toLowerCase() === wanted);
  if (exact.length === 1) return { kind: "match", server: exact[0] };
  const bare = servers.filter((server) => bareName(server.name) === bareName(wanted));
  if (bare.length === 1) return { kind: "match", server: bare[0] };
  if (bare.length > 1) return { kind: "ambiguous", names: bare.map((server) => server.name) };
  const queryWords = words(bareName(wanted));
  const suggestions = servers
    .filter((server) => {
      const name = bareName(server.name);
      return name.includes(bareName(wanted)) || queryWords.some((word) => name.includes(word));
    })
    .map((server) => server.name)
    .slice(0, MAX_SUGGESTIONS);
  return { kind: "none", suggestions };
}

/** Whether the sign-in comes back to the CLI on the member's own computer
 *  (its `redirect_uri` is a loopback address the CLI listens on), so the
 *  page must be opened there. */
export function signInReturnsToMemberComputer(url: string | undefined): boolean {
  if (!url) return false;
  try {
    const redirect = new URL(url).searchParams.get("redirect_uri");
    if (!redirect) return false;
    const host = new URL(redirect).hostname.replace(/^\[|\]$/g, "");
    return host === "localhost" || host === "::1" || /^127(?:\.\d{1,3}){3}$/.test(host);
  } catch {
    return false;
  }
}

/** The longest address of a sign-in's return a card answer carries. */
export const MAX_SIGN_IN_RETURN_LENGTH = 8192;

/** Where the sign-in returns to: the `redirect_uri` its address names, a
 *  loopback address the CLI listens on. */
export function signInReturnTarget(authUrl: string | undefined): URL | undefined {
  if (!authUrl || !signInReturnsToMemberComputer(authUrl)) return undefined;
  try {
    const redirect = new URL(new URL(authUrl).searchParams.get("redirect_uri") ?? "");
    return redirect.protocol === "http:" || redirect.protocol === "https:" ? redirect : undefined;
  } catch {
    return undefined;
  }
}

/** The address the browser was sent back to after signing in, as the User
 *  copied it on a card shown away from the member's computer (a member on a
 *  cloud machine, or any member's card on the phone): the CLI's own loopback
 *  return with the server's answer (`code`, or `error`). The member's CLI
 *  takes it as its terminal does when no browser can reach it (Claude Code's
 *  `mcp_oauth_callback_url`, Codex's `mcp login --no-browser`). Undefined
 *  when the pasted text is not that sign-in's return. */
export function signInReturnAddress(authUrl: string | undefined, pasted: string | undefined): string | undefined {
  const target = signInReturnTarget(authUrl);
  const text = typeof pasted === "string" ? pasted.trim() : "";
  if (!target || !text || text.length > MAX_SIGN_IN_RETURN_LENGTH) return undefined;
  let landed: URL;
  try {
    landed = new URL(text);
  } catch {
    return undefined;
  }
  const sameReturn = landed.protocol === target.protocol && landed.hostname === target.hostname &&
    landed.port === target.port && landed.pathname === target.pathname;
  if (!sameReturn || !(landed.searchParams.has("code") || landed.searchParams.has("error"))) return undefined;
  // The sign-in this card started, when its address says which: the browser
  // carries the same `state` back.
  const state = new URL(authUrl!).searchParams.get("state");
  if (state && landed.searchParams.has("code") && landed.searchParams.get("state") !== state) return undefined;
  return landed.toString();
}

/** Where a sign-in address leads, for the card to say before it is opened. */
export function connectorSignInHost(url: string | undefined): string | undefined {
  if (!url) return undefined;
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" || parsed.protocol === "http:" ? parsed.host : undefined;
  } catch {
    return undefined;
  }
}

export function connectorSignInSummary(handle: string, request: Pick<ChatConnectorSignInRequest, "connector" | "action">): string {
  return request.action === "sign-in"
    ? `@${handle} needs you to sign in to ${request.connector}`
    : `@${handle} can't reach ${request.connector}`;
}

export function isConnectorSignInRequest(value: unknown): value is ChatConnectorSignInRequest {
  const record = value && typeof value === "object" ? value as Record<string, unknown> : undefined;
  return record?.kind === "connectorSignIn" && typeof record.connector === "string" &&
    (record.action === "sign-in" || record.action === "reconnect");
}
