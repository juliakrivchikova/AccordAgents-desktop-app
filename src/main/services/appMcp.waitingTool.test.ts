import assert from "node:assert/strict";
import http from "node:http";
import test from "node:test";
import { APP_CHAT_GET_CONTEXT_TOOL, APP_CONNECTOR_SIGN_IN_TOOL, APP_TOOL_PERMISSION_TOOL, AppMcpService } from "./appMcp";
import { appMcpParts } from "./appMcp/test/appMcpParts";
import { APP_TOOL_CALL_LIMIT_MS, CONNECTOR_CALL_LIMIT_MS } from "./appMcp/toolCalls";

const GRANT = {
  conversationId: "c1", participantId: "p1", roleConfigId: "r1", roleConfigVersion: 1, capabilities: ["permissions.request" as const, "permissions.prompt" as const, "connectors.sign-in" as const]
};

function post(url: string, token: string, body: unknown, accept: string): Promise<{ response: http.IncomingMessage; request: http.ClientRequest }> {
  return new Promise((resolve, reject) => {
    const request = http.request(url, {
      method: "POST",
      headers: { "content-type": "application/json", accept, authorization: `Bearer ${token}` }
    }, (response) => resolve({ response, request }));
    request.on("error", reject);
    request.end(JSON.stringify(body));
  });
}

function call(id: number, progressToken?: number) {
  return { jsonrpc: "2.0", id, method: "tools/call", params: { name: APP_CONNECTOR_SIGN_IN_TOOL, arguments: { connector: "claude.ai Sentry" }, ...(progressToken !== undefined ? { _meta: { progressToken } } : {}) } };
}

test("a call that waits for the User answers as a stream: progress while it waits, then its result", async () => {
  const service = new AppMcpService();
  appMcpParts(service).mcpServer.waitingProgressMs = 20;
  let release!: () => void;
  service.setConnectorSignInHandler(() => new Promise((resolve) => { release = () => resolve({ status: "connected" }); }));
  await service.start();
  try {
    const connection = service.issueToken(GRANT)!;
    const { response } = await post(connection.url, connection.token, call(7, 3), "application/json, text/event-stream");
    assert.equal(response.headers["content-type"], "text/event-stream", "headers go out at once, so the CLI's 60 s wait for an answer never runs out");
    let text = "";
    response.setEncoding("utf8");
    response.on("data", (chunk: string) => { text += chunk; });
    while (!text.includes("notifications/progress")) await new Promise((resolve) => setTimeout(resolve, 10));
    release();
    await new Promise((resolve) => response.on("end", resolve));
    const events = text.split("\n\n").filter((block) => block.startsWith("event: message")).map((block) => JSON.parse(block.slice(block.indexOf("data: ") + 6)));
    assert.ok(events.some((event) => event.method === "notifications/progress" && event.params.progressToken === 3));
    const answer = events.at(-1);
    assert.equal(answer.id, 7);
    assert.match(answer.result.content[0].text, /"status": ?"connected"/);
  } finally {
    await service.stop();
  }
});

test("the CLI giving up on a waiting call aborts the wait", async () => {
  const service = new AppMcpService();
  appMcpParts(service).mcpServer.waitingProgressMs = 20;
  let aborted!: () => void;
  const abortedSeen = new Promise<void>((resolve) => { aborted = resolve; });
  service.setConnectorSignInHandler((_actor, _request, signal) => new Promise((resolve) => {
    signal?.addEventListener("abort", () => { aborted(); resolve({ status: "expired" }); });
  }));
  await service.start();
  try {
    const connection = service.issueToken(GRANT)!;
    const { request, response } = await post(connection.url, connection.token, call(8), "application/json, text/event-stream");
    response.resume();
    request.destroy();
    await abortedSeen;
  } finally {
    await service.stop();
  }
});

test("the wait of a client that takes only JSON (Antigravity's) ends with its connection too", { timeout: 5_000 }, async () => {
  const service = new AppMcpService();
  let asked!: () => void;
  const open = new Promise<void>((resolve) => { asked = resolve; });
  const aborted = new Promise<void>((resolve) => {
    service.setConnectorSignInHandler((_actor, _request, signal) => new Promise((settle) => {
      asked();
      signal?.addEventListener("abort", () => { resolve(); settle({ status: "expired" }); });
    }));
  });
  await service.start();
  try {
    const connection = service.issueToken(GRANT)!;
    const request = http.request(connection.url, {
      method: "POST", headers: { "content-type": "application/json", accept: "application/json", authorization: `Bearer ${connection.token}` }
    });
    request.on("error", () => undefined);
    request.end(JSON.stringify(call(10)));
    await open;
    request.destroy();
    await aborted;
  } finally {
    await service.stop();
  }
});

test("a client that takes only JSON gets a plain JSON answer", async () => {
  const service = new AppMcpService();
  service.setConnectorSignInHandler(async () => ({ status: "connected" }));
  await service.start();
  try {
    const connection = service.issueToken(GRANT)!;
    const { response } = await post(connection.url, connection.token, call(9), "application/json");
    assert.match(String(response.headers["content-type"]), /application\/json/);
    let text = "";
    response.setEncoding("utf8");
    for await (const chunk of response) text += chunk;
    assert.equal(JSON.parse(text).id, 9);
  } finally {
    await service.stop();
  }
});

test("Claude Code's permission prompt waits as a stream too, and its CLI giving up aborts the wait (the card is then expired)", async () => {
  const service = new AppMcpService();
  appMcpParts(service).mcpServer.waitingProgressMs = 20;
  let seen: AbortSignal | undefined;
  const aborted = new Promise<void>((resolve) => {
    service.setToolPermissionHandler((_actor, _request, signal) => new Promise((settle) => {
      seen = signal;
      signal?.addEventListener("abort", () => { resolve(); settle({ behavior: "deny", message: "gone" }); });
    }));
  });
  await service.start();
  try {
    const connection = service.issueToken(GRANT)!;
    const body = { jsonrpc: "2.0", id: 11, method: "tools/call", params: { name: APP_TOOL_PERMISSION_TOOL, arguments: { tool_name: "Bash", input: { command: "ls" } }, _meta: { progressToken: 5 } } };
    const { request, response } = await post(connection.url, connection.token, body, "application/json, text/event-stream");
    assert.equal(response.headers["content-type"], "text/event-stream", "answered as a stream: Claude Code's 60 s wait for a plain answer never runs out");
    let text = "";
    response.setEncoding("utf8");
    response.on("data", (chunk: string) => { text += chunk; });
    while (!text.includes("notifications/progress")) await new Promise((resolve) => setTimeout(resolve, 10));
    assert.ok(seen && !seen.aborted);
    request.destroy();
    await aborted;
  } finally {
    await service.stop();
  }
});

test("a notifications/cancelled for a waiting call ends its wait, as the stream closing does", async () => {
  const service = new AppMcpService();
  appMcpParts(service).mcpServer.waitingProgressMs = 20;
  const aborted = new Promise<void>((resolve) => {
    service.setToolPermissionHandler((_actor, _request, signal) => new Promise((settle) => {
      signal?.addEventListener("abort", () => { resolve(); settle({ behavior: "deny", message: "gone" }); });
    }));
  });
  await service.start();
  try {
    const connection = service.issueToken(GRANT)!;
    const body = { jsonrpc: "2.0", id: 21, method: "tools/call", params: { name: APP_TOOL_PERMISSION_TOOL, arguments: { tool_name: "Bash", input: { command: "ls" } } } };
    const { response } = await post(connection.url, connection.token, body, "application/json, text/event-stream");
    response.resume();
    const cancel = await post(connection.url, connection.token, { jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 21, reason: "timeout" } }, "application/json, text/event-stream");
    cancel.response.resume();
    await aborted;
  } finally {
    await service.stop();
  }
});

test("a waiting call is still cancelled by its id once the member's grant was updated", { timeout: 5_000 }, async () => {
  const service = new AppMcpService();
  let gone!: () => void;
  const aborted = new Promise<void>((resolve) => { gone = resolve; });
  service.setConnectorSignInHandler((_actor, request, signal) => new Promise((settle) => {
    signal?.addEventListener("abort", () => {
      if (JSON.stringify(request).includes("Sentry")) gone();
      settle({ status: "expired" });
    });
  }));
  await service.start();
  try {
    const { url, token } = service.issueToken(GRANT)!;
    (await post(url, token, call(31), "text/event-stream")).response.resume();
    // Another request: JSON-RPC tells 31 from "31".
    const other = { ...call(31), id: "31", params: { name: APP_CONNECTOR_SIGN_IN_TOOL, arguments: { connector: "claude.ai Linear" } } };
    const { request } = await post(url, token, other, "text/event-stream");
    service.updateToken(token, { ...GRANT, runId: "next" });
    (await post(url, token, { jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 31 } }, "text/event-stream")).response.resume();
    await aborted;
    request.destroy();
  } finally {
    await service.stop();
  }
});

test("Claude Code's permission prompt waits as long as a question card; every other app tool still ends at its old limit", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const service = new AppMcpService();
  const parts = appMcpParts(service) as unknown as { toolCalls: { callTool(actor: unknown, params: unknown): Promise<unknown> } };
  service.setConnectorSignInHandler(() => new Promise(() => undefined));
  service.setToolPermissionHandler(() => new Promise(() => undefined));
  service.setChatContextHandler(() => new Promise(() => undefined));
  const actor = { ...GRANT, capabilities: ["permissions.request", "permissions.prompt", "connectors.sign-in"] };
  const signIn = parts.toolCalls.callTool(actor, { name: APP_CONNECTOR_SIGN_IN_TOOL, arguments: { connector: "x" } });
  const prompt = parts.toolCalls.callTool(actor, { name: APP_TOOL_PERMISSION_TOOL, arguments: { tool_name: "AskUserQuestion", input: {} } });
  let promptSettled = false;
  void prompt.then(() => { promptSettled = true; }, () => { promptSettled = true; });
  const context = parts.toolCalls.callTool(actor, { name: APP_CHAT_GET_CONTEXT_TOOL, arguments: {} });
  let signInSettled = false;
  void signIn.catch(() => { signInSettled = true; });
  t.mock.timers.tick(APP_TOOL_CALL_LIMIT_MS);
  await assert.rejects(context, /did not finish app_chat_get_context within 35 minutes/);
  assert.equal(signInSettled, false, "a new server's card, then its sign-in's: two waits");
  t.mock.timers.tick(CONNECTOR_CALL_LIMIT_MS - APP_TOOL_CALL_LIMIT_MS);
  await assert.rejects(signIn, /did not finish app_connector_sign_in within 65 minutes/);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(promptSettled, false, "the permission prompt is not cut: a question waits as long as the turn may run");
});
