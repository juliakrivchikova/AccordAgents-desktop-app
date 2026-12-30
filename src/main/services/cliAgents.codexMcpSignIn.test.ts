import assert from "node:assert/strict";
import test from "node:test";
import { AppServerMcpSignIn, codexMcpServerStatus } from "./cliAgents/codex/appServer/appServerMcpSignIn";

// Signing a Codex member's live thread in to an MCP server, as the Codex app
// does (codex-cli 0.174): mcpServerStatus/list, mcpServer/oauth/login and
// mcpServer/oauthLogin/completed.

test("Codex's server states read as the sign-in card's words", () => {
  const status = (entry: Record<string, unknown> | undefined, startup?: string) => codexMcpServerStatus("s", entry, startup).status;
  assert.equal(status({ runtimeStatus: "connected", authStatus: "oAuth" }), "connected");
  assert.equal(status(undefined, "ready"), "connected", "an older Codex without the list: its startup said ready");
  assert.equal(status({ runtimeStatus: "authenticationRequired", authStatus: "oAuth" }), "needs-auth", "a sign-in that ran out");
  assert.equal(status({ runtimeStatus: "failed", authStatus: "notLoggedIn" }), "needs-auth");
  assert.equal(status({ runtimeStatus: "disabled" }), "disabled");
  assert.equal(status({ runtimeStatus: "starting" }), "pending");
  assert.equal(status({ runtimeStatus: "notStarted" }), "pending");
  assert.equal(status(undefined, "starting"), "pending");
  assert.equal(status({ runtimeStatus: "failed", authStatus: "unsupported" }), "failed");
  assert.equal(status(undefined, "failed"), "failed");
});

function fakeServer(initialized = true) {
  const sent: Array<{ method: string; params: Record<string, unknown> }> = [];
  const answers: Record<string, unknown> = {};
  const config: Record<string, unknown> = { kept: { command: "node" } };
  const startup = new Map([["notion", "failed"], ["accord_agents", "ready"]]);
  let down = false;
  const commands: string[][] = [];
  const server = {
    connection: {
      async sendRequest(method: string, params: Record<string, unknown>): Promise<unknown> {
        sent.push({ method, params });
        if (down) throw new Error("Codex app-server exited.");
        if (method === "mcpServerStatus/list" && answers.silent) throw new Error("timed out");
        if (method === "mcpServerStatus/list") {
          const entry = answers[String(params.serverName)] as { added?: boolean } | undefined;
          // One added here is Codex's only while its settings have it.
          return { data: entry && (!entry.added || String(params.serverName) in config) ? [entry] : [] };
        }
        if (method === "mcpServer/oauth/login") return answers.login;
        if (method === "config/read") return { config: { mcp_servers: config } };
        if (method === "config/value/write") {
          const name = String(params.keyPath).replace("mcp_servers.", "");
          if (params.value === null) delete config[name];
          else config[name] = params.value;
          return {};
        }
        if (method === "config/mcpServer/reload" && answers.reloadFails) throw new Error("timed out");
        if (method === "config/mcpServer/reload") return {};
        throw new Error(`unexpected ${method}`);
      }
    },
    thread: { threadId: initialized ? "t1" : undefined, initialized },
    tools: { startupStatuses: () => startup, forget: (name: string) => startup.delete(name) }
  };
  const runCodex = async (args: string[]): Promise<void> => {
    commands.push(args);
    if (answers.commandFails) throw new Error("no codex");
    delete config[args[2]];
  };
  return { signIn: new AppServerMcpSignIn(server as never, { repoPath: "/project", runCodex }), sent, answers, config, startup, commands, exit: () => { down = true; } };
}

test("its servers are asked one by one, never all at once (that starts every server again)", async () => {
  const { signIn, sent, answers } = fakeServer();
  answers.notion = { name: "notion", runtimeStatus: "failed", authStatus: "notLoggedIn", httpUrl: "https://mcp.notion.com/mcp" };
  answers.accord_agents = { name: "accord_agents", runtimeStatus: "connected", httpUrl: null };
  assert.deepEqual(await signIn.servers(), [{ name: "notion", status: "needs-auth", url: "https://mcp.notion.com/mcp" }, { name: "accord_agents", status: "connected" }]);
  assert.deepEqual(sent.filter((item) => item.method === "mcpServerStatus/list").map((item) => item.params), [
    { threadId: "t1", serverName: "notion", detail: "toolsAndAuthOnly" },
    { threadId: "t1", serverName: "accord_agents", detail: "toolsAndAuthOnly" }
  ]);
  assert.equal(await fakeServer(false).signIn.servers(), undefined, "no thread yet: nothing to sign in from");
});

test("a server Codex no longer has is not listed; one it does not answer for in time is, as it started", async () => {
  const { signIn, answers } = fakeServer();
  assert.deepEqual(await signIn.servers(), []);
  answers.silent = true;
  assert.deepEqual(await signIn.servers(), [{ name: "notion", status: "failed" }, { name: "accord_agents", status: "connected" }]);
});

test("a server the thread never started (turned off) is found by its exact name; an unknown name is none", async () => {
  const { signIn, answers } = fakeServer();
  answers.off = { name: "off", runtimeStatus: "disabled", authStatus: "unsupported" };
  assert.deepEqual(await signIn.server("off"), { name: "off", status: "disabled" });
  assert.equal(await signIn.server("nope"), undefined);
  assert.equal(await fakeServer(false).signIn.server("off"), undefined);
});

test("a sign-in hands out Codex's address; how it went is told by the completion after it started", async () => {
  const { signIn, sent, answers } = fakeServer();
  answers.login = { authorizationUrl: "https://mcp.notion.com/authorize?x=1", loginId: "l1" };
  assert.deepEqual(await signIn.login("notion", 1800), { authUrl: "https://mcp.notion.com/authorize?x=1", loginId: "l1" });
  assert.deepEqual(sent.at(-1), { method: "mcpServer/oauth/login", params: { name: "notion", timeoutSecs: 1800, threadId: "t1" } });

  const started = Date.now();
  const waiting = signIn.loginResult("notion", started, 2_000);
  signIn.handleNotification({ method: "mcpServer/oauthLogin/completed", params: { name: "other", success: true } });
  signIn.handleNotification({ method: "mcpServer/oauthLogin/completed", params: { name: "notion", loginId: "l1", success: false, error: "denied" } });
  assert.deepEqual(await waiting, { success: false, error: "denied" }, "woken by the one that came back");
  signIn.handleNotification({ method: "mcpServer/oauthLogin/completed", params: { name: "notion", loginId: "l2", success: true } });
  assert.deepEqual(await signIn.loginResult("notion", started, 0), { success: true }, "a success counts over a failure");
  assert.equal(await signIn.loginResult("notion", Date.now() + 1_000, 0), undefined, "one from before the card does not count");
  assert.equal(await signIn.loginResult("other", started, 0).then((result) => result?.success), true);
});

test("Done before anything came back waits a moment, and stops with the member's turn", async () => {
  const { signIn } = fakeServer();
  const before = Date.now();
  assert.equal(await signIn.loginResult("notion", before, 30), undefined);
  assert.ok(Date.now() - before >= 25);
  const stopped = new AbortController();
  const waiting = signIn.loginResult("notion", before, 60_000, stopped.signal);
  stopped.abort();
  assert.equal(await waiting, undefined);
});

test("Codex gives no address: the member hears it", async () => {
  const { signIn, answers } = fakeServer();
  answers.login = {};
  await assert.rejects(signIn.login("notion", 60), /no sign-in address/);
});

test("a new server is written to Codex's settings and started in the running thread; taking it back leaves the rest", async () => {
  const { signIn, sent, answers, config, startup } = fakeServer();
  startup.set("fresh", "starting");
  answers.fresh = { name: "fresh", runtimeStatus: "authenticationRequired", added: true };
  assert.deepEqual(await signIn.connect("fresh", "https://fresh.test/mcp"), { name: "fresh", status: "needs-auth" });
  assert.deepEqual(sent.map((item) => item.method), ["config/read", "mcpServerStatus/list", "config/value/write", "config/mcpServer/reload", "mcpServerStatus/list"]);
  assert.deepEqual(await signIn.saved("fresh"), { url: "https://fresh.test/mcp" });
  await signIn.disconnect("fresh");
  assert.deepEqual(config, { kept: { command: "node" } });
  assert.equal(startup.has("fresh"), false, "nor is it one of the thread's");

  await signIn.connect("fresh", "https://fresh.test/mcp");
  await signIn.save("fresh");
  await signIn.disconnect("fresh");
  assert.deepEqual(await signIn.saved("fresh"), { url: "https://fresh.test/mcp" }, "once kept, it is hers");
  assert.deepEqual(await signIn.saved("kept"), {}, "a command server has no address");
  answers.notion = { name: "notion", runtimeStatus: "failed", httpUrl: "https://mcp.notion.com/mcp" };
  answers.local = { name: "local", runtimeStatus: "connected", httpUrl: null };
  assert.deepEqual(await signIn.saved("notion"), { url: "https://mcp.notion.com/mcp" }, "a plugin's, which only the thread knows");
  assert.deepEqual(await signIn.saved("local"), {}, "a plugin's command server");
  assert.equal(await signIn.saved("nope"), undefined);
  assert.deepEqual(sent.find((item) => item.method === "config/read")?.params, { includeLayers: false, cwd: "/project" }, "the project's own settings count");
});

test("threads that did not take the change are told again before Codex is asked about them", async () => {
  const { signIn, sent, answers } = fakeServer();
  answers.fresh = { name: "fresh", runtimeStatus: "connected", added: true };
  await signIn.connect("fresh", "https://fresh.test/mcp");
  answers.reloadFails = true;
  await signIn.disconnect("fresh");
  answers.reloadFails = false;
  sent.length = 0;
  await signIn.server("fresh");
  await signIn.server("fresh");
  assert.deepEqual(sent.map((item) => item.method), ["config/mcpServer/reload", "mcpServerStatus/list", "mcpServerStatus/list"]);
});

test("a process that ended (Stop) leaves nothing: Codex's own command takes the server back", async () => {
  const { signIn, answers, config, commands, exit } = fakeServer();
  answers.fresh = { name: "fresh", runtimeStatus: "failed", added: true };
  const connecting = signIn.connect("fresh", "https://fresh.test/mcp");
  await new Promise((resolve) => setTimeout(resolve, 20));
  signIn.handleNotification({ method: "mcpServer/startupStatus/updated", params: { name: "fresh", status: "failed", error: "gone" } });
  await connecting;
  exit();
  answers.commandFails = true;
  await assert.rejects(signIn.disconnect("fresh"), /no codex/, "Codex may still have it, and that is said");
  assert.deepEqual(config.fresh, { url: "https://fresh.test/mcp" });
  answers.commandFails = false;
  await signIn.disconnect("fresh");
  assert.deepEqual(commands.at(-1), ["mcp", "remove", "fresh"]);
  assert.deepEqual(config, { kept: { command: "node" } });
  await signIn.disconnect("fresh");
  assert.equal(commands.length, 2, "once taken back, nothing more is removed");
});

test("a server that did not start says why, in Codex's words", async () => {
  const { signIn, answers } = fakeServer();
  answers.down = { name: "down", runtimeStatus: "starting", added: true };
  const connecting = signIn.connect("down", "https://down.test/mcp");
  await new Promise((resolve) => setTimeout(resolve, 20));
  signIn.handleNotification({ method: "mcpServer/startupStatus/updated", params: { name: "down", status: "failed", error: null } });
  answers.down = { name: "down", runtimeStatus: "failed", authStatus: "unsupported", added: true };
  // Listed as failed a moment before Codex says why.
  await new Promise((resolve) => setTimeout(resolve, 300));
  const inner = "Send message error Transport [rmcp::a::B<c>] error: Client error: unexpected server response: HTTP 401: no key, when send initialize request";
  signIn.handleNotification({ method: "mcpServer/startupStatus/updated", params: { name: "down", status: "failed", error: `MCP client for \`down\` failed to start: handshaking with MCP server failed: ${inner}: ${inner}` } });
  assert.deepEqual(await connecting, { name: "down", status: "failed", error: "unexpected server response: HTTP 401: no key" });
});
