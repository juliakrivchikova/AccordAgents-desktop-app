import assert from "node:assert/strict";
import test from "node:test";
import { commandEnvironment } from "./command";
import { claudeCodeMemberEnvOptions, claudeLiveProcessEnvDefaults } from "./cliAgents/claude/commandEnvironment";
import { agentRunEnv } from "./cliAgents/runs/runEnvironment";

// Its own file: nothing here reads the login shell, whose value (inherited
// from the app that started this test) would decide instead.
test("a member's Claude Code gets the progress reminder every minute only when neither this computer nor Settings → Environment sets it", () => {
  const minute = { CLAUDE_CODE_SILENT_TURN_REMINDER_SECONDS: "60" };
  const key = "CLAUDE_CODE_SILENT_TURN_REMINDER_SECONDS";
  const saved = process.env[key];
  try {
    delete process.env[key];
    assert.equal(commandEnvironment(agentRunEnv({}), claudeCodeMemberEnvOptions(minute))[key], "60");
    assert.equal(commandEnvironment(agentRunEnv({}), claudeCodeMemberEnvOptions(undefined))[key], undefined, "off: nothing set");
    assert.equal(commandEnvironment(agentRunEnv({}), claudeCodeMemberEnvOptions({}))[key], undefined);
    assert.equal(commandEnvironment(agentRunEnv({ agentEnv: { [key]: "300" } }), claudeCodeMemberEnvOptions(minute))[key], "300", "Settings → Environment wins");
    process.env[key] = "120";
    assert.equal(commandEnvironment(agentRunEnv({}), claudeCodeMemberEnvOptions(minute))[key], "120", "the computer's value wins");
  } finally {
    if (saved === undefined) delete process.env[key]; else process.env[key] = saved;
  }
});

test("a member's live Claude Code starts its turn without waiting for the user's MCP servers, only while it still waits for the app's", () => {
  const key = "CLAUDE_CODE_MCP_STARTUP_WAIT_MS";
  const asks = ["-p", "--mcp-config", "{}", "--permission-prompt-tool", "mcp__accord_agents__app_tool_permission"];
  const env = (args: string[], agentEnv?: Record<string, string>, ownSignIn = true) =>
    commandEnvironment(agentRunEnv({ agentEnv }), claudeCodeMemberEnvOptions(claudeLiveProcessEnvDefaults(args, ownSignIn, { CLAUDE_CODE_SILENT_TURN_REMINDER_SECONDS: "60" })));
  const saved = process.env[key];
  try {
    delete process.env[key];
    assert.equal(env(asks)[key], "0");
    assert.equal(env(["-p", "--mcp-config", "{}"])[key], undefined, "without the app's permission tool nothing holds the turn for the app's server");
    assert.equal(env(asks, undefined, false)[key], "2000", "no tool search to find a late server's tools: the CLI's own 2 s");
    assert.equal(env(asks, { [key]: "5000" })[key], "5000", "Settings → Environment wins");
    process.env[key] = "9000";
    assert.equal(env(asks)[key], "9000", "the computer's value wins");
  } finally {
    if (saved === undefined) delete process.env[key]; else process.env[key] = saved;
  }
});
