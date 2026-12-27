// Minimal client for `codex app-server --listen stdio://`, framed the way
// AccordAgents frames it (src/main/services/cliAgents/codex/appServer/appServerConnection.ts):
// one JSON object per line, `{ method, id, params }`, no `jsonrpc` field.
import { spawn } from "node:child_process";
import readline from "node:readline";

export function startAppServer({ configArgs = [], extraArgs = [], cwd, env = process.env, onStderr } = {}) {
  const args = ["app-server", ...configArgs.flatMap((value) => ["-c", value]), ...extraArgs, "--listen", "stdio://"];
  const child = spawn("codex", args, { cwd, env, stdio: ["pipe", "pipe", "pipe"] });
  let nextId = 1;
  const pending = new Map();
  const notifications = [];
  const waiters = new Set();
  const requestHandlers = new Map();

  const deliver = (message) => {
    notifications.push(message);
    for (const waiter of [...waiters]) {
      if (waiter.predicate(message)) {
        waiters.delete(waiter);
        clearTimeout(waiter.timer);
        waiter.resolve(message);
      }
    }
  };

  readline.createInterface({ input: child.stdout }).on("line", (line) => {
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      return;
    }
    if (message.id !== undefined && message.method === undefined) {
      const entry = pending.get(message.id);
      if (!entry) return;
      pending.delete(message.id);
      if (message.error) entry.reject(Object.assign(new Error(message.error.message ?? "rpc error"), { rpc: message.error }));
      else entry.resolve(message.result);
      return;
    }
    if (message.id !== undefined && message.method) {
      const handler = requestHandlers.get(message.method);
      Promise.resolve(handler ? handler(message.params) : undefined).then(
        (result) => {
          const reply = result === undefined
            ? { id: message.id, error: { code: -32601, message: `probe client does not handle ${message.method}` } }
            : { id: message.id, result };
          child.stdin.write(`${JSON.stringify(reply)}\n`);
        }
      );
      deliver({ ...message, serverRequest: true });
      return;
    }
    if (message.method) deliver(message);
  });
  child.stderr.on("data", (chunk) => onStderr?.(chunk.toString()));

  const exited = new Promise((resolve) => child.on("exit", (code, signal) => resolve({ code, signal })));

  return {
    child,
    notifications,
    exited,
    onRequest(method, handler) {
      requestHandlers.set(method, handler);
    },
    request(method, params, timeoutMs = 180_000) {
      const id = nextId++;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(new Error(`${method} timed out after ${timeoutMs} ms`));
        }, timeoutMs);
        pending.set(id, {
          resolve: (value) => { clearTimeout(timer); resolve(value); },
          reject: (error) => { clearTimeout(timer); reject(error); }
        });
        child.stdin.write(`${JSON.stringify({ method, id, params })}\n`);
      });
    },
    waitFor(predicate, timeoutMs = 300_000, { includePast = true } = {}) {
      if (includePast) {
        const found = notifications.find(predicate);
        if (found) return Promise.resolve(found);
      }
      return new Promise((resolve, reject) => {
        const waiter = { predicate, resolve };
        waiter.timer = setTimeout(() => {
          waiters.delete(waiter);
          reject(new Error("timed out waiting for app-server notification"));
        }, timeoutMs);
        waiters.add(waiter);
      });
    },
    async close() {
      child.stdin.end();
      const timer = setTimeout(() => child.kill("SIGTERM"), 5_000);
      await exited;
      clearTimeout(timer);
    }
  };
}

export async function initialize(server) {
  return server.request("initialize", {
    clientInfo: { name: "accordagents", title: "AccordAgents", version: "0.1.0" },
    capabilities: { experimentalApi: true, requestAttestation: false, optOutNotificationMethods: [] }
  });
}

// thread/start as AccordAgents sends it (src/main/services/cliAgents/codex/appServerParams.ts,
// codexAppServerThreadStartParams) for a chat member with no model of its own, persisted.
export function accordThreadStartParams({ cwd, sandbox = "read-only", developerInstructions = null }) {
  return {
    model: null,
    cwd,
    approvalPolicy: "never",
    approvalsReviewer: null,
    sandbox,
    config: { web_search: "disabled" },
    developerInstructions,
    ephemeral: false,
    experimentalRawEvents: false,
    persistExtendedHistory: false
  };
}

export function accordThreadResumeParams({ threadId, cwd, sandbox = "read-only" }) {
  return {
    threadId,
    model: null,
    cwd,
    approvalPolicy: "never",
    approvalsReviewer: null,
    sandbox,
    config: { web_search: "disabled" },
    developerInstructions: null,
    excludeTurns: true,
    persistExtendedHistory: false
  };
}

// turn/start as AccordAgents sends it (appServerTurns.ts + codexRuns.codexCollaborationMode).
export function accordTurnStartParams({ threadId, text, images = [], model, effort = null, mode = "default" }) {
  return {
    threadId,
    effort,
    input: [
      ...(text ? [{ type: "text", text, text_elements: [] }] : []),
      ...images.map((path) => ({ type: "localImage", path }))
    ],
    ...(model ? { collaborationMode: { mode, settings: { model, reasoning_effort: mode === "plan" ? null : effort, developer_instructions: null } } } : {})
  };
}

export async function runTurn(server, params, timeoutMs = 600_000) {
  const started = await server.request("turn/start", params);
  const turnId = started?.turn?.id;
  const completed = await server.waitFor(
    (message) => message.method === "turn/completed" && message.params?.turn?.id === turnId,
    timeoutMs
  );
  return { turnId, completed: completed.params };
}

// Options the probes pass to every child app-server: no change to the User's files,
// only this process's settings. Memories off so synthetic threads never feed her
// memory store; hooks and MCP servers off so her own hooks and tools do not run
// on synthetic prompts (none of them changes how history is stored or sent).
export function probeConfigArgs({ baseUrl, mcpServers = [] } = {}) {
  return [
    ...(baseUrl ? [`openai_base_url="${baseUrl}"`] : []),
    "features.memories=false",
    "features.hooks=false",
    ...mcpServers.map((name) => `mcp_servers.${name}.enabled=false`)
  ];
}
