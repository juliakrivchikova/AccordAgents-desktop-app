// Which proxy agy is given: the native one only when it answers its
// self-check, else the app's Electron binary in proxy mode. The native
// binary is played here by small shell scripts.
import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { geminiMcpProxyEntry, nativeGeminiMcpProxyPath } from "./cliAgents";

const ELECTRON = "/App/Contents/MacOS/AccordAgents";
const POSIX_ONLY = process.platform === "win32" ? "the stand-in proxies are shell scripts" : false;

async function packagedApp(t: test.TestContext): Promise<{ resources: string; binary: string; runs: string }> {
  const resources = await mkdtemp(path.join(tmpdir(), "accordagents-proxy-entry-"));
  t.after(() => rm(resources, { recursive: true, force: true }));
  const binary = nativeGeminiMcpProxyPath({ isPackaged: true, resourcesPath: resources });
  assert.ok(binary);
  return { resources, binary, runs: path.join(resources, "runs.log") };
}

/** A stand-in for the native proxy: logs each run, then behaves as told. */
async function writeStandIn(binary: string, runs: string, behavior: string): Promise<void> {
  await rm(path.dirname(binary), { recursive: true, force: true });
  await mkdir(path.dirname(binary), { recursive: true });
  await writeFile(binary, `#!/bin/sh\necho run >> ${JSON.stringify(runs)}\n${behavior}\n`);
  await chmod(binary, 0o755);
}

async function runCount(runs: string): Promise<number> {
  try {
    return (await readFile(runs, "utf8")).split("\n").filter(Boolean).length;
  } catch {
    return 0;
  }
}

// macOS scans a freshly written executable before its first run, which took
// hundreds of milliseconds while other test files ran.
function packagedOptions(resources: string, logs: Array<{ binary: string; reason: string }>, selfCheckTimeoutMs = 10_000) {
  return {
    isPackaged: true,
    resourcesPath: resources,
    execPath: ELECTRON,
    defaultApp: false,
    selfCheckTimeoutMs,
    onNativeUnavailable: (binary: string, reason: string) => logs.push({ binary, reason })
  };
}

const electronEntry = { command: ELECTRON, args: ["--accordagents-gemini-mcp-proxy"] };

test("nativeGeminiMcpProxyPath: beside the asar when packaged, in dist when run from source", () => {
  assert.equal(
    nativeGeminiMcpProxyPath({ isPackaged: true, resourcesPath: "/App/Contents/Resources", platform: "darwin" }),
    "/App/Contents/Resources/gemini-mcp-proxy/accordagents-gemini-mcp-proxy"
  );
  assert.equal(
    nativeGeminiMcpProxyPath({ isPackaged: true, resourcesPath: "C:\\App\\resources", platform: "win32" }),
    "C:\\App\\resources\\gemini-mcp-proxy\\accordagents-gemini-mcp-proxy.exe"
  );
  assert.equal(
    nativeGeminiMcpProxyPath({ isPackaged: false, appPath: "/repo", platform: "darwin" }),
    "/repo/dist/gemini-mcp-proxy/accordagents-gemini-mcp-proxy"
  );
  assert.equal(nativeGeminiMcpProxyPath({ isPackaged: true, platform: "darwin" }), undefined);
  assert.equal(nativeGeminiMcpProxyPath({ isPackaged: false, appPath: " ", platform: "darwin" }), undefined);
});

test("geminiMcpProxyEntry: a native proxy that answers its self-check is chosen, checked once per binary", { skip: POSIX_ONLY }, async (t) => {
  const { resources, binary, runs } = await packagedApp(t);
  await writeStandIn(binary, runs, 'echo "accordagents-gemini-mcp-proxy ok"');
  const logs: Array<{ binary: string; reason: string }> = [];
  assert.deepEqual(await geminiMcpProxyEntry(packagedOptions(resources, logs)), { command: binary, args: [] });
  assert.deepEqual(await geminiMcpProxyEntry(packagedOptions(resources, logs)), { command: binary, args: [] });
  assert.equal(await runCount(runs), 1);
  assert.deepEqual(logs, []);
});

test("geminiMcpProxyEntry: a native proxy that answers wrongly, fails or hangs falls back to Electron, logged once", { skip: POSIX_ONLY }, async (t) => {
  const cases = [
    { behavior: 'echo "something else"', reason: /answered "something else"/ },
    // A Windows binary without its C runtime fails like this before main().
    { behavior: "exit 127", reason: /Command failed/ },
    { behavior: "exec sleep 30", reason: /no answer within 1500 ms/, timeoutMs: 1_500 }
  ];
  for (const { behavior, reason, timeoutMs } of cases) {
    const { resources, binary, runs } = await packagedApp(t);
    await writeStandIn(binary, runs, behavior);
    const logs: Array<{ binary: string; reason: string }> = [];
    assert.deepEqual(await geminiMcpProxyEntry(packagedOptions(resources, logs, timeoutMs)), electronEntry, behavior);
    assert.deepEqual(await geminiMcpProxyEntry(packagedOptions(resources, logs, timeoutMs)), electronEntry, behavior);
    await new Promise((resolve) => setImmediate(resolve));
    // Checked once (a hanging stand-in may be killed before it logs its run).
    assert.ok(await runCount(runs) <= 1, behavior);
    assert.equal(logs.length, 1, behavior);
    assert.equal(logs[0].binary, binary);
    assert.match(logs[0].reason, reason);
  }
});

test("geminiMcpProxyEntry: a native proxy that cannot even be started falls back to Electron, logged", { skip: POSIX_ONLY }, async (t) => {
  const { resources, binary } = await packagedApp(t);
  await mkdir(path.dirname(binary), { recursive: true });
  await writeFile(binary, Buffer.from([0xcf, 0xfa, 0xed, 0xfe, 0x0c, 0x00, 0x00, 0x01]));
  await chmod(binary, 0o755);
  const logs: Array<{ binary: string; reason: string }> = [];
  assert.deepEqual(await geminiMcpProxyEntry(packagedOptions(resources, logs)), electronEntry);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(logs.length, 1);
});

test("geminiMcpProxyEntry: a replaced native proxy is checked again", { skip: POSIX_ONLY }, async (t) => {
  const { resources, binary, runs } = await packagedApp(t);
  const logs: Array<{ binary: string; reason: string }> = [];
  await writeStandIn(binary, runs, "exit 1");
  assert.deepEqual(await geminiMcpProxyEntry(packagedOptions(resources, logs)), electronEntry);
  await writeStandIn(binary, runs, 'echo "accordagents-gemini-mcp-proxy ok"');
  const later = new Date(Date.now() + 5_000);
  await utimes(binary, later, later);
  assert.deepEqual(await geminiMcpProxyEntry(packagedOptions(resources, logs)), { command: binary, args: [] });
  assert.equal(await runCount(runs), 2);
});

test("geminiMcpProxyEntry: a missing or non-executable native proxy falls back to Electron", { skip: POSIX_ONLY }, async (t) => {
  const { resources, binary, runs } = await packagedApp(t);
  const logs: Array<{ binary: string; reason: string }> = [];
  assert.deepEqual(await geminiMcpProxyEntry(packagedOptions(resources, logs)), electronEntry);
  assert.equal(logs.length, 0, "a proxy that was not built is not worth a log line");

  await writeStandIn(binary, runs, 'echo "accordagents-gemini-mcp-proxy ok"');
  await chmod(binary, 0o644);
  assert.deepEqual(await geminiMcpProxyEntry(packagedOptions(resources, logs)), electronEntry);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(await runCount(runs), 0);
  assert.equal(logs.length, 1);
  assert.match(logs[0].reason, /EACCES/);
});

test("geminiMcpProxyEntry: run from source without a built proxy, agy gets Electron with the app folder", async (t) => {
  const appPath = await mkdtemp(path.join(tmpdir(), "accordagents-proxy-entry-app-"));
  t.after(() => rm(appPath, { recursive: true, force: true }));
  assert.deepEqual(await geminiMcpProxyEntry({
    isPackaged: false,
    appPath,
    execPath: "/repo/node_modules/electron/dist/Electron",
    defaultApp: true,
    defaultAppPath: appPath
  }), { command: "/repo/node_modules/electron/dist/Electron", args: [path.resolve(appPath), "--accordagents-gemini-mcp-proxy"] });
});
