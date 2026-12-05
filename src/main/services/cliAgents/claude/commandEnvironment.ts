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

/** A member's Claude Code process: with what the app sets for it unless this
 *  computer or Settings → Environment sets it (`claudeEnvDefaults`: Claude
 *  Code's silent-turn reminder every minute while Settings → General says so,
 *  shared/claudeSilentTurnReminder.ts). */
export function claudeCodeMemberEnvOptions(claudeEnvDefaults: Readonly<Record<string, string>> | undefined): CommandEnvironmentOptions {
  return claudeEnvDefaults && Object.keys(claudeEnvDefaults).length > 0
    ? { ...CLAUDE_CODE_COMMAND_ENV_OPTIONS, defaults: { ...claudeEnvDefaults } }
    : CLAUDE_CODE_COMMAND_ENV_OPTIONS;
}
