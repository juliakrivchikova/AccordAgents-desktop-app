// Minimal ACP stdio client for step-0 probes of `agy acp` (no AccordAgents code).
// Usage: import { startAcp } from "./acpClient.mjs";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";

export function startAcp({ args = [], cwd, env = {}, log = () => {}, onRequest } = {}) {
  const child = spawn("agy", ["acp", ...args], { cwd, env: { ...process.env, ...env }, stdio: ["pipe", "pipe", "pipe"] });
  let nextId = 1;
  const pending = new Map();
  const notifications = [];
  const listeners = new Set();
  const stderr = [];
  child.stderr.on("data", (chunk) => stderr.push(chunk.toString()));
  createInterface({ input: child.stdout }).on("line", (line) => {
    let message;
    try { message = JSON.parse(line); } catch { log({ raw: line }); return; }
    if (message.id !== undefined && (message.result !== undefined || message.error !== undefined) && pending.has(message.id)) {
      const { resolve, reject } = pending.get(message.id);
      pending.delete(message.id);
      log({ dir: "in", id: message.id, result: message.result, error: message.error });
      if (message.error) reject(Object.assign(new Error(message.error.message), { code: message.error.code, data: message.error.data }));
      else resolve(message.result);
      return;
    }
    if (message.method && message.id !== undefined) {
      log({ dir: "in-request", id: message.id, method: message.method, params: message.params });
      Promise.resolve(onRequest ? onRequest(message) : undefined).then((result) => {
        write({ jsonrpc: "2.0", id: message.id, result: result ?? null });
      });
      return;
    }
    notifications.push(message);
    log({ dir: "in-note", method: message.method, params: message.params });
    for (const listener of listeners) listener(message);
  });
  function write(message) {
    child.stdin.write(`${JSON.stringify(message)}\n`);
  }
  function request(method, params, timeoutMs = 300000) {
    const id = nextId++;
    log({ dir: "out", id, method, params });
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { pending.delete(id); reject(new Error(`timeout ${method}`)); }, timeoutMs);
      pending.set(id, {
        resolve: (value) => { clearTimeout(timer); resolve(value); },
        reject: (error) => { clearTimeout(timer); reject(error); }
      });
      write({ jsonrpc: "2.0", id, method, params });
    });
  }
  function notify(method, params) {
    log({ dir: "out-note", method, params });
    write({ jsonrpc: "2.0", method, params });
  }
  function close() {
    child.stdin.end();
    return new Promise((resolve) => {
      const timer = setTimeout(() => { child.kill("SIGTERM"); }, 5000);
      child.on("exit", (code) => { clearTimeout(timer); resolve(code); });
    });
  }
  return { child, request, notify, notifications, onNotification: (fn) => listeners.add(fn), close, stderr };
}

export async function initialize(acp) {
  return acp.request("initialize", {
    protocolVersion: 1,
    clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false }
  });
}
