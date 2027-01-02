import type { CommandEnvironmentOptions } from "../../command";

const CLAUDE_CODE_LOGIN_SHELL_AUTH_ENV_KEYS = [
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_AUTH_TOKEN",
  "CLAUDE_CODE_OAUTH_TOKEN",
  "ANTHROPIC_BASE_URL"
];

export const CLAUDE_CODE_SKIP_PROMPT_HISTORY_ENV = "CLAUDE_CODE_SKIP_PROMPT_HISTORY";
export const CLAUDE_CODE_FORCE_SESSION_PERSISTENCE_ENV = "CLAUDE_CODE_FORCE_SESSION_PERSISTENCE";

export const CLAUDE_CODE_COMMAND_ENV_OPTIONS: CommandEnvironmentOptions = {
  dropProcessEnvKeysAbsentFromLoginShell: CLAUDE_CODE_LOGIN_SHELL_AUTH_ENV_KEYS
};

/** What the app sets for a member's live Claude Code process unless this
 *  computer or Settings → Environment sets it: `claudeEnvDefaults`, and no wait
 *  for the user's MCP servers. Given `--mcp-config`, as every member is for the
 *  app's own server, `claude -p` holds its first turn for all of the user's
 *  servers, 30 s for one that never answers; the terminal does not. With 0 they
 *  connect while the turn runs, as there (pendingServers.ts follows them), and
 *  the CLI's tool search waits for one that is asked for. Away from the
 *  account's own sign-in (an added provider's `ANTHROPIC_BASE_URL`) the CLI may
 *  have no tool search: 2 s, its own wait there. Only with
 *  `--permission-prompt-tool`: that server, the app's, is still waited for, else
 *  the turn could start without the app's tools. A CLI before 2.1.274 does not
 *  know the variable and waits for all.
 *  (code.claude.com/docs/en/agent-sdk/mcp, "Connection timing") */
export function claudeLiveProcessEnvDefaults(
  args: readonly string[],
  ownSignIn: boolean,
  claudeEnvDefaults: Readonly<Record<string, string>> | undefined
): Record<string, string> {
  return {
    ...(args.includes("--permission-prompt-tool") ? { CLAUDE_CODE_MCP_STARTUP_WAIT_MS: ownSignIn ? "0" : "2000" } : {}),
    ...claudeEnvDefaults
  };
}

/** A member's Claude Code process: with what the app sets for it unless this
 *  computer or Settings → Environment sets it (`claudeEnvDefaults`: Claude
 *  Code's silent-turn reminder every minute while Settings → General says so,
 *  shared/claudeSilentTurnReminder.ts). */
export function claudeCodeMemberEnvOptions(claudeEnvDefaults: Readonly<Record<string, string>> | undefined): CommandEnvironmentOptions {
  return claudeEnvDefaults && Object.keys(claudeEnvDefaults).length > 0
    ? { ...CLAUDE_CODE_COMMAND_ENV_OPTIONS, defaults: { ...claudeEnvDefaults } }
    : CLAUDE_CODE_COMMAND_ENV_OPTIONS;
}
