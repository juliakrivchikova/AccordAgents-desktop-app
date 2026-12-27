#!/usr/bin/env node
// Runs the files a packaged app starts besides its desktop main process, from
// the package itself, and checks each one works: the terminal host, the
// project file filter, the window's preload, and agy's MCP bridge (the app run
// with --accordagents-gemini-mcp-proxy). The native process supervisor has its
// own check (verify-packaged-native-process.mjs, macOS).
//
// The packaged executable starts the desktop, and with it the updater, for
// anything but its helper switches. So only the MCP bridge runs through the
// packaged executable; the terminal host, the filter and the preload run in a
// small Electron program (packaged-entries-driver.cjs) on this checkout's
// Electron, the one the package was made with. It loads them from a copy of
// the package's resources in a temporary directory, where a module missing
// from the package cannot be found in a node_modules further up.
//
// Usage: node scripts/verify-packaged-entries.mjs <path/to/App.app | packaged Windows folder>

import { spawn } from "node:child_process";
import { once } from "node:events";
import { cp, mkdtemp, rm } from "node:fs/promises";
import { existsSync, readFileSync } from "node:fs";
import http from "node:http";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const driver = path.join(rootDir, "scripts", "packaged-entries-driver.cjs");
const RESULT_PREFIX = "PACKAGED_ENTRIES_RESULT ";
const DRIVER_TIMEOUT_MS = 90_000;
const BRIDGE_TIMEOUT_MS = 30_000;
const isWindows = process.platform === "win32";
// Only what a login session provides: release credentials must not reach
// what runs here.
const sessionEnvNames = isWindows
  ? ["PATH", "PATHEXT", "SystemRoot", "SystemDrive", "windir", "ComSpec", "USERPROFILE", "HOMEDRIVE", "HOMEPATH",
    "APPDATA", "LOCALAPPDATA", "TEMP", "TMP", "USERNAME", "ProgramData", "ProgramFiles", "NUMBER_OF_PROCESSORS", "PROCESSOR_ARCHITECTURE"]
  : ["PATH", "HOME", "TMPDIR", "USER", "LOGNAME", "SHELL", "LANG"];

function sessionEnv(extra = {}) {
  const env = Object.fromEntries(sessionEnvNames.filter((name) => process.env[name] !== undefined).map((name) => [name, process.env[name]]));
  return { ...env, ...extra };
}

function packageLayout(appPath) {
  const productName = JSON.parse(readFileSync(path.join(rootDir, "package.json"), "utf8")).productName ?? "AccordAgents";
  return isWindows
    ? { resourcesDir: path.join(appPath, "resources"), executable: path.join(appPath, `${productName}.exe`) }
    : { resourcesDir: path.join(appPath, "Contents", "Resources"), executable: path.join(appPath, "Contents", "MacOS", productName) };
}

async function copyResources(resourcesDir, temporary) {
  const copy = path.join(temporary, "resources");
  await cp(path.join(resourcesDir, "app.asar"), path.join(copy, "app.asar"));
  if (existsSync(path.join(resourcesDir, "app.asar.unpacked"))) {
    await cp(path.join(resourcesDir, "app.asar.unpacked"), path.join(copy, "app.asar.unpacked"), { recursive: true });
  }
  return copy;
}

async function runDriver(resourcesCopy, temporary) {
  const electron = createRequire(path.join(rootDir, "package.json"))("electron");
  const child = spawn(electron, [driver, resourcesCopy, path.join(temporary, "driver-profile")], {
    stdio: ["ignore", "pipe", "pipe"],
    env: sessionEnv()
  });
  let output = "";
  child.stdout.on("data", (chunk) => { output += chunk.toString("utf8"); });
  child.stderr.on("data", (chunk) => { output += chunk.toString("utf8"); });
  const timer = setTimeout(() => child.kill("SIGKILL"), DRIVER_TIMEOUT_MS);
  try {
    await once(child, "exit");
  } finally {
    clearTimeout(timer);
  }
  const line = output.split(/\r?\n/).find((text) => text.startsWith(RESULT_PREFIX));
  if (!line) {
    throw new Error(`The packaged entries check gave no result (exit ${child.exitCode ?? child.signalCode}):\n${output.trim().split(/\r?\n/).slice(-20).join("\n")}`);
  }
  return JSON.parse(line.slice(RESULT_PREFIX.length));
}

/** agy's MCP bridge as the app starts it when it has no native one: the
 *  packaged executable with the proxy switch, a JSON-RPC line through it to a
 *  local MCP endpoint and the answer back. */
async function runMcpBridge(executable, temporary) {
  const token = `packaged-check-${process.pid}`;
  const server = http.createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => { body += chunk; });
    request.on("end", () => {
      if (request.headers.authorization !== `Bearer ${token}`) {
        response.writeHead(401).end();
        return;
      }
      const message = JSON.parse(body);
      response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id: message.id, result: { echoed: message.method } }));
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const child = spawn(executable, ["--accordagents-gemini-mcp-proxy", `--user-data-dir=${path.join(temporary, "bridge-profile")}`], {
    stdio: ["pipe", "pipe", "pipe"],
    env: sessionEnv({
      ACCORD_AGENTS_MCP_URL: `http://127.0.0.1:${server.address().port}/mcp`,
      ACCORD_AGENTS_MCP_TOKEN: token
    })
  });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (chunk) => { stdout += chunk.toString("utf8"); });
  child.stderr.on("data", (chunk) => { stderr += chunk.toString("utf8"); });
  const exited = once(child, "exit");
  const timer = setTimeout(() => child.kill("SIGKILL"), BRIDGE_TIMEOUT_MS);
  try {
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 7, method: "tools/list" })}\n`);
    const deadline = Date.now() + BRIDGE_TIMEOUT_MS;
    // On Windows Electron itself prints one empty line before anything else.
    const printed = () => isWindows ? stdout.replace(/^\r?\n/, "") : stdout;
    while (!printed().includes("\n") && Date.now() < deadline && child.exitCode === null) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    const answer = printed().split("\n")[0];
    let reply;
    try {
      reply = JSON.parse(answer);
    } catch {
      throw new Error(`agy's MCP bridge gave no answer (${answer || "nothing"})${stderr ? `: ${stderr.trim().slice(-500)}` : ""}`);
    }
    if (reply.id !== 7 || reply.result?.echoed !== "tools/list") {
      throw new Error(`agy's MCP bridge answered ${answer}`);
    }
    child.stdin.end();
    const [code] = await exited;
    if (code !== 0) throw new Error(`agy's MCP bridge exited with ${code} when its input ended`);
  } finally {
    clearTimeout(timer);
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    server.close();
  }
  return "a JSON-RPC request went through it and back";
}

export async function runPackagedEntries(appPath) {
  const { resourcesDir, executable } = packageLayout(appPath);
  for (const required of [path.join(resourcesDir, "app.asar"), executable]) {
    if (!existsSync(required)) throw new Error(`Not a packaged app: ${required} is missing.`);
  }
  const temporary = await mkdtemp(path.join(os.tmpdir(), "accordagents-packaged-entries-"));
  try {
    const results = await runDriver(await copyResources(resourcesDir, temporary), temporary);
    try {
      results.mcpBridge = { ok: true, detail: await runMcpBridge(executable, temporary) };
    } catch (error) {
      results.mcpBridge = { ok: false, detail: error instanceof Error ? error.message : String(error) };
    }
    const failed = Object.entries(results).filter(([, result]) => !result.ok);
    if (failed.length > 0) {
      throw new Error(`Packaged entries failed:\n${failed.map(([name, result]) => `- ${name}: ${result.detail}`).join("\n")}`);
    }
    return results;
  } finally {
    await rm(temporary, { recursive: true, force: true, maxRetries: 3 });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (!process.argv[2]) {
    console.error("Usage: node scripts/verify-packaged-entries.mjs <path/to/App.app | packaged Windows folder>");
    process.exit(1);
  }
  try {
    const results = await runPackagedEntries(path.resolve(process.argv[2]));
    for (const [name, result] of Object.entries(results)) console.log(`PASS: ${name}: ${result.detail}`);
  } catch (error) {
    console.error(`FAIL: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}
