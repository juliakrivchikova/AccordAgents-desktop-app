import { CONNECTOR_SIGN_IN_WAIT_MS } from "../../../shared/connectorSignIn";
export const MAX_CLI_ERROR_CHARS = 500;
export const CLI_AGENT_COMPACT_TIMEOUT_MS = 5 * 60_000;
export const SESSION_LOG_RETRIES = 4;
export const CODEX_APP_SERVER_MCP_TOKEN_ENV = "ACCORD_AGENTS_MCP_TOKEN";

/**
 * How long Codex waits on a call of the app's tools (`tool_timeout_sec` of
 * the app's MCP server, seconds). Its default (300 s) would give up on a
 * sign-in card (app_connector_sign_in) while the User is still in the
 * browser; the card waits CONNECTOR_SIGN_IN_WAIT_MS, so this is that and
 * five minutes more and the app always answers first. Set for this server
 * only, never for the User's own servers.
 */
export const CODEX_APP_MCP_TOOL_TIMEOUT_SEC = Math.ceil((CONNECTOR_SIGN_IN_WAIT_MS + 5 * 60_000) / 1000);
