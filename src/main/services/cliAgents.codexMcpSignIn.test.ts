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
  const server = {
    connection: {
      async sendRequest(method: string, params: Record<string, unknown>): Promise<unknown> {
        sent.push({ method, params });
        if (method === "mcpServerStatus/list") return { data: [answers[String(params.serverName)]].filter(Boolean) };
        if (method === "mcpServer/oauth/login") return answers.login;
        throw new Error(`unexpected ${method}`);
      }
    },
    thread: { threadId: initialized ? "t1" : undefined, initialized },
    tools: { startupStatuses: () => new Map([["notion", "failed"], ["accord_agents", "ready"]]) }
  };
  return { signIn: new AppServerMcpSignIn(server as never), sent, answers };
}

test("its servers are asked one by one, never all at once (that starts every server again)", async () => {
  const { signIn, sent, answers } = fakeServer();
  answers.notion = { name: "notion", runtimeStatus: "failed", authStatus: "notLoggedIn" };
  answers.accord_agents = { name: "accord_agents", runtimeStatus: "connected" };
  assert.deepEqual(await signIn.servers(), [{ name: "notion", status: "needs-auth" }, { name: "accord_agents", status: "connected" }]);
  assert.deepEqual(sent.map((item) => item.params), [
    { threadId: "t1", serverName: "notion", detail: "toolsAndAuthOnly" },
    { threadId: "t1", serverName: "accord_agents", detail: "toolsAndAuthOnly" }
  ]);
  assert.equal(await fakeServer(false).signIn.servers(), undefined, "no thread yet: nothing to sign in from");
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
