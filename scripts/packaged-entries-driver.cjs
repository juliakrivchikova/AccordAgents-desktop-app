// The Electron program verify-packaged-entries.mjs runs: it starts the
// packaged terminal host, project file filter and window preload from the
// resources directory it is given, the way the app starts them, and prints
// one result line. It loads nothing else of the app and never shows a window.
//
// Usage: electron scripts/packaged-entries-driver.cjs <resources dir> <profile dir>
const { app, BrowserWindow, utilityProcess } = require("electron");
const os = require("node:os");
const path = require("node:path");
const { Worker } = require("node:worker_threads");

const RESULT_PREFIX = "PACKAGED_ENTRIES_RESULT ";
const STEP_TIMEOUT_MS = 20_000;
const [resourcesDir, profileDir] = process.argv.slice(-2);
const packagedMain = path.join(resourcesDir, "app.asar", "dist", "main");

app.setPath("userData", profileDir);
if (process.platform === "darwin") app.setActivationPolicy("prohibited");
app.disableHardwareAcceleration();
app.on("window-all-closed", () => undefined);

function withTimeout(promise, label) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`${label} did not answer within ${STEP_TIMEOUT_MS / 1000}s`)), STEP_TIMEOUT_MS); })
  ]).finally(() => clearTimeout(timer));
}

async function terminalHost() {
  const host = utilityProcess.fork(path.join(packagedMain, "main", "terminal", "terminalHost.js"), [], {
    serviceName: "AccordAgents Terminal (packaged check)",
    stdio: ["ignore", "ignore", "pipe"]
  });
  let stderr = "";
  host.stderr?.on("data", (chunk) => { stderr += chunk.toString("utf8"); });
  const windows = process.platform === "win32";
  const exitCode = 3;
  const finished = new Promise((resolve, reject) => {
    let created = false;
    host.on("message", (message) => {
      if (message.type === "created") created = true;
      else if (message.type === "create-failed") reject(new Error(`the terminal host could not start a shell: ${message.error}`));
      else if (message.type === "exit") {
        if (!created) reject(new Error("the terminal host reported an exit before the shell started"));
        else if (message.exitCode !== exitCode) reject(new Error(`the shell exited with ${message.exitCode}, not ${exitCode}`));
        else resolve();
      }
    });
    host.on("exit", (code) => reject(new Error(`the terminal host exited (${code})${stderr ? `: ${stderr.trim()}` : ""}`)));
  });
  host.postMessage({
    type: "create",
    terminalId: "packaged-check",
    shell: windows ? process.env.ComSpec || "cmd.exe" : "/bin/sh",
    args: windows ? ["/d", "/c", `exit ${exitCode}`] : ["-c", `exit ${exitCode}`],
    cwd: os.tmpdir(),
    env: { ...process.env },
    cols: 80,
    rows: 24
  });
  try {
    await withTimeout(finished, "the terminal host");
  } finally {
    host.removeAllListeners("exit");
    host.kill();
  }
  return "a shell started and exited through node-pty";
}

async function filterWorker() {
  const worker = new Worker(path.join(packagedMain, "main", "services", "projectTree", "filterWorker.js"));
  try {
    const reply = new Promise((resolve, reject) => {
      worker.once("message", resolve);
      worker.once("error", reject);
      worker.once("exit", (code) => reject(new Error(`the filter exited (${code})`)));
    });
    worker.postMessage({ type: "index", key: "packaged-check", paths: ["README.md", "src/main/launcher.ts", "src/renderer/App.tsx"] });
    worker.postMessage({ type: "match", id: 1, key: "packaged-check", query: "launcher", limit: 10 });
    const answer = await withTimeout(reply, "the file filter");
    if (!answer.ok || !JSON.stringify(answer.matches).includes("src/main/launcher.ts")) {
      throw new Error(`the file filter answered ${JSON.stringify(answer)}`);
    }
  } finally {
    await worker.terminate();
  }
  return "it found a file in a list";
}

async function preload() {
  const window = new BrowserWindow({
    show: false,
    webPreferences: {
      preload: path.join(packagedMain, "preload", "index.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });
  try {
    let preloadError;
    window.webContents.on("preload-error", (_event, _path, error) => { preloadError = error; });
    await withTimeout(window.loadURL("data:text/html,<title>packaged check</title>"), "the preload window");
    const bridge = await window.webContents.executeJavaScript(
      "({ type: typeof window.consensus, methods: window.consensus ? Object.keys(window.consensus).length : 0, getAppVersion: typeof window.consensus?.getAppVersion })"
    );
    if (preloadError) throw new Error(`the preload failed: ${preloadError.message ?? preloadError}`);
    if (bridge.type !== "object" || bridge.getAppVersion !== "function") {
      throw new Error(`the preload exposed no bridge: ${JSON.stringify(bridge)}`);
    }
    return `the window got its bridge (${bridge.methods} methods)`;
  } finally {
    window.destroy();
  }
}

async function run() {
  const results = {};
  for (const [name, check] of Object.entries({ terminalHost, filterWorker, preload })) {
    try {
      results[name] = { ok: true, detail: await check() };
    } catch (error) {
      results[name] = { ok: false, detail: error instanceof Error ? error.message : String(error) };
    }
  }
  return results;
}

app.whenReady()
  .then(run)
  .then((results) => {
    process.stdout.write(`${RESULT_PREFIX}${JSON.stringify(results)}\n`);
    app.exit(Object.values(results).every((result) => result.ok) ? 0 : 1);
  }, (error) => {
    process.stdout.write(`${RESULT_PREFIX}${JSON.stringify({ driver: { ok: false, detail: String(error) } })}\n`);
    app.exit(1);
  });
