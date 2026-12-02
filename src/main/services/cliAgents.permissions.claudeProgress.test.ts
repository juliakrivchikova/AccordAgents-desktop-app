import assert from "node:assert/strict";
import test from "node:test";
import { commandEnvironment } from "./command";
import { claudeCodeMemberEnvOptions } from "./cliAgents/claude/commandEnvironment";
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
