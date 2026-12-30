import { sameMcpServerAddress, type McpServerStatus } from "../../../../shared/connectorSignIn";
import type { MemberMcpServers, SavedMcpServer } from "../../cliAgents/types";

/** A sign-in a CLI started: the address for the User, unless none is needed. */
export interface McpSignInStart {
  authUrl?: string;
  callbackOnMemberComputer?: boolean;
}

export type NewServerOutcome =
  /** In the CLI's settings and in the member's live process, maybe waiting for a sign-in. */
  | { added: true; server: McpServerStatus; auth: McpSignInStart }
  /** Not added, with what the member is told. */
  | { added: false; result: Record<string, unknown> };

/** For a server the settings hold with a key (or over SSE) that this member's
 *  process, started before it was added, does not have: the app never handles
 *  the key. */
export function connectsAtStart(cli: string, name: string): Record<string, unknown> {
  return {
    status: "restart_needed",
    connector: name,
    message: `${cli} has ${name} in its settings, but this member's process started before that and does not see it. ` +
      "Tell the User to restart you (Restart in your menu in the chat); its tools are there after that."
  };
}

/** The refusal for a name the CLI has for another server: nothing of hers is ever written over. */
export function serverNameTaken(cli: string, name: string): Record<string, unknown> {
  return {
    status: "name_taken",
    connector: name,
    message: `${cli} already has another MCP server named ${name}, and it stays as it is. Nothing was added. Call again with another name.`
  };
}

/**
 * Adds a server after the User's Connect: connected in the member's live
 * process first, and kept in the CLI's settings only once it answered and its
 * sign-in could start. One that did not is taken back, so a wrong address or
 * a server that wants an API key leaves nothing behind.
 */
export async function addMcpServer(
  cli: string,
  servers: MemberMcpServers,
  startSignIn: (name: string) => Promise<McpSignInStart>,
  name: string,
  url: string,
  signal?: AbortSignal
): Promise<NewServerOutcome> {
  let saved: SavedMcpServer | undefined;
  const notAdded = async (words: string): Promise<NewServerOutcome> => {
    // Whatever it had connected goes, also when that is what failed.
    const left = await servers.disconnect(name).then(() => saved ? `It stays in ${cli}'s settings as it was.` : "Nothing was added.",
      () => `It could not be taken back, so ${cli} may still have it in its settings.`);
    return { added: false, result: notConnected(cli, name, url, words, left) };
  };
  try {
    // Looked at again: the card may have waited long.
    saved = await servers.saved(name);
    if (saved && !sameMcpServerAddress(saved.url, url)) return { added: false, result: serverNameTaken(cli, name) };
    if (saved?.onlyAtStart) return { added: false, result: connectsAtStart(cli, name) };
    const server = await servers.connect(name, url, signal);
    if (signal?.aborted) return await notAdded("the member's turn stopped");
    if (server.status !== "connected" && server.status !== "needs-auth") {
      return await notAdded(server.error ?? (server.status === "pending" ? "it did not answer in time" : `it is ${server.status}`));
    }
    const auth = server.status === "needs-auth" ? await startSignIn(name) : {};
    if (!saved) await servers.save(name, url);
    return { added: true, server, auth };
  } catch (error) {
    return notAdded(error instanceof Error ? error.message : String(error));
  }
}

/** A CLI's words with more to follow them. */
export function asSentence(words: string): string {
  return /[.!?…]$/.test(words.trim()) ? words.trim() : `${words.trim()}.`;
}

const MAX_WORDS = 400;
/** What a CLI says of a server that takes a key and has no sign-in of its own. */
const WANTS_A_KEY = /\b401\b|\b403\b|unauthori[sz]ed|registration|auth failed/i;

function notConnected(cli: string, name: string, url: string, words: string, left: string): Record<string, unknown> {
  return {
    status: "not_connected",
    connector: name,
    message: `${cli} could not connect ${name} at ${url}: ${asSentence(words.slice(0, MAX_WORDS))} ${left}` +
      (WANTS_A_KEY.test(words)
        ? " The server may want an API key instead of a sign-in; such a server cannot be added from the chat, because a key is not to pass through you: the User adds it with its key in the CLI itself."
        : "")
  };
}
