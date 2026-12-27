import { spawnSync } from "node:child_process";
import { accessSync, constants as fsConstants, existsSync, statSync } from "node:fs";
import path from "node:path";
import process from "node:process";

// Antigravity's MCP bridge runs from the app's resources, outside the asar
// (scripts/build-gemini-mcp-proxy.mjs). An app without a working one starts a
// whole Electron process for every agy run instead. Checked on the signed
// build before anything is published, and again on the released app.
export function packagedGeminiMcpProxyProblem(appPath, platform = process.platform) {
  const proxy = platform === "win32"
    ? path.join(appPath, "resources", "gemini-mcp-proxy", "accordagents-gemini-mcp-proxy.exe")
    : path.join(appPath, "Contents", "Resources", "gemini-mcp-proxy", "accordagents-gemini-mcp-proxy");
  if (!existsSync(proxy) || !statSync(proxy).isFile()) {
    return `Packaged app is missing the native Antigravity MCP proxy: ${proxy}`;
  }
  if (platform !== "win32") {
    try {
      accessSync(proxy, fsConstants.X_OK);
    } catch {
      return `The packaged native Antigravity MCP proxy is not executable: ${proxy}`;
    }
  }
  // The answer native/gemini-mcp-proxy/main.rs gives to --self-check.
  const check = spawnSync(proxy, ["--self-check"], { encoding: "utf8", timeout: 10_000, windowsHide: true });
  const answer = (check.stdout ?? "").trim();
  if (check.error || check.status !== 0 || answer !== "accordagents-gemini-mcp-proxy ok") {
    const reason = check.error?.message ?? (check.status !== 0 ? `exit ${check.status ?? check.signal}` : `answer ${JSON.stringify(answer.slice(0, 80))}`);
    return `The packaged native Antigravity MCP proxy failed its self-check (${reason}): ${proxy}`;
  }

  return undefined;
}
