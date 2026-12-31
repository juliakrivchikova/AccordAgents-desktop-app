// Compiles the native stdio<->HTTP MCP proxy (native/gemini-mcp-proxy/main.rs)
// into dist/gemini-mcp-proxy, so an Antigravity CLI (`agy`) run starts a small
// program (~2 MB of memory) instead of a whole Electron process (~220 MB).
//
// It is built with plain `rustc`: no crates, offline, about a second. Only a
// verified binary stays in dist: it is built for this platform and
// architecture, answers its `--self-check`, and its stamp names the source,
// the rustc, the platform, the architecture and the flags it was built from.
// A build that is skipped or fails removes the binary and stamp it would
// replace, so packaging (forge.config.ts) never ships a stale one and the app
// uses the Electron proxy (src/main/services/geminiMcpProxy.ts) instead. A
// release build (CI, or ACCORDAGENTS_REQUIRE_GEMINI_MCP_PROXY=1) fails
// instead, so a release never ships without it.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, realpathSync } from "node:fs";
import { chmod, copyFile, mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

// What main.rs prints for SELF_CHECK_ARG; the app (mcpProxyConfig.ts) and the
// release check (verify-release.mjs) expect the same answer.
export const SELF_CHECK_ARG = "--self-check";
export const SELF_CHECK_TOKEN = "accordagents-gemini-mcp-proxy ok";
const SELF_CHECK_TIMEOUT_MS = 10_000;
const RUST_TARGETS = {
  "darwin-arm64": "aarch64-apple-darwin",
  "darwin-x64": "x86_64-apple-darwin",
  "win32-x64": "x86_64-pc-windows-msvc",
  "win32-arm64": "aarch64-pc-windows-msvc",
  "linux-x64": "x86_64-unknown-linux-gnu",
  "linux-arm64": "aarch64-unknown-linux-gnu"
};

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const sourcePath = path.join(repoRoot, "native", "gemini-mcp-proxy", "main.rs");
const outDir = path.join(repoRoot, "dist", "gemini-mcp-proxy");
const binaryName = process.platform === "win32"
  ? "accordagents-gemini-mcp-proxy.exe"
  : "accordagents-gemini-mcp-proxy";
const outBinary = path.join(outDir, binaryName);
const outStamp = path.join(outDir, `${binaryName}.stamp`);
const required = process.env.CI === "true" || process.env.ACCORDAGENTS_REQUIRE_GEMINI_MCP_PROXY === "1";

function log(message) {
  console.log(`[build-gemini-mcp-proxy] ${message}`);
}

export function rustTarget(platform, arch) {
  return RUST_TARGETS[`${platform}-${arch}`];
}

export function rustcFlags(target) {
  return [
    "--edition=2021",
    "--target", target,
    "-C", "opt-level=s",
    "-C", "codegen-units=1",
    "-C", "panic=abort",
    "-C", "strip=symbols",
    // MSVC links the C runtime from VCRUNTIME140.dll by default, which a clean
    // Windows PC does not have: the program would not start there, and the app
    // would still pick it. Linked in, it needs only system DLLs
    // (windows-release.yml checks its imports with dumpbin).
    ...(target.endsWith("-windows-msvc") ? ["-C", "target-feature=+crt-static"] : [])
  ];
}

export function findRustc() {
  const candidates = [
    process.env.RUSTC,
    "rustc",
    path.join(os.homedir(), ".cargo", "bin", process.platform === "win32" ? "rustc.exe" : "rustc"),
    "/opt/homebrew/bin/rustc",
    "/usr/local/bin/rustc"
  ].filter(Boolean);
  for (const candidate of candidates) {
    const probe = spawnSync(candidate, ["-vV"], { encoding: "utf8", windowsHide: true });
    if (!probe.error && probe.status === 0 && probe.stdout.trim()) {
      return { command: candidate, version: probe.stdout.trim().split(/\r?\n/).map((line) => line.trim()).join("; ") };
    }
  }
  return undefined;
}

/** Undefined when the binary answered its self-check, else why not. */
export function selfCheckFailure(binary) {
  const result = spawnSync(binary, [SELF_CHECK_ARG], { encoding: "utf8", timeout: SELF_CHECK_TIMEOUT_MS, windowsHide: true });
  if (result.error) return result.error.message;
  if (result.status !== 0) return `it exited with ${result.status ?? result.signal}`;
  const answer = (result.stdout ?? "").trim();
  return answer === SELF_CHECK_TOKEN ? undefined : `it answered ${JSON.stringify(answer.slice(0, 80))}`;
}

async function readStamp() {
  return existsSync(outStamp) ? (await readFile(outStamp, "utf8")).trim() : undefined;
}

async function main() {
  const target = rustTarget(process.platform, process.arch);
  if (!target) {
    throw new Error(`no Rust target is known for ${process.platform}-${process.arch}.`);
  }
  const rustc = findRustc();
  if (!rustc) {
    throw new Error("rustc was not found. Install Rust (https://rustup.rs) and build again.");
  }
  const flags = rustcFlags(target);
  const stamp = JSON.stringify({
    source: createHash("sha256").update(await readFile(sourcePath)).digest("hex"),
    rustc: rustc.version,
    platform: process.platform,
    arch: process.arch,
    flags
  });
  if (existsSync(outBinary) && await readStamp() === stamp && selfCheckFailure(outBinary) === undefined) {
    log(`up to date (${binaryName})`);
    return;
  }

  await rm(outDir, { recursive: true, force: true });
  // Built outside dist, so nothing rustc leaves beside the program (a .pdb on
  // Windows) is packaged, and dist never holds an unchecked binary.
  const workDir = await mkdtemp(path.join(os.tmpdir(), "accordagents-gemini-mcp-proxy-"));
  try {
    const built = path.join(workDir, binaryName);
    const result = spawnSync(rustc.command, [sourcePath, ...flags, "-o", built], { encoding: "utf8", windowsHide: true });
    if (result.error) throw result.error;
    if (result.status !== 0) {
      throw new Error(`rustc failed (${result.status}):\n${result.stderr || result.stdout}`);
    }
    if (process.platform !== "win32") await chmod(built, 0o755);
    const failure = selfCheckFailure(built);
    if (failure) {
      throw new Error(`the built proxy failed its self-check: ${failure}`);
    }
    await mkdir(outDir, { recursive: true });
    await copyFile(built, outBinary);
    if (process.platform !== "win32") await chmod(outBinary, 0o755);
    // Last: a stamp exists only beside a binary that passed.
    await writeFile(outStamp, `${stamp}\n`, "utf8");
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
  const info = await stat(outBinary);
  log(`built ${binaryName} for ${target} (${(info.size / 1024).toFixed(0)} KB)`);
}

// Run as a script; imported (by its test), it only lends its helpers.
function runAsScript() {
  try {
    return realpathSync(process.argv[1] ?? "") === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (runAsScript()) {
  try {
    await main();
  } catch (error) {
    await rm(outDir, { recursive: true, force: true });
    const message = error instanceof Error ? error.message : String(error);
    if (!required) {
      console.warn(`[build-gemini-mcp-proxy] WARNING: the native Antigravity MCP proxy is left out of this build, so the app uses the Electron proxy: ${message}`);
    } else {
      console.error(`[build-gemini-mcp-proxy] ${message}`);
      process.exit(1);
    }
  }
}
