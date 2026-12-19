import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { codexBrowserInstructions } from "./chat/turns/promptSections";
import { CliAgentRunner } from "./cliAgents";
import { cliParts } from "./cliAgents/test/cliParts";
import { writeCodexAppServerFixture } from "./cliAgents/test/runnerFixtures";
import { codexBrowserSocketOverrides, codexLaunchConfigOverrides } from "./codexBrowserSockets";
import { buildCodexExecInvocation } from "./codexExec";

const OVERRIDE = 'mcp_servers.node_repl.env.NODE_REPL_SANDBOX_ALLOWED_UNIX_SOCKETS="/tmp/codex-browser-use"';
const NODE_REPL = '[mcp_servers.node_repl]\ncommand = "/Applications/ChatGPT.app/node_repl"\n\n[mcp_servers.node_repl.env]\nNODE_REPL_TRUSTED_SERVICES = \'{"browser":"/x"}\'\n';

test("node_repl's sockets are let through only when config.toml has that server and does not name them itself", () => {
  for (const config of [NODE_REPL, `model = "m"\n${NODE_REPL}[mcp_servers.other]\n`, '[ mcp_servers . "node_repl" ]  # ChatGPT\n']) {
    assert.deepEqual(codexBrowserSocketOverrides(config, "darwin"), [OVERRIDE], config);
  }
  assert.deepEqual(codexBrowserSocketOverrides(NODE_REPL, "linux"), [OVERRIDE]);
  assert.deepEqual(codexBrowserSocketOverrides(NODE_REPL, "win32"), [], "a named pipe there");
  for (const config of ["", "[mcp_servers.node_repl_other]\n", "# [mcp_servers.node_repl]\n", "[mcp_servers.node_repl.env]\n", `${NODE_REPL}NODE_REPL_SANDBOX_ALLOWED_UNIX_SOCKETS = "/x"\n`]) {
    assert.deepEqual(codexBrowserSocketOverrides(config, "darwin"), [], config);
  }
});

test("the config read is that of the process's CODEX_HOME; none adds nothing", async () => {
  const codexHome = await mkdtemp(path.join(tmpdir(), "aa-codex-home-"));
  try {
    assert.deepEqual(await codexLaunchConfigOverrides({ CODEX_HOME: codexHome }, "darwin"), []);
    await writeFile(path.join(codexHome, "config.toml"), NODE_REPL, "utf8");
    assert.deepEqual(await codexLaunchConfigOverrides({ CODEX_HOME: codexHome }, "darwin"), [OVERRIDE]);
    assert.deepEqual(await codexLaunchConfigOverrides({ HOME: codexHome }, "darwin"), [], "HOME/.codex has none");
  } finally {
    await rm(codexHome, { recursive: true, force: true });
  }
});

test("codex exec and codex app-server take it before their prompt and --listen, after the member's own", async () => {
  for (const sessionId of [undefined, "session-1"]) {
    const { args } = buildCodexExecInvocation({ participant: { id: "p", kind: "codex-cli", label: "Codex" }, prompt: "hi", outputPath: "/tmp/o", kind: "chat", options: { sessionId, launchConfigOverrides: [OVERRIDE] } });
    assert.ok(args[args.indexOf(OVERRIDE) - 1] === "-c" && args.indexOf(OVERRIDE) < args.lastIndexOf("-"), args.join(" "));
  }
  const dir = await mkdtemp(path.join(tmpdir(), "aa-codex-browser-sockets-"));
  const codexPath = await writeCodexAppServerFixture(dir, `const send = (value) => process.stdout.write(JSON.stringify(value) + "\\n");
require("node:readline").createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, method } = JSON.parse(line);
  if (method === "initialize") send({ id, result: { userAgent: "fake-codex" } }); else if (method === "thread/start") send({ id, result: { thread: { id: "t" }, model: "m" } });
  if (method !== "turn/start") return;
  send({ id, result: { turn: { id: "u" } } });
  send({ method: "item/completed", params: { threadId: "t", turnId: "u", item: { id: "a", type: "agentMessage", text: JSON.stringify(process.argv.slice(2)) } } });
  send({ method: "turn/completed", params: { threadId: "t", turn: { id: "u", status: "completed" } } });
});`);
  const launchArgs = async (config: string | undefined, participantId: string): Promise<string[]> => {
    const codexHome = await mkdtemp(path.join(dir, "home-"));
    if (config !== undefined) await writeFile(path.join(codexHome, "config.toml"), config, "utf8");
    const runner = new CliAgentRunner(undefined, undefined, codexPath) as any;
    try {
      const result = await cliParts(runner).codexRuns.runCodexAppServerWarmOrOneShot({ id: participantId, kind: "codex-cli", label: "Codex", codexConfigOverrides: ['model_provider="host"'] },
        "Launch?", dir, undefined, "chat", undefined, { agentMode: "default", agentEnv: { CODEX_HOME: codexHome }, warm: { conversationId: "c", participantId, contextKey: "k", idleTimeoutMs: 60_000 } });
      assert.equal(result.ok, true, JSON.stringify(result));
      return JSON.parse(result.content) as string[];
    } finally {
      await runner.shutdownWarmAgents();
    }
  };
  try {
    const args = await launchArgs(NODE_REPL, "with-node-repl");
    const index = args.indexOf(OVERRIDE);
    assert.ok(args[index - 1] === "-c" && args.indexOf('model_provider="host"') < index && index < args.indexOf("--listen"), args.join(" "));
    for (const [config, id] of [["[mcp_servers.other]\n", "other"], [undefined, "none"]] as const) assert.deepEqual(await launchArgs(config, id), ["-c", 'model_provider="host"', "--listen", "stdio://"]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a Codex member without Chrome offers Playwright both ways, never another member (the User, 2026-12-19)", () => {
  const fallback = codexBrowserInstructions().join("\n");
  assert.ok(/own browser window[^]*codex mcp add playwright-extension -- npx @playwright\/mcp@latest --extension/.test(fallback) && !/Claude|Antigravity|Grok/.test(fallback), fallback);
});
