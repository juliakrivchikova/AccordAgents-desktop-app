// The helpers the app runs from its own binary (agy's MCP proxy, the native
// process supervisor) must start as UIElement apps. A process macOS checks in
// as Foreground gets a Dock icon of its own, even if it hides it a moment
// later, and the Dock sometimes keeps that icon as a second AccordAgents icon.
// Starts both helpers the way agy and the app start them and reads the type
// LaunchServices gave each one. macOS only, in a logged-in session.
//
//   node scripts/verify-helper-dock-type.mjs /Applications/AccordAgents.app
//   node scripts/verify-helper-dock-type.mjs <Electron binary> dist/main/main/launcher.js
import { spawn } from "node:child_process";
import path from "node:path";

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const [target, ...entry] = process.argv.slice(2);
if (!target) throw new Error("Usage: node scripts/verify-helper-dock-type.mjs <AccordAgents.app | binary [entry script]>");
const executable = target.endsWith(".app") ? path.join(target, "Contents/MacOS/AccordAgents") : target;

const running = child => child.pid !== undefined && child.exitCode === null && child.signalCode === null;
const exited = child => running(child) ? new Promise(resolve => child.once("exit", resolve)) : Promise.resolve();

const listener = spawn("lsappinfo", ["listen", "+birth", "+appTypeChanged", "forever"], { stdio: ["ignore", "pipe", "inherit"] });
let notifications = "";
listener.stdout.on("data", chunk => { notifications += chunk; });
let proxy, supervisor;
try {
  await delay(500);
  proxy = spawn(executable, [...entry, "--accordagents-gemini-mcp-proxy"], {
    env: { ...process.env, ACCORD_AGENTS_MCP_URL: "http://127.0.0.1:9/mcp", ACCORD_AGENTS_MCP_TOKEN: "probe" },
    stdio: ["pipe", "ignore", "ignore"]
  });
  supervisor = spawn(executable, [...entry, "--accordagents-native-supervisor"], {
    detached: true, stdio: ["ignore", "ignore", "ignore", "ipc"]
  });
  // A helper that fails to start or exits early is reported below, not thrown.
  for (const child of [proxy, supervisor]) child.on("error", () => {});
  proxy.stdin.on("error", () => {});
  await delay(4000);
  proxy.stdin.end();
  if (supervisor.connected) supervisor.disconnect();
  await Promise.race([Promise.all([exited(proxy), exited(supervisor)]), delay(10_000)]);
} finally {
  for (const child of [proxy, supervisor]) if (child && running(child)) child.kill("SIGKILL");
  await delay(300);
  listener.kill();
}

/** The type each pid was born with and every type it changed to. */
function dockTypes(pid) {
  const lines = notifications.split("\n");
  const birth = lines.find(line => line.includes("kLSNotifyApplicationBirth") && new RegExp(`"pid"=${pid}\\b`).test(line));
  if (!birth) return undefined;
  const asn = /"LSASN"=(ASN:0x[0-9a-f]+-0x[0-9a-f]+:)/.exec(birth)?.[1];
  const typeOf = line => /"ApplicationType"="(\w+)"/.exec(line)?.[1];
  const changes = lines.filter(line => line.includes("kLSNotifyApplicationTypeChanged") && asn && line.includes(`"LSASN"=${asn}`)).map(typeOf);
  return [typeOf(birth), ...changes];
}

let failed = false;
for (const [name, child] of [["MCP proxy", proxy], ["native supervisor", supervisor]]) {
  const types = dockTypes(child.pid);
  const ok = types !== undefined && !types.includes("Foreground");
  failed ||= !ok;
  console.log(`${ok ? "PASS" : "FAIL"} ${name} (pid ${child.pid}): ${types ? types.join(" -> ") : "never checked in"}`);
}
process.exitCode = failed ? 1 : 0;
