import assert from "node:assert/strict";
import test from "node:test";
import { CommandError } from "./command";
import { ClaudeMcpServers } from "./cliAgents/claude/claudeMcpServers";

// Adding an MCP server to a member's live Claude Code process and to its
// settings (Claude Code 2.1.355): mcp_set_servers, claude mcp get and add.

function fakeClaude() {
  const live = new Map<string, unknown>();
  const sent: Array<Record<string, unknown>> = [];
  const commands: string[][] = [];
  let failure: string | undefined;
  /** The one command that fails; each when not said. */
  let failing: string | undefined;
  let stdout = "";
  const servers = new ClaudeMcpServers({
    cwd: "/project",
    control: async (request) => {
      sent.push(request);
      if (request.subtype === "mcp_set_servers") {
        live.clear();
        for (const [name, config] of Object.entries(request.servers as Record<string, unknown>)) live.set(name, config);
        return {};
      }
      return { mcpServers: [{ name: "settings", status: "connected" }, ...[...live].map(([name, config]) => ({ name, status: "needs-auth", config }))] };
    }
  }, async (args, cwd) => {
    commands.push([...args, `in ${cwd}`]);
    const fails = failure && (!failing || args.includes(failing));
    const result = { command: "claude", args, stdout, stderr: fails ? failure : "", exitCode: fails ? 1 : 0 };
    if (fails) throw new CommandError("claude exited with code 1", result as never);
    return result as never;
  });
  return { servers, sent, commands, live, say: (words: string) => { stdout = words; failure = undefined; }, fail: (words: string) => { failure = words; failing = undefined; },
    failOnly: (command: string, words: string, others: string) => { failure = words; failing = command; stdout = others; } };
}

test("each server connected in the process keeps the ones before it, and only its own is taken back", async () => {
  const claude = fakeClaude();
  assert.deepEqual(await claude.servers.connect("one", "https://one.test/mcp"), { name: "one", status: "needs-auth", url: "https://one.test/mcp" });
  await claude.servers.connect("two", "https://two.test/mcp");
  assert.deepEqual([...claude.live.keys()], ["one", "two"], "mcp_set_servers replaces all it set before");
  await claude.servers.disconnect("two");
  assert.deepEqual([...claude.live.keys()], ["one"]);
  const requests = claude.sent.length;
  await claude.servers.disconnect("settings");
  assert.equal(claude.sent.length, requests, "one it did not add is not touched");
});

test("what the settings hold is asked of the CLI, in the member's folder", async () => {
  const claude = fakeClaude();
  claude.say("one:\n  Scope: User config\n  Status: ✔ Connected\n  Type: http\n  URL: https://one.test/mcp\n");
  assert.deepEqual(await claude.servers.saved("one"), { url: "https://one.test/mcp" });
  assert.deepEqual(claude.commands[0], ["mcp", "get", "one", "in /project"]);
  claude.say("one:\n  Scope: User config\n  Type: http\n  URL: https://one.test/mcp\n  Headers:\n    Authorization: [REDACTED]\n");
  assert.deepEqual(await claude.servers.saved("one"), { url: "https://one.test/mcp", onlyAtStart: true }, "a key only the CLI itself uses");
  claude.say("one:\n  Scope: User config\n  Type: sse\n  URL: https://one.test/sse\n");
  assert.equal((await claude.servers.saved("one"))?.onlyAtStart, true, "the live process is given streamable HTTP servers only");
  claude.say("local:\n  Scope: Local config\n  Type: stdio\n  Command: node\n");
  assert.deepEqual(await claude.servers.saved("local"), {}, "a command server is a server of that name");
  claude.fail('No MCP server named "none". Configured servers: one');
  assert.equal(await claude.servers.saved("none"), undefined);
  claude.fail("Invalid configuration");
  await assert.rejects(claude.servers.saved("one"), /Invalid configuration/, "not knowing is never read as free");
});

test("a server is kept with Claude Code's own command, and its refusal is passed on", async () => {
  const claude = fakeClaude();
  await claude.servers.save("one", "https://one.test/mcp");
  assert.deepEqual(claude.commands[0], ["mcp", "add", "--transport", "http", "--scope", "user", "one", "https://one.test/mcp", "in /project"]);
  claude.fail("MCP server one already exists in user config\n");
  await assert.rejects(claude.servers.save("one", "https://one.test/mcp"), /^Error: MCP server one already exists in user config$/);
  claude.failOnly("add", "timed out", "one:\n  Scope: User config\n  Type: http\n  URL: https://one.test/mcp\n");
  await claude.servers.save("one", "https://one.test/mcp");
  await assert.rejects(claude.servers.save("one", "https://other.test/mcp"), /timed out/, "another server of that name");
});
