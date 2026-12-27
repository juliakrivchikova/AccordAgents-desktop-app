// Standalone stdio<->HTTP bridge for the Antigravity CLI (`agy`) App-MCP
// integration. agy can only launch MCP servers from the global
// `~/.gemini/config/mcp_config.json` (stdio command or SSE url, no auth
// headers), so the app registers this script as the `accord_agents` stdio
// server and passes the per-run bridge endpoint through the environment agy
// inherits from the app:
//
//   ACCORD_AGENTS_MCP_URL   e.g. http://127.0.0.1:<port>/mcp
//   ACCORD_AGENTS_MCP_TOKEN per-run bearer token
//
// In packaged builds the Electron binary starts the app with the dedicated
// proxy argv flag. The main entrypoint dispatches here before initializing the
// desktop app. The module can also be executed directly by plain Node in tests.
// Keep it dependency-free: node builtins only, no imports from app modules.
//
// The app prefers the native proxy (native/gemini-mcp-proxy/main.rs) and falls
// back to this one; both answer the same way, and
// cliAgents.geminiMcpProxy.test.ts runs the same scenarios against both. Every
// request with an id gets an answer: the app's result, or a JSON-RPC error
// when the request failed or its response broke off. A failed request is
// never sent again: the app runs a tool before it answers, so a lost answer
// does not mean the tool did not run.

import { createReadStream } from "node:fs";
import http from "node:http";

const REQUEST_TIMEOUT_MS = 10 * 60_000;
const INCOMPLETE_RESPONSE = "the response ended before it was complete";

export function runGeminiMcpProxy(): void {
  const url = process.env.ACCORD_AGENTS_MCP_URL;
  const token = process.env.ACCORD_AGENTS_MCP_TOKEN;
  if (!url || !token) {
    // No app tools were granted for this run; exit quietly so agy reports the
    // server as unavailable instead of hanging.
    process.stderr.write("accord_agents MCP bridge: missing ACCORD_AGENTS_MCP_URL/ACCORD_AGENTS_MCP_TOKEN.\n");
    process.exit(1);
  }

  // Electron's process.stdin is always empty on Windows; the pipe itself is not.
  const input = process.platform === "win32" ? createReadStream("", { fd: 0 }) : process.stdin;
  let buffer = "";
  input.setEncoding("utf8");
  input.on("data", (chunk: string | Buffer) => {
    buffer += chunk;
    let newline = buffer.indexOf("\n");
    while (newline >= 0) {
      const line = buffer.slice(0, newline).trim();
      buffer = buffer.slice(newline + 1);
      if (line) {
        void forward(url, token, line);
      }
      newline = buffer.indexOf("\n");
    }
  });
  input.on("end", () => {
    process.exit(0);
  });
}

async function forward(url: string, token: string, line: string): Promise<void> {
  let message: unknown;
  try {
    message = JSON.parse(line);
  } catch {
    writeMessage({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } });
    return;
  }
  try {
    const responseText = await postJson(url, token, line);
    if (responseText === undefined) {
      return;
    }
    if (!responseText.trim()) {
      throw new Error("the app answered with an empty body");
    }
    const response = JSON.parse(responseText) as unknown;
    if (Array.isArray(response)) {
      for (const item of response) {
        writeMessage(item);
      }
      return;
    }
    writeMessage(response);
  } catch (error) {
    const text = error instanceof Error ? error.message : String(error);
    for (const id of requestIds(message)) {
      writeMessage({ jsonrpc: "2.0", id, error: { code: -32603, message: `AccordAgents MCP bridge request failed: ${text}` } });
    }
  }
}

/** The app's answer to one POST: undefined for 202/204 (nothing to answer),
 *  the body of any other 2xx. A body that breaks off before its end (a
 *  chunked body without its last chunk, one shorter than its Content-Length)
 *  rejects, never resolves as a shorter answer. */
function postJson(url: string, token: string, body: string): Promise<string | undefined> {
  return new Promise((resolve, reject) => {
    const request = http.request(
      url,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
          Authorization: `Bearer ${token}`
        },
        timeout: REQUEST_TIMEOUT_MS
      },
      (response) => {
        const chunks: Buffer[] = [];
        response.on("data", (chunk: Buffer) => chunks.push(chunk));
        response.on("error", () => reject(new Error(INCOMPLETE_RESPONSE)));
        response.on("close", () => {
          if (!response.complete) reject(new Error(INCOMPLETE_RESPONSE));
        });
        response.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          const status = response.statusCode ?? 0;
          if (status === 202 || status === 204) {
            resolve(undefined);
            return;
          }
          if (status >= 200 && status < 300) {
            resolve(text);
            return;
          }
          reject(new Error(`HTTP ${status}${text ? `: ${text.slice(0, 200)}` : ""}`));
        });
      }
    );
    request.on("timeout", () => {
      request.destroy(new Error("request timed out"));
    });
    request.on("error", reject);
    request.end(body);
  });
}

function writeMessage(message: unknown): void {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

/** The ids of the requests in a line: one request, or each one of a batch.
 *  Notifications have none and are never answered. */
function requestIds(message: unknown): unknown[] {
  return (Array.isArray(message) ? message : [message]).flatMap((item: unknown) =>
    item && typeof item === "object" && !Array.isArray(item) && "id" in item ? [(item as { id?: unknown }).id] : []
  );
}

if (require.main === module) {
  runGeminiMcpProxy();
}
