import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { access } from "node:fs/promises";
import { createServer } from "node:http";
import path from "node:path";
import test from "node:test";
import { geminiMcpProxyEntry } from "./cliAgents/gemini/mcpProxyConfig";

test("geminiMcpProxyEntry: prefers native Rust binary when present and falls back to Electron launcher", () => {
  const packagedNative = geminiMcpProxyEntry({
    isPackaged: true,
    resourcesPath: "/App/Contents/Resources",
    execPath: "/App/Contents/MacOS/AccordAgents",
    platform: "darwin",
    isExecutable: (candidate) => candidate === path.join("/App/Contents/Resources", "gemini-mcp-proxy", "accordagents-gemini-mcp-proxy")
  });
  assert.deepEqual(packagedNative, {
    command: path.join("/App/Contents/Resources", "gemini-mcp-proxy", "accordagents-gemini-mcp-proxy"),
    args: []
  });

  const windowsNative = geminiMcpProxyEntry({
    isPackaged: true,
    resourcesPath: "C:\\App\\resources",
    execPath: "C:\\App\\AccordAgents.exe",
    platform: "win32",
    isExecutable: (candidate) => candidate.endsWith("accordagents-gemini-mcp-proxy.exe")
  });
  assert.equal(windowsNative.command.endsWith("accordagents-gemini-mcp-proxy.exe"), true);
  assert.deepEqual(windowsNative.args, []);

  const fallback = geminiMcpProxyEntry({
    isPackaged: true,
    resourcesPath: "/App/Contents/Resources",
    execPath: "/App/Contents/MacOS/AccordAgents",
    defaultApp: false,
    platform: "darwin",
    isExecutable: () => false
  });
  assert.deepEqual(fallback, {
    command: "/App/Contents/MacOS/AccordAgents",
    args: ["--accordagents-gemini-mcp-proxy"]
  });
});

test("native Rust gemini-mcp-proxy forwards JSON-RPC, batches, 202/204, parse errors and HTTP errors", async (t) => {
  const binaryName = process.platform === "win32"
    ? "accordagents-gemini-mcp-proxy.exe"
    : "accordagents-gemini-mcp-proxy";
  const nativeBinary = path.resolve(process.cwd(), "dist", "gemini-mcp-proxy", binaryName);
  try {
    await access(nativeBinary);
  } catch {
    t.skip("native gemini-mcp-proxy binary not built");
    return;
  }

  let lastAuth = "";
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      lastAuth = String(request.headers.authorization ?? "");
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as { id?: unknown; method?: string };
      if (body.method === "notify") {
        response.writeHead(204);
        response.end();
        return;
      }
      if (body.method === "batch") {
        response.writeHead(200, { "Content-Type": "application/json", "Transfer-Encoding": "chunked" });
        response.write(JSON.stringify([{ jsonrpc: "2.0", id: "b1", result: 1 }, { jsonrpc: "2.0", id: "b2", result: 2 }]));
        response.end();
        return;
      }
      if (body.method === "fail") {
        response.writeHead(500, { "Content-Type": "text/plain" });
        response.end("boom");
        return;
      }
      if (body.method === "surrogates") {
        response.writeHead(200, { "Content-Type": "application/json" });
        // Valid emoji pair + lone high surrogate + lone high before \u0041 + lone low surrogate.
        response.end('{"jsonrpc":"2.0","id":"s1","result":{"text":"\\ud83d\\ude00|\\ud83d|\\ud83d\\u0041|\\ude00"}}');
        return;
      }
      response.writeHead(200, { "Content-Type": "application/json" });
      response.end(JSON.stringify({ jsonrpc: "2.0", id: body.id, result: { ok: true, method: body.method } }));
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address() as { port: number };
  const child = spawn(nativeBinary, [], {
    env: {
      ...process.env,
      ACCORD_AGENTS_MCP_URL: `http://127.0.0.1:${address.port}/mcp`,
      ACCORD_AGENTS_MCP_TOKEN: "rust-proxy-token"
    },
    stdio: ["pipe", "pipe", "pipe"]
  });

  const received: Array<Record<string, unknown>> = [];
  let buf = "";
  const waiters: Array<() => void> = [];
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk: string) => {
    buf += chunk;
    let nl = buf.indexOf("\n");
    while (nl >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (line) received.push(JSON.parse(line) as Record<string, unknown>);
      nl = buf.indexOf("\n");
    }
    while (waiters.length > 0) waiters.shift()?.();
  });
  const waitForCount = async (count: number) => {
    const deadline = Date.now() + 5_000;
    while (received.length < count) {
      if (Date.now() > deadline) throw new Error(`Expected ${count} responses, got ${received.length}`);
      await new Promise<void>((resolve) => {
        waiters.push(resolve);
        setTimeout(resolve, 50);
      });
    }
  };

  try {
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" })}\n`);
    await waitForCount(1);
    assert.deepEqual(received[0], { jsonrpc: "2.0", id: 1, result: { ok: true, method: "tools/list" } });
    assert.equal(lastAuth, "Bearer rust-proxy-token");

    child.stdin.write("not json\n");
    await waitForCount(2);
    assert.deepEqual(received[1], { jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } });

    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notify" })}\n`);
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: "f1", method: "fail" })}\n`);
    await waitForCount(3);
    assert.equal(received[2].id, "f1");
    assert.equal((received[2].error as { code: number; message: string }).code, -32603);
    assert.match((received[2].error as { message: string }).message, /HTTP 500: boom/);

    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 9, method: "batch" })}\n`);
    await waitForCount(5);
    assert.deepEqual(received.slice(3, 5), [
      { jsonrpc: "2.0", id: "b1", result: 1 },
      { jsonrpc: "2.0", id: "b2", result: 2 }
    ]);

    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: "s1", method: "surrogates" })}\n`);
    await waitForCount(6);
    assert.deepEqual(received[5], {
      jsonrpc: "2.0",
      id: "s1",
      result: { text: "😀|\uFFFD|\uFFFDA|\uFFFD" }
    });
  } finally {
    child.kill();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
