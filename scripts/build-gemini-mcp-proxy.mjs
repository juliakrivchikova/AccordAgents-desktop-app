// Compiles the tiny native Rust stdio<->HTTP MCP proxy binary into
// dist/gemini-mcp-proxy so Antigravity CLI (`agy`) runs do not spawn a full
// Electron/Chromium process (~220 MB RAM each).
//
// Builds with pure `rustc` (zero external crates, offline, <1s). A local
// checkout without `rustc` skips with a warning and falls back to the
// Electron `--accordagents-gemini-mcp-proxy` entrypoint; CI or
// `ACCORDAGENTS_REQUIRE_GEMINI_MCP_PROXY=1` fails fast.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { chmod, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const sourcePath = path.join(repoRoot, "native", "gemini-mcp-proxy", "main.rs");
const outDir = path.join(repoRoot, "dist", "gemini-mcp-proxy");
const binaryName = process.platform === "win32"
  ? "accordagents-gemini-mcp-proxy.exe"
  : "accordagents-gemini-mcp-proxy";
const outBinary = path.join(outDir, binaryName);
const outStamp = path.join(outDir, `${binaryName}.stamp`);
const required = process.env.CI === "true" || process.env.ACCORDAGENTS_REQUIRE_GEMINI_MCP_PROXY === "1";

function findRustc() {
  const candidates = [
    process.env.RUSTC,
    "rustc",
    path.join(os.homedir(), ".cargo", "bin", process.platform === "win32" ? "rustc.exe" : "rustc"),
    "/opt/homebrew/bin/rustc",
    "/usr/local/bin/rustc"
  ].filter(Boolean);
  for (const candidate of candidates) {
    const probe = spawnSync(candidate, ["--version"], { encoding: "utf8" });
    if (!probe.error && probe.status === 0) {
      return { command: candidate, version: (probe.stdout ?? "").trim() };
    }
  }
  return undefined;
}

async function main() {
  const rustc = findRustc();
  if (!rustc) {
    const message = "[build-gemini-mcp-proxy] rustc not found; skipping native proxy binary (will fall back to Electron launcher).";
    if (required) {
      throw new Error(message);
    }
    console.warn(message);
    return;
  }

  const source = await readFile(sourcePath);
  const sourceHash = createHash("sha256").update(source).digest("hex").slice(0, 16);
  const stamp = `${process.platform}-${process.arch} ${rustc.version} ${sourceHash}`;
  if (existsSync(outBinary) && existsSync(outStamp)) {
    const existing = (await readFile(outStamp, "utf8")).trim();
    if (existing === stamp) {
      console.log(`[build-gemini-mcp-proxy] up to date (${binaryName})`);
      return;
    }
  }

  await rm(outDir, { recursive: true, force: true });
  await mkdir(outDir, { recursive: true });

  const args = [
    sourcePath,
    "-O",
    "-C", "opt-level=s",
    "-C", "strip=symbols",
    "-C", "panic=abort",
    "-o", outBinary
  ];
  const result = spawnSync(rustc.command, args, { encoding: "utf8" });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`rustc failed (${result.status}):\n${result.stderr || result.stdout}`);
  }
  if (process.platform !== "win32") {
    await chmod(outBinary, 0o755);
  }
  await writeFile(outStamp, `${stamp}\n`, "utf8");
  const info = await stat(outBinary);
  console.log(`[build-gemini-mcp-proxy] built ${binaryName} (${(info.size / 1024).toFixed(0)} KB)`);
}

await main();
