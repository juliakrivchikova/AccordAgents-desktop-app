// Shared helpers: the capture proxy as a child process, the probe's temp folders,
// and the list of threads a probe created (so cleanup.mjs can delete exactly those).
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const HERE = path.dirname(fileURLToPath(import.meta.url));
export const FIXTURE_DIR = path.resolve(HERE, "..");
export const WORK_ROOT = "/tmp/provider-switch-step0/codex";
export const CREATED_THREADS_FILE = path.join(WORK_ROOT, "created-threads.json");
// MCP servers named in the User's config.toml, switched off for the probe's child processes only.
export const USER_MCP_SERVERS = ["context7", "openaiDeveloperDocs", "node_repl", "computer-use"];

export function workDir(name) {
  const dir = path.join(WORK_ROOT, name);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function rememberThread(threadId, purpose) {
  const list = fs.existsSync(CREATED_THREADS_FILE) ? JSON.parse(fs.readFileSync(CREATED_THREADS_FILE, "utf8")) : [];
  list.push({ threadId, purpose, at: new Date().toISOString() });
  fs.mkdirSync(WORK_ROOT, { recursive: true });
  fs.writeFileSync(CREATED_THREADS_FILE, JSON.stringify(list, null, 2));
}

export async function startProxy({ outDir, mode = "forward", mockText }) {
  const child = spawn(process.execPath, [path.join(HERE, "proxy.mjs"), "--out", outDir, "--mode", mode, ...(mockText ? ["--mock-text", mockText] : [])], { stdio: ["ignore", "pipe", "inherit"] });
  const port = await new Promise((resolve, reject) => {
    child.stdout.on("data", (chunk) => {
      const match = /PORT=(\d+)/.exec(chunk.toString());
      if (match) resolve(Number(match[1]));
    });
    child.on("exit", (code) => reject(new Error(`proxy exited ${code}`)));
  });
  return {
    port,
    baseUrl: `http://127.0.0.1:${port}/backend-api/codex`,
    outDir,
    close: () => child.kill("SIGTERM")
  };
}

export function capturedRequests(outDir) {
  return fs.readdirSync(outDir)
    .filter((name) => /-request(-compact)?\.json$/.test(name))
    .sort()
    .map((name) => ({ name, body: JSON.parse(fs.readFileSync(path.join(outDir, name), "utf8")) }));
}
