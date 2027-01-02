import type { ChatAppToolApproval, ChatConnectorSignInRequest } from "./types";
import { type AppText, appSentence } from "./i18n/appText";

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
 *
 * The same request with a `url` connects a server the CLI does not have yet
 * (the User, 2026-12-30): its card shows the name and the whole address
 * first, and only her Connect adds it, by the CLI's own means
 * (chat/approvals/newMcpServers.ts); a server that then wants a sign-in gets
 * the sign-in card above. Only a server reached by address: a command would
 * run anything on her computer, and an API key is not to pass through a model.
 */

/** A server as the CLI's `mcp_status` lists it. */
export interface McpServerStatus {
  name: string;
  /** connected | failed | needs-auth | pending | disabled */
  status: string;
  /** Its address, for a server reached by one. */
  url?: string;
  /** Why it is not connected, in the CLI's words. */
  error?: string;
}

/** How long the member's call waits for the User on one card, as a permission card does. */
export const CONNECTOR_SIGN_IN_WAIT_MS = 30 * 60_000;
/** The longest one call takes: a new server's card, then its sign-in's. */
export const CONNECTOR_CALL_WAIT_MS = 2 * CONNECTOR_SIGN_IN_WAIT_MS;
/** One control request to the member's CLI. */
export const CONNECTOR_CONTROL_TIMEOUT_MS = 30_000;
/** A server the CLI is still connecting is given this long before it counts as failed. */
export const CONNECTOR_PENDING_WAIT_MS = 15_000;
/** The same for a CLI whose turns start while servers connect (Claude Code):
 *  a little over the 30 s it gives one (its MCP_TIMEOUT), so a slow server is
 *  not offered for a reconnect while it is still connecting. */
export const CONNECTOR_CONNECT_WAIT_MS = 32_000;

const MAX_CONNECTOR_LENGTH = 200;
const MAX_REASON_LENGTH = 300;
const MAX_SUGGESTIONS = 8;
const MAX_SERVER_ADDRESS_LENGTH = 1000;
/** A parameter of an address that carries a key by its name (`api_key`,
 *  `accessToken`, `auth`). One in the path has no name to know it by: the
 *  tool's description asks for no such address. */
const KEY_PARAMETER = /[?&]((?:[^=&]*[_-])?(?:api|access|auth|client|bearer)?(?:key|token|secret|password|passwd|auth|authorization|credentials?|pat|sig|signature))(?=[=&]|$)/i;
/** What both CLIs take as a name (`claude mcp add`, `codex mcp add`), never read as an option. */
const NEW_SERVER_NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

function isLoopbackHost(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, "");
  return host === "localhost" || host === "::1" || /^127(?:\.\d{1,3}){3}$/.test(host);
}

/** The address of a server to add, as its card shows it and the CLI gets it,
 *  character for character. It comes from a model, so from any text the model
 *  read: https only (http on the member's own computer), no key in it, and no
 *  `${NAME}`, which Claude Code fills in from the environment and would send
 *  to that address. */
export function newMcpServerAddress(raw: string): string {
  let address: URL;
  try {
    address = new URL(raw.trim());
  } catch {
    throw new Error("url must be the server's whole address, e.g. \"https://mcp.example.com/mcp\".");
  }
  if (address.protocol !== "https:" && !(address.protocol === "http:" && isLoopbackHost(address.hostname))) {
    throw new Error("url must start with https:// (http:// only for a server on this computer, at localhost).");
  }
  if (address.username || address.password) {
    throw new Error("url must not hold a user name or a password: a server that needs a key cannot be added from the chat.");
  }
  const key = KEY_PARAMETER.exec(address.search)?.[1];
  if (key) throw new Error(`url must not hold a key (${key}): a server that needs one cannot be added from the chat; the User adds it in the CLI itself.`);
  address.hash = "";
  if (raw.includes("${") || address.href.includes("${")) throw new Error("url must be a plain address, without ${…}.");
  if (address.href.length > MAX_SERVER_ADDRESS_LENGTH) throw new Error("url is too long.");
  return address.href;
}

/** Whether two addresses are the same server's. */
export function sameMcpServerAddress(left: string | undefined, right: string): boolean {
  if (!left) return false;
  try {
    return new URL(left).href === new URL(right).href;
  } catch {
    return false;
  }
}

export function parseConnectorSignInInput(raw: unknown): { connector: string; url?: string; reason?: string } {
  const record = raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
  const connector = typeof record.connector === "string" ? record.connector.trim() : "";
  if (!connector) throw new Error("connector is required: the MCP server's name as your CLI lists it, e.g. \"claude.ai Sentry\" in Claude Code.");
  if (connector.length > MAX_CONNECTOR_LENGTH) throw new Error("connector is too long.");
  const reason = typeof record.reason === "string" ? record.reason.trim().slice(0, MAX_REASON_LENGTH) : "";
  const asked = typeof record.url === "string" ? record.url.trim() : "";
  if (asked && !NEW_SERVER_NAME.test(connector)) {
    throw new Error("connector must name the new server with letters, digits, - and _ only (at most 64).");
  }
  return { connector, ...(asked ? { url: newMcpServerAddress(asked) } : {}), ...(reason ? { reason } : {}) };
}

export function parseMcpServerStatuses(response: Record<string, unknown> | undefined): McpServerStatus[] {
  const servers = Array.isArray(response?.mcpServers) ? response!.mcpServers as unknown[] : [];
  return servers.flatMap((server) => {
    const record = server && typeof server === "object" ? server as Record<string, unknown> : {};
    if (typeof record.name !== "string" || typeof record.status !== "string") return [];
    const url = (record.config as { url?: unknown } | undefined)?.url;
    return [{
      name: record.name,
      status: record.status,
      ...(typeof url === "string" ? { url } : {}),
      ...(typeof record.error === "string" ? { error: record.error } : {})
    }];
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
    return isLoopbackHost(new URL(redirect).hostname);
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

/** What the card says is asked, by whom (`who`: how its place names the member). */
export function connectorCardTitle(who: string, request: Pick<ChatConnectorSignInRequest, "connector" | "action">): AppText {
  switch (request.action) {
    case "add": return appSentence(`${who} wants to connect ${request.connector}`);
    case "sign-in": return appSentence(`${who} needs you to sign in to ${request.connector}`);
    case "reconnect": return appSentence(`${who} can't reach ${request.connector}`);
  }
}

/** What Connect does, on a new server's card. */
export function newServerCardHint(who: string, request: Pick<ChatConnectorSignInRequest, "cli">, onMachine: boolean): AppText {
  return appSentence(`Connect adds this server to ${request.cli ?? "the CLI"}${onMachine ? ` on ${who}'s machine` : ""} for all projects. ` +
    "If it needs a sign-in, that comes next. Connect only a server you trust.");
}

/** What came of an answered card: a word or two for its line, and the whole
 *  of it for its tooltip (or the error itself, as it came). */
export function connectorSignInEnding(approval: Pick<ChatAppToolApproval, "status" | "consumedAt" | "error">, request: ChatConnectorSignInRequest):
  { ended: AppText; detail: AppText } | { ended: AppText; error: string } {
  const adding = request.action === "add";
  if (approval.status === "approved") {
    if (!approval.consumedAt) {
      return adding
        ? { ended: "Connecting", detail: appSentence(`Connecting ${request.connector}…`) }
        : { ended: "Reconnecting", detail: appSentence(`Reconnecting ${request.connector}…`) };
    }
    if (approval.error) return { ended: "Not connected", error: approval.error };
    return adding
      ? { ended: "Added", detail: appSentence(`Added ${request.connector} (${request.serverUrl}).`) }
      : { ended: "Connected", detail: appSentence(`Connected to ${request.connector}.`) };
  }
  if (approval.status === "denied") {
    return { ended: "Not now", detail: appSentence(adding ? `Not now. ${request.connector} was not added.` : `Not now. ${request.connector} stays as it was.`) };
  }
  return { ended: "Closed", detail: approval.error ? appSentence(`Closed: ${approval.error}`) : "Closed without an answer." };
}

export function connectorSignInSummary(handle: string, request: Pick<ChatConnectorSignInRequest, "connector" | "action" | "serverUrl">): string {
  return `${connectorCardTitle(`@${handle}`, request)}${request.action === "add" ? ` (${request.serverUrl})` : ""}`;
}

export function isConnectorSignInRequest(value: unknown): value is ChatConnectorSignInRequest {
  const record = value && typeof value === "object" ? value as Record<string, unknown> : undefined;
  return record?.kind === "connectorSignIn" && typeof record.connector === "string" &&
    (record.action === "sign-in" || record.action === "reconnect" || (record.action === "add" && typeof record.serverUrl === "string"));
}
