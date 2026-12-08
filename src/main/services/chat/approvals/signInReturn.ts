import { request } from "node:http";

/** How long the CLI's own listener is given to take the browser's return. */
const SIGN_IN_RETURN_TIMEOUT_MS = 15_000;
const MAX_ANSWER_TEXT = 400;

/**
 * Hands the browser's return of a sign-in to the CLI listening for it on this
 * computer, as the browser would have had it been opened here: a GET of the
 * address it landed on. The address was checked against the card's sign-in
 * before (signInReturnAddress: the loopback `redirect_uri` the CLI named,
 * with the server's answer), so only the CLI's own listener is reached.
 * Codex takes a sign-in's return only so (its app-server has no request for
 * it; `codex mcp login --no-browser` reads the same address from a person).
 */
export async function deliverSignInReturn(address: string, signal?: AbortSignal): Promise<void> {
  const url = new URL(address);
  if (url.protocol !== "http:") throw new Error("the sign-in returns to an address the app does not reach.");
  const named = url.hostname.replace(/^\[|\]$/g, "");
  // "localhost" is whichever loopback the CLI listens on; the browser tries both.
  const hosts = named === "localhost" ? ["127.0.0.1", "::1"] : [named];
  let lastError: unknown;
  for (const host of hosts) {
    try {
      await getOnce(host, url, signal);
      return;
    } catch (error) {
      lastError = error;
      if ((error as NodeJS.ErrnoException).code !== "ECONNREFUSED") break;
    }
  }
  if ((lastError as NodeJS.ErrnoException)?.code === "ECONNREFUSED") {
    throw new Error("the CLI is no longer waiting for this sign-in (it timed out or its process ended). Ask the member again.");
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

function getOnce(host: string, url: URL, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const outgoing = request({
      host,
      port: url.port || 80,
      path: `${url.pathname}${url.search}`,
      method: "GET",
      // The address as the browser had it: the CLI may check its own host.
      headers: { Host: url.host },
      timeout: SIGN_IN_RETURN_TIMEOUT_MS,
      signal
    }, (response) => {
      let text = "";
      response.setEncoding("utf8");
      response.on("data", (chunk: string) => {
        if (text.length < MAX_ANSWER_TEXT) text += chunk;
      });
      response.on("end", () => {
        const status = response.statusCode ?? 0;
        if (status >= 200 && status < 400) {
          resolve();
          return;
        }
        const said = text.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim().slice(0, MAX_ANSWER_TEXT);
        reject(new Error(`the CLI did not take the sign-in's return (HTTP ${status}${said ? `: ${said}` : ""}).`));
      });
      response.on("error", reject);
    });
    outgoing.on("timeout", () => outgoing.destroy(new Error("the CLI did not answer the sign-in's return in time.")));
    outgoing.on("error", reject);
    outgoing.end();
  });
}
