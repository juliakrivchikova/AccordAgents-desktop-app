// Drives `grok agent stdio` over ACP the way AccordAgents does (grokAcpProcess.ts,
// acpAgentProcess.ts): initialize with clientType "extension" and no fs/terminal,
// session/new or session/resume with `_meta` modes, session/prompt per message.
// Runs one scenario and writes the whole JSON-RPC exchange (synthetic sessions
// only) to a transcript.
//
//   node acp-driver.mjs <scenario.json> <transcript.jsonl>
//
// scenario: { cwd, grokArgs: [...], env: {...}, steps: [ step, ... ] }
// steps:
//   { "op": "new", "meta": {...} }                    -> session/new (id kept)
//   { "op": "resume" | "load", "sessionId": "..." }   -> session/resume | session/load
//   { "op": "config", "configId": "model", "value": "..." }
//   { "op": "prompt", "blocks": [...] }               -> session/prompt, waits for its result
//   { "op": "request", "method": "...", "params": {...} }
// Grok's own requests are answered: permissions with the first allow option,
// `_x.ai/ask_user_question` with scenario.answers[question] (else the last option),
// plan approval with "abandoned".
import { spawn } from "node:child_process";
import { readFileSync, writeFileSync, appendFileSync } from "node:fs";

const [scenarioPath, transcriptPath] = process.argv.slice(2);
const scenario = JSON.parse(readFileSync(scenarioPath, "utf8"));
writeFileSync(transcriptPath, "");
const log = (direction, message) => appendFileSync(transcriptPath, `${JSON.stringify({ t: Date.now(), direction, message })}\n`);

const child = spawn(scenario.grok ?? "grok", [...(scenario.grokArgs ?? []), "agent", ...(scenario.agentArgs ?? []), "stdio"], {
  cwd: scenario.cwd,
  env: { ...process.env, ...(scenario.env ?? {}) },
  stdio: ["pipe", "pipe", "pipe"]
});
let stderr = "";
child.stderr.on("data", (chunk) => { stderr += chunk; });

let nextId = 0;
const pending = new Map();
let buffer = "";
let sessionId = scenario.sessionId;
const summary = { steps: [], requestsFromGrok: {}, notifications: {} };

function send(message) {
  log("out", message);
  child.stdin.write(`${JSON.stringify(message)}\n`);
}

function request(method, params) {
  const id = ++nextId;
  send({ jsonrpc: "2.0", id, method, params });
  return new Promise((resolve, reject) => pending.set(id, { resolve, reject }));
}

function answerGrok(message) {
  const { id, method, params } = message;
  summary.requestsFromGrok[method] = (summary.requestsFromGrok[method] ?? 0) + 1;
  if (method === "session/request_permission") {
    const option = (params.options ?? []).find((item) => String(item.kind ?? "").startsWith("allow")) ?? params.options?.[0];
    return send({ jsonrpc: "2.0", id, result: { outcome: { outcome: "selected", optionId: option?.optionId } } });
  }
  if (method === "_x.ai/ask_user_question" || method === "x.ai/ask_user_question") {
    const inner = params?.questions ? params : params?.params ?? {};
    const answers = {};
    for (const question of inner.questions ?? []) {
      const options = (question.options ?? []).map((item) => item.label);
      answers[question.question] = [scenario.answers?.[question.question] ?? scenario.defaultAnswer ?? options[options.length - 1]];
    }
    return send({ jsonrpc: "2.0", id, result: { outcome: "accepted", answers } });
  }
  if (method === "_x.ai/exit_plan_mode" || method === "x.ai/exit_plan_mode") {
    return send({ jsonrpc: "2.0", id, result: { outcome: "abandoned" } });
  }
  send({ jsonrpc: "2.0", id, error: { code: -32601, message: `probe client does not handle ${method}` } });
}

child.stdout.on("data", (chunk) => {
  buffer += chunk;
  for (let end = buffer.indexOf("\n"); end >= 0; end = buffer.indexOf("\n")) {
    const line = buffer.slice(0, end).trim();
    buffer = buffer.slice(end + 1);
    if (!line) continue;
    let message;
    try { message = JSON.parse(line); } catch { log("in-raw", line); continue; }
    log("in", message);
    if (message.method && message.id !== undefined) answerGrok(message);
    else if (message.method) {
      const kind = message.params?.update?.sessionUpdate ?? "";
      const key = `${message.method}${kind ? `:${kind}` : ""}`;
      summary.notifications[key] = (summary.notifications[key] ?? 0) + 1;
    } else if (pending.has(message.id)) {
      const waiting = pending.get(message.id);
      pending.delete(message.id);
      if (message.error) waiting.reject(Object.assign(new Error(message.error.message), { rpc: message.error }));
      else waiting.resolve(message.result);
    }
  }
});

const exited = new Promise((resolve) => child.on("exit", (code, signal) => resolve({ code, signal })));

async function run() {
  const initialized = await request("initialize", {
    protocolVersion: 1,
    clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
    clientInfo: { name: "AccordAgents", version: "1" },
    _meta: { clientType: "extension" }
  });
  summary.initialize = {
    protocolVersion: initialized?.protocolVersion,
    agentCapabilities: initialized?.agentCapabilities,
    agentVersion: initialized?._meta?.agentVersion,
    metaKeys: Object.keys(initialized?._meta ?? {})
  };
  for (const step of scenario.steps) {
    const record = { op: step.op };
    try {
      if (step.op === "new") {
        const result = await request("session/new", { cwd: scenario.cwd, mcpServers: [], _meta: step.meta ?? {} });
        sessionId = result.sessionId;
        record.sessionId = sessionId;
        record.models = result.models?.currentModelId;
        record.window = result.models?.availableModels?.find((model) => model.modelId === result.models?.currentModelId)?._meta?.totalContextTokens;
      } else if (step.op === "resume" || step.op === "load") {
        sessionId = step.sessionId ?? sessionId;
        const result = await request(`session/${step.op}`, { sessionId, cwd: scenario.cwd, mcpServers: [], _meta: step.meta ?? {} });
        record.sessionId = sessionId;
        record.models = result?.models?.currentModelId;
      } else if (step.op === "config") {
        await request("session/set_config_option", { sessionId, configId: step.configId, value: step.value });
        record.value = step.value;
      } else if (step.op === "prompt") {
        const result = await request("session/prompt", { sessionId, prompt: step.blocks });
        record.stopReason = result?.stopReason;
        record.totalTokens = result?._meta?.totalTokens;
      } else if (step.op === "request") {
        const result = await request(step.method, { sessionId, ...(step.params ?? {}) });
        record.resultKeys = result && typeof result === "object" ? Object.keys(result) : result;
        if (step.keepResult) record.result = result;
      }
    } catch (error) {
      record.error = error.rpc ?? error.message;
      if (step.stopOnError !== false) {
        summary.steps.push(record);
        break;
      }
    }
    summary.steps.push(record);
  }
}

const timeout = setTimeout(() => {
  summary.timedOut = true;
  child.kill("SIGTERM");
}, scenario.timeoutMs ?? 240_000);

try {
  await run();
} catch (error) {
  summary.fatal = error.rpc ?? error.message;
}
clearTimeout(timeout);
child.stdin.end();
child.kill("SIGTERM");
summary.exit = await exited;
summary.sessionId = sessionId;
summary.stderrTail = stderr.slice(-600);
process.stdout.write(`${JSON.stringify(summary, null, 1)}\n`);
