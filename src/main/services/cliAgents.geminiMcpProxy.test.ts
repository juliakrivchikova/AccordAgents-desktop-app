// One scenario suite for both stdio<->HTTP MCP proxies agy can be given: the
// Electron one (geminiMcpProxy.ts, run here by plain Node) and the native one
// (native/gemini-mcp-proxy/main.rs, built by `npm run build:gemini-mcp-proxy`).
// The app side is a raw TCP server, so a test decides every byte of the
// answer, including where it breaks off.
import assert from "node:assert/strict";
import { execFileSync, spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { createServer, type Socket } from "node:net";
import path from "node:path";
import { describe, test } from "node:test";

interface ProxyUnderTest {
  name: string;
  command: string;
  args: string[];
  /** Why it cannot run here. */
  missing?: string;
}

interface AppRequest {
  authorization: string;
  body: string;
  message: unknown;
}

type Respond = (request: AppRequest, socket: Socket) => void;

type JsonRpcMessage = Record<string, unknown> & { id?: unknown; error?: { code: number; message: string } };

const TOKEN = "proxy-test-token";
const FAILED = "AccordAgents MCP bridge request failed: ";
const NATIVE_BINARY = process.platform === "win32" ? "accordagents-gemini-mcp-proxy.exe" : "accordagents-gemini-mcp-proxy";

function proxiesUnderTest(): ProxyUnderTest[] {
  const native = path.resolve(__dirname, "..", "..", "..", "gemini-mcp-proxy", NATIVE_BINARY);
  return [
    { name: "Electron proxy", command: process.execPath, args: [path.join(__dirname, "geminiMcpProxy.js")] },
    {
      name: "native proxy",
      command: native,
      args: [],
      missing: existsSync(native) ? undefined : `${native} is not built (npm run build:gemini-mcp-proxy needs rustc)`
    }
  ];
}

// --- The app side ----------------------------------------------------------

class FakeApp {
  readonly requests: AppRequest[] = [];
  private readonly sockets = new Set<Socket>();
  private readonly server = createServer((socket) => this.accept(socket));
  private requestWaiters: Array<() => void> = [];

  constructor(private readonly respond: Respond) {}

  async start(): Promise<string> {
    this.server.listen(0, "127.0.0.1");
    await once(this.server, "listening");
    const address = this.server.address() as { port: number };
    return `http://127.0.0.1:${address.port}/mcp`;
  }

  requestsFor(id: unknown): AppRequest[] {
    return this.requests.filter((request) => idsOf(request.message).includes(id));
  }

  async waitForRequests(count: number): Promise<void> {
    const deadline = Date.now() + 5_000;
    while (this.requests.length < count) {
      if (Date.now() > deadline) throw new Error(`Expected ${count} requests at the app, got ${this.requests.length}`);
      await new Promise<void>((resolve) => {
        this.requestWaiters.push(resolve);
        setTimeout(resolve, 50);
      });
    }
  }

  async close(): Promise<void> {
    for (const socket of this.sockets) socket.destroy();
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }

  private accept(socket: Socket): void {
    this.sockets.add(socket);
    socket.on("close", () => this.sockets.delete(socket));
    socket.on("error", () => undefined);
    let buffer = Buffer.alloc(0);
    const onData = (chunk: Buffer): void => {
      buffer = Buffer.concat([buffer, chunk]);
      const headerEnd = buffer.indexOf("\r\n\r\n");
      if (headerEnd < 0) return;
      const head = buffer.subarray(0, headerEnd).toString("latin1");
      const length = Number(/\r\ncontent-length:\s*(\d+)/i.exec(head)?.[1] ?? 0);
      if (buffer.length < headerEnd + 4 + length) return;
      socket.off("data", onData);
      const body = buffer.subarray(headerEnd + 4, headerEnd + 4 + length).toString("utf8");
      const request: AppRequest = {
        authorization: /\r\nauthorization:\s*([^\r\n]*)/i.exec(head)?.[1] ?? "",
        body,
        message: JSON.parse(body) as unknown
      };
      this.requests.push(request);
      for (const waiter of this.requestWaiters.splice(0)) waiter();
      this.respond(request, socket);
    };
    socket.on("data", onData);
  }
}

function idsOf(message: unknown): unknown[] {
  return (Array.isArray(message) ? message : [message]).flatMap((item: unknown) =>
    item && typeof item === "object" && "id" in item ? [(item as { id?: unknown }).id] : []
  );
}

function methodOf(request: AppRequest): string {
  const message = request.message as { method?: unknown };
  return Array.isArray(request.message) ? "batch" : String(message.method ?? "");
}

function idOf(request: AppRequest): unknown {
  return (request.message as { id?: unknown }).id;
}

function head(status: number, headers: Record<string, string>): Buffer {
  const lines = Object.entries(headers).map(([name, value]) => `${name}: ${value}\r\n`).join("");
  return Buffer.from(`HTTP/1.1 ${status} Status\r\n${lines}Connection: close\r\n\r\n`, "latin1");
}

function withLength(status: number, body: string | Buffer, contentType = "application/json"): Buffer {
  const bytes = Buffer.from(body);
  return Buffer.concat([head(status, { "Content-Type": contentType, "Content-Length": String(bytes.length) }), bytes]);
}

function chunkedHead(): Buffer {
  return head(200, { "Content-Type": "application/json", "Transfer-Encoding": "chunked" });
}

function chunk(data: Buffer, extension = ""): Buffer {
  return Buffer.concat([Buffer.from(`${data.length.toString(16)}${extension}\r\n`, "latin1"), data, Buffer.from("\r\n", "latin1")]);
}

/** A complete chunked body, cut into pieces of at most `size` bytes. */
function chunked(body: string, size = Number.MAX_SAFE_INTEGER): Buffer {
  const bytes = Buffer.from(body);
  const pieces: Buffer[] = [];
  for (let offset = 0; offset < bytes.length; offset += size) pieces.push(chunk(bytes.subarray(offset, offset + size)));
  return Buffer.concat([chunkedHead(), ...pieces, Buffer.from("0\r\n\r\n", "latin1")]);
}

function answer(request: AppRequest, result: unknown): string {
  return JSON.stringify({ jsonrpc: "2.0", id: idOf(request), result });
}

// --- The proxy side --------------------------------------------------------

class ProxySession {
  readonly messages: JsonRpcMessage[] = [];
  readonly child: ChildProcessWithoutNullStreams;
  stderr = "";
  private stdout = "";
  private readonly exited: Promise<{ code: number | null; signal: NodeJS.Signals | null }>;

  constructor(proxy: ProxyUnderTest, env: NodeJS.ProcessEnv) {
    this.child = spawn(proxy.command, proxy.args, { env, stdio: ["pipe", "pipe", "pipe"] });
    this.exited = new Promise((resolve) => this.child.once("close", (code, signal) => resolve({ code, signal })));
    this.child.stdout.setEncoding("utf8");
    this.child.stdout.on("data", (text: string) => {
      this.stdout += text;
      let newline = this.stdout.indexOf("\n");
      while (newline >= 0) {
        const line = this.stdout.slice(0, newline).trim();
        this.stdout = this.stdout.slice(newline + 1);
        if (line) this.messages.push(JSON.parse(line) as JsonRpcMessage);
        newline = this.stdout.indexOf("\n");
      }
    });
    this.child.stderr.setEncoding("utf8");
    this.child.stderr.on("data", (text: string) => {
      this.stderr += text;
    });
    this.child.stdin.on("error", () => undefined);
  }

  send(message: unknown): void {
    this.child.stdin.write(`${typeof message === "string" ? message : JSON.stringify(message)}\n`);
  }

  async waitForMessages(count: number, timeoutMs = 5_000): Promise<JsonRpcMessage[]> {
    const deadline = Date.now() + timeoutMs;
    while (this.messages.length < count) {
      if (Date.now() > deadline) {
        throw new Error(`Expected ${count} messages from the proxy, got ${this.messages.length}: ${JSON.stringify(this.messages).slice(0, 500)}`);
      }
      await delay(20);
    }
    return this.messages.slice(0, count);
  }

  /** The proxy wrote nothing more for a while. */
  async assertQuiet(count: number): Promise<void> {
    await delay(300);
    assert.equal(this.messages.length, count, `unexpected messages: ${JSON.stringify(this.messages.slice(count)).slice(0, 500)}`);
  }

  messageFor(id: unknown): JsonRpcMessage {
    const message = this.messages.find((item) => item.id === id);
    assert.ok(message, `no message for id ${JSON.stringify(id)} in ${JSON.stringify(this.messages).slice(0, 500)}`);
    return message;
  }

  async exit(timeoutMs = 5_000): Promise<{ code: number | null; signal: NodeJS.Signals | null }> {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error("The proxy did not exit.")), timeoutMs);
    });
    try {
      return await Promise.race([this.exited, timeout]);
    } finally {
      clearTimeout(timer);
    }
  }

  async stop(): Promise<void> {
    if (this.child.exitCode === null && this.child.signalCode === null) {
      this.child.kill("SIGKILL");
      await this.exited;
    }
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function proxyEnv(url: string | undefined): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.ACCORD_AGENTS_MCP_URL;
  delete env.ACCORD_AGENTS_MCP_TOKEN;
  return url ? { ...env, ACCORD_AGENTS_MCP_URL: url, ACCORD_AGENTS_MCP_TOKEN: TOKEN } : env;
}

async function withProxy(
  proxy: ProxyUnderTest,
  respond: Respond,
  scenario: (session: ProxySession, app: FakeApp) => Promise<void>
): Promise<void> {
  const app = new FakeApp(respond);
  const url = await app.start();
  const session = new ProxySession(proxy, proxyEnv(url));
  try {
    await scenario(session, app);
  } finally {
    await session.stop();
    await app.close();
  }
}

function assertFailed(message: JsonRpcMessage, id: unknown, reason?: RegExp): void {
  assert.equal(message.jsonrpc, "2.0");
  assert.equal(message.id, id);
  assert.equal(message.error?.code, -32603);
  assert.ok(message.error?.message.startsWith(FAILED), message.error?.message);
  if (reason) assert.match(message.error?.message.slice(FAILED.length) ?? "", reason);
}

/** Lone UTF-16 surrogates as U+FFFD: the Electron proxy passes them on as
 *  JSON escapes, the native one as U+FFFD; agy decodes both the same way. */
function wellFormed(text: string): string {
  return text.replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, "�");
}

// --- Scenarios -------------------------------------------------------------

function scenarios(proxy: ProxyUnderTest): void {
  test("forwards one request with its bearer token and writes the app's answer", async () => {
    await withProxy(proxy, (request, socket) => {
      socket.end(chunked(answer(request, { ok: true, method: methodOf(request) })));
    }, async (session, app) => {
      const request = { jsonrpc: "2.0", id: 1, method: "tools/list" };
      session.send(request);
      assert.deepEqual(await session.waitForMessages(1), [{ jsonrpc: "2.0", id: 1, result: { ok: true, method: "tools/list" } }]);
      assert.equal(app.requests[0].authorization, `Bearer ${TOKEN}`);
      assert.deepEqual(app.requests[0].message, request);
    });
  });

  test("answers a line that is not JSON with a parse error and sends nothing", async () => {
    await withProxy(proxy, (_request, socket) => socket.destroy(), async (session, app) => {
      session.send("not json");
      assert.deepEqual(await session.waitForMessages(1), [{ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }]);
      assert.equal(app.requests.length, 0);
    });
  });

  test("a batch goes out as one request and each answer comes back on its own line", async () => {
    await withProxy(proxy, (_request, socket) => {
      socket.end(chunked(JSON.stringify([{ jsonrpc: "2.0", id: "b1", result: 1 }, { jsonrpc: "2.0", id: "b2", result: 2 }])));
    }, async (session, app) => {
      session.send([{ jsonrpc: "2.0", id: "b1", method: "tools/list" }, { jsonrpc: "2.0", id: "b2", method: "tools/list" }]);
      assert.deepEqual(await session.waitForMessages(2), [
        { jsonrpc: "2.0", id: "b1", result: 1 },
        { jsonrpc: "2.0", id: "b2", result: 2 }
      ]);
      assert.equal(app.requests.length, 1);
    });
  });

  test("notifications the app accepts with 202 or 204 get no answer", async () => {
    await withProxy(proxy, (request, socket) => {
      const method = methodOf(request);
      if (method === "notifications/initialized") socket.end(withLength(202, ""));
      else if (method === "notifications/cancelled") socket.end(head(204, {}));
      else socket.end(chunked(answer(request, { ok: true })));
    }, async (session, app) => {
      session.send({ jsonrpc: "2.0", method: "notifications/initialized" });
      session.send({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 1 } });
      await app.waitForRequests(2);
      session.send({ jsonrpc: "2.0", id: 3, method: "tools/list" });
      assert.deepEqual(await session.waitForMessages(1), [{ jsonrpc: "2.0", id: 3, result: { ok: true } }]);
      await session.assertQuiet(1);
    });
  });

  test("an HTTP error is a JSON-RPC error for each request and nothing for a notification", async () => {
    await withProxy(proxy, (request, socket) => {
      if (methodOf(request) === "batch") socket.end(withLength(503, "busy", "text/plain"));
      else if (idOf(request) === "f2") socket.end(withLength(401, ""));
      else socket.end(withLength(500, "boom", "text/plain"));
    }, async (session) => {
      session.send({ jsonrpc: "2.0", id: "f1", method: "tools/call" });
      session.send({ jsonrpc: "2.0", id: "f2", method: "tools/call" });
      session.send({ jsonrpc: "2.0", method: "notifications/initialized" });
      session.send([{ jsonrpc: "2.0", id: "f3", method: "tools/call" }, { jsonrpc: "2.0", method: "notifications/initialized" }]);
      await session.waitForMessages(3);
      await session.assertQuiet(3);
      assertFailed(session.messageFor("f1"), "f1", /^HTTP 500: boom$/);
      assertFailed(session.messageFor("f2"), "f2", /^HTTP 401$/);
      assertFailed(session.messageFor("f3"), "f3", /^HTTP 503: busy$/);
    });
  });

  test("an app that is not listening is a JSON-RPC error for the request", async () => {
    const closed = new FakeApp(() => undefined);
    const url = await closed.start();
    await closed.close();
    const session = new ProxySession(proxy, proxyEnv(url));
    try {
      session.send({ jsonrpc: "2.0", id: "down", method: "tools/list" });
      await session.waitForMessages(1);
      assertFailed(session.messageFor("down"), "down");
    } finally {
      await session.stop();
    }
  });

  test("Unicode survives both ways, also split inside a character across chunks", async () => {
    const text = "Привет, 世界 😀 é ✓";
    await withProxy(proxy, (request, socket) => {
      const params = (request.message as { params: { text: string } }).params;
      // Escaped forms too: a pair, a lone high and a lone low surrogate.
      const escaped = '"\\u00e9\\ud83d\\ude00|\\ud83d|\\ude00"';
      socket.end(chunked(`{"jsonrpc":"2.0","id":${JSON.stringify(idOf(request))},"result":{"text":${JSON.stringify(params.text)},"escaped":${escaped}}}`, 5));
    }, async (session, app) => {
      session.send({ jsonrpc: "2.0", id: "u1", method: "tools/call", params: { text } });
      const [message] = await session.waitForMessages(1);
      const result = message.result as { text: string; escaped: string };
      assert.equal(result.text, text);
      assert.equal(wellFormed(result.escaped), "é😀|�|�");
      assert.equal((app.requests[0].message as { params: { text: string } }).params.text, text);
    });
  });

  test("parallel requests are answered as the app answers them", async () => {
    await withProxy(proxy, (request, socket) => {
      const reply = (): void => {
        socket.end(chunked(answer(request, idOf(request))));
      };
      if (idOf(request) === "slow") setTimeout(reply, 400);
      else reply();
    }, async (session, app) => {
      session.send({ jsonrpc: "2.0", id: "slow", method: "tools/call" });
      await app.waitForRequests(1);
      session.send({ jsonrpc: "2.0", id: "fast", method: "tools/call" });
      const messages = await session.waitForMessages(2);
      assert.deepEqual(messages.map((message) => message.id), ["fast", "slow"]);
    });
  });

  test("a chunked answer in several chunks, with an extension and a trailer, arrives whole", async () => {
    await withProxy(proxy, (request, socket) => {
      const body = Buffer.from(answer(request, { parts: ["one", "two", "three"] }));
      socket.end(Buffer.concat([
        chunkedHead(),
        chunk(body.subarray(0, 7), ";name=value"),
        chunk(body.subarray(7, 20)),
        chunk(body.subarray(20)),
        Buffer.from("0\r\nX-Checksum: none\r\n\r\n", "latin1")
      ]));
    }, async (session) => {
      session.send({ jsonrpc: "2.0", id: "c1", method: "tools/call" });
      assert.deepEqual(await session.waitForMessages(1), [{ jsonrpc: "2.0", id: "c1", result: { parts: ["one", "two", "three"] } }]);
    });
  });

  test("an answer that breaks off is a JSON-RPC error, and the call is never sent again", async () => {
    await withProxy(proxy, (request, socket) => {
      const body = Buffer.from(answer(request, { content: [{ type: "text", text: "done" }] }));
      const cuts: Record<string, Buffer> = {
        "before-first-size": chunkedHead(),
        "between-chunks": Buffer.concat([chunkedHead(), chunk(body.subarray(0, 16))]),
        "inside-chunk": Buffer.concat([chunkedHead(), Buffer.from(`${body.length.toString(16)}\r\n`, "latin1"), body.subarray(0, 10)]),
        "short-body": Buffer.concat([head(200, { "Content-Type": "application/json", "Content-Length": String(body.length) }), body.subarray(0, 10)]),
        "inside-headers": Buffer.from("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\n", "latin1"),
        "no-answer": Buffer.alloc(0),
        "at-last-size": Buffer.concat([chunkedHead(), chunk(body), Buffer.from("0", "latin1")]),
        "inside-trailer": Buffer.concat([chunkedHead(), chunk(body), Buffer.from("0\r\nX-Trailer: 1", "latin1")])
      };
      socket.end(cuts[String(idOf(request) ?? "notification")] ?? chunkedHead());
    }, async (session, app) => {
      const ids = ["before-first-size", "between-chunks", "inside-chunk", "short-body", "inside-headers", "no-answer", "at-last-size", "inside-trailer"];
      for (const id of ids) session.send({ jsonrpc: "2.0", id, method: "tools/call", params: { name: "app_chat_send_message" } });
      session.send({ jsonrpc: "2.0", method: "notifications/initialized" });
      await session.waitForMessages(ids.length);
      await session.assertQuiet(ids.length);
      for (const id of ids) {
        assertFailed(session.messageFor(id), id);
        assert.equal(app.requestsFor(id).length, 1, `${id} was sent ${app.requestsFor(id).length} times`);
      }
    });
  });

  test("an empty 200 body is an error for a request and nothing for a notification", async () => {
    await withProxy(proxy, (request, socket) => {
      socket.end(idOf(request) === "e2" ? Buffer.concat([chunkedHead(), Buffer.from("0\r\n\r\n", "latin1")]) : withLength(200, ""));
    }, async (session) => {
      session.send({ jsonrpc: "2.0", id: "e1", method: "tools/call" });
      session.send({ jsonrpc: "2.0", id: "e2", method: "tools/call" });
      session.send({ jsonrpc: "2.0", method: "notifications/initialized" });
      await session.waitForMessages(2);
      await session.assertQuiet(2);
      assertFailed(session.messageFor("e1"), "e1", /empty body/);
      assertFailed(session.messageFor("e2"), "e2", /empty body/);
    });
  });

  test("a large answer arrives whole, in many chunks", async () => {
    const text = "0123456789abcdef✓".repeat(256 * 1024);
    await withProxy(proxy, (request, socket) => {
      socket.end(chunked(answer(request, { text }), 64 * 1024));
    }, async (session) => {
      session.send({ jsonrpc: "2.0", id: "big", method: "tools/call" });
      const [message] = await session.waitForMessages(1, 20_000);
      assert.equal((message.result as { text: string }).text, text);
    });
  });

  test("the end of stdin stops the proxy: a call in flight is not resent and an unfinished line is dropped", async () => {
    await withProxy(proxy, (request, socket) => {
      if (idOf(request) !== "in-flight") socket.end(chunked(answer(request, true)));
    }, async (session, app) => {
      session.send({ jsonrpc: "2.0", id: "in-flight", method: "tools/call" });
      await app.waitForRequests(1);
      session.child.stdin.end(JSON.stringify({ jsonrpc: "2.0", id: "unfinished", method: "tools/list" }));
      assert.deepEqual(await session.exit(), { code: 0, signal: null });
      assert.equal(app.requests.length, 1);
      assert.equal(app.requestsFor("in-flight").length, 1);
    });
  });

  test("without the app's address and token it exits with an error", async () => {
    const session = new ProxySession(proxy, proxyEnv(undefined));
    try {
      const { code } = await session.exit();
      assert.equal(code, 1);
      assert.match(session.stderr, /missing ACCORD_AGENTS_MCP_URL\/ACCORD_AGENTS_MCP_TOKEN/);
    } finally {
      await session.stop();
    }
  });
}

for (const proxy of proxiesUnderTest()) {
  if (proxy.missing && process.env.ACCORDAGENTS_REQUIRE_GEMINI_MCP_PROXY === "1") {
    test(`${proxy.name} is built`, () => {
      assert.fail(proxy.missing);
    });
    continue;
  }
  describe(proxy.name, { skip: proxy.missing }, () => {
    scenarios(proxy);
    if (proxy.args.length === 0) {
      test("--self-check answers without the app's address", () => {
        const output = execFileSync(proxy.command, ["--self-check"], { env: proxyEnv(undefined), encoding: "utf8", timeout: 5_000 });
        assert.equal(output.trim(), "accordagents-gemini-mcp-proxy ok");
      });
    }
  });
}
