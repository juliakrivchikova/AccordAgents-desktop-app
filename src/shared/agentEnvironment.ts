import { type AppText, appSentence } from "./i18n/appText";

export const AGENT_ENV_KEY_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;

export type AgentEnvironmentValueMap = Record<string, string | undefined>;

const AGENT_ENV_BLOCKED_EXACT = new Set([
  "PATH",
  "HOME",
  "SHELL",
  "USER",
  "LOGNAME",
  "PWD",
  "OLDPWD",
  "SHLVL"
]);

const AGENT_ENV_BLOCKED_PREFIXES = ["ACCORD_AGENTS_"];

export function normalizeAgentEnvironmentKey(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

export function agentEnvironmentKeyValidationError(value: unknown): AppText | undefined {
  const key = normalizeAgentEnvironmentKey(value);
  if (!key) {
    return "Environment variable key is required.";
  }
  if (!AGENT_ENV_KEY_PATTERN.test(key)) {
    return "Environment variable keys must start with a letter or underscore and contain only letters, numbers, and underscores.";
  }
  if (AGENT_ENV_BLOCKED_EXACT.has(key) || AGENT_ENV_BLOCKED_PREFIXES.some((prefix) => key.startsWith(prefix))) {
    return appSentence(`${key} is managed by AccordAgents or the operating system and cannot be configured manually.`);
  }
  return undefined;
}

export function assertAgentEnvironmentKeyAllowed(value: unknown): string {
  const error = agentEnvironmentKeyValidationError(value);
  if (error) {
    throw new Error(error);
  }
  return normalizeAgentEnvironmentKey(value);
}

export function filterAllowedAgentEnvironment(env: AgentEnvironmentValueMap | undefined): AgentEnvironmentValueMap {
  const result: AgentEnvironmentValueMap = {};
  for (const [rawKey, value] of Object.entries(env ?? {})) {
    if (value === undefined) {
      continue;
    }
    const key = normalizeAgentEnvironmentKey(rawKey);
    if (!key || agentEnvironmentKeyValidationError(key)) {
      continue;
    }
    result[key] = value;
  }
  return result;
}

/** What the computer sets for its own programs: its system, folders and
 *  session. They describe this computer, so they are not offered as
 *  automatic variables (Windows names are compared in upper case). */
const AUTOMATIC_EXCLUDED_EXACT = new Set([
  "_",
  "OS",
  "COMSPEC",
  "PATHEXT",
  "NUMBER_OF_PROCESSORS",
  "SYSTEMROOT",
  "SYSTEMDRIVE",
  "WINDIR",
  "USERNAME",
  "USERDOMAIN",
  "USERDOMAIN_ROAMINGPROFILE",
  "COMPUTERNAME",
  "SESSIONNAME",
  "LOGONSERVER",
  "ALLUSERSPROFILE",
  "APPDATA",
  "LOCALAPPDATA",
  "PROGRAMDATA",
  "PROGRAMFILES",
  "PROGRAMW6432",
  "COMMONPROGRAMFILES",
  "COMMONPROGRAMW6432",
  "PUBLIC",
  "USERPROFILE",
  "HOMEDRIVE",
  "HOMEPATH",
  "DRIVERDATA",
  "PSMODULEPATH",
  "PROMPT",
  "TEMP",
  "TMP",
  "LAUNCHINSTANCEID",
  "MALLOCNANOZONE",
  // New in every shell: following them would rewrite the list each time.
  "ATUIN_SESSION",
  "ATUIN_HISTORY_ID",
  "STARSHIP_SESSION_KEY",
  "STARSHIP_SHELL",
  "SHELL_SESSION_ID",
  "TERM_SESSION_ID",
  "ITERM_SESSION_ID",
  "WEZTERM_PANE"
]);

const AUTOMATIC_EXCLUDED_PREFIXES = ["PROCESSOR_", "ACCORDAGENTS_", "ONEDRIVE"];

/** True for a name read from this computer that is offered as an automatic
 *  variable: a valid, allowed name that is not one of the computer's own. */
export function isAutomaticAgentEnvironmentKey(key: string): boolean {
  if (agentEnvironmentKeyValidationError(key)) {
    return false;
  }
  const upper = key.toUpperCase();
  // Windows names ignore case: "Path" is PATH.
  return !AGENT_ENV_BLOCKED_EXACT.has(upper)
    && !AUTOMATIC_EXCLUDED_EXACT.has(upper) && !AUTOMATIC_EXCLUDED_PREFIXES.some((prefix) => upper.startsWith(prefix));
}

/** True when a value is a path on this computer (a folder or file, or a list
 *  of them): such an automatic value is kept from the cloud machines, where
 *  the path does not exist. */
export function isLocalPathValue(value: string): boolean {
  const trimmed = value.trim();
  // A leading "/" alone is not enough: base64 keys can start with one.
  return /^(~\/|[A-Za-z]:[\\/]|\\\\)/.test(trimmed)
    || /^\/(Users|home|opt|usr|var|tmp|private|Applications|Library|System|Volumes|etc|nix|snap|mnt|srv|root|bin|sbin)(\/|:|$)/.test(trimmed);
}

/** The first and last four characters with the middle hidden, so a key can be
 *  recognised without being shown; a short value is all dots. */
export function agentEnvironmentValuePreview(value: string): string {
  const characters = Array.from(value);
  // Shorter values would show too much of themselves.
  if (characters.length < 20) {
    return "••••••••";
  }
  return `${characters.slice(0, 4).join("")}••••••••${characters.slice(-4).join("")}`;
}

/** The most characters a value a member saves into Settings → Environment
 *  may have (app_environment_save): a token, a key file, never a dump. */
export const AGENT_ENVIRONMENT_SAVED_VALUE_MAX_CHARS = 32 * 1024;

/** Names that change how programs start, which account or backend they use,
 *  or where they connect: what a loader, an interpreter or a shell reads
 *  before the program runs (PATH, NODE_OPTIONS, DYLD_*, LD_*, PYTHONPATH,
 *  BASH_ENV), compilers and build flags, the members' own CLIs (their
 *  folders, sign-in keys, model backends: ANTHROPIC_*, CLAUDE_*, OPENAI_*,
 *  CODEX_*, GEMINI_*, XAI_*, GROK_*), cloud accounts (AWS_*, AZURE_*,
 *  GOOGLE_APPLICATION_CREDENTIALS, KUBECONFIG), endpoints and hosts,
 *  configuration files and folders, proxies and certificates. A member
 *  saving one of them always asks the User on a card, as replacing an
 *  existing variable does (the User, 2026-12-01: "PATH, NODE_OPTIONS,
 *  DYLD_*, LD_* and the like"). Compared without case: Windows ignores it,
 *  and curl reads http_proxy as well as HTTP_PROXY. */
const PROGRAM_START_EXACT = new Set([
  "PATH", "HOME", "SHELL", "USER", "LOGNAME", "PWD", "TMPDIR", "TMP", "TEMP", "LANG", "LANGUAGE", "TZ", "TERM",
  "BASH_ENV", "ENV", "BASHOPTS", "SHELLOPTS", "IFS", "PS4", "CDPATH", "ZDOTDIR", "PROMPT_COMMAND", "FPATH",
  "CLASSPATH", "JAVA_TOOL_OPTIONS", "_JAVA_OPTIONS", "JDK_JAVA_OPTIONS", "RUBYOPT", "RUBYLIB", "PERL5OPT",
  "PERL5LIB", "PERLLIB", "LUA_PATH", "LUA_CPATH", "EDITOR", "VISUAL", "PAGER", "LESSOPEN", "LESSCLOSE",
  "SSH_ASKPASS", "SSH_AUTH_SOCK", "SUDO_ASKPASS", "HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "NO_PROXY", "FTP_PROXY",
  "SSL_CERT_FILE", "SSL_CERT_DIR", "REQUESTS_CA_BUNDLE", "CURL_CA_BUNDLE", "GIT_SSL_CAINFO",
  "COMSPEC", "PATHEXT", "SYSTEMROOT", "WINDIR",
  "CC", "CXX", "CPP", "LD", "AR", "CFLAGS", "CXXFLAGS", "CPPFLAGS", "LDFLAGS", "MAKEFLAGS", "GOPATH", "GOROOT", "GOFLAGS",
  "RUSTFLAGS", "RUSTC_WRAPPER", "GOOGLE_API_KEY", "GOOGLE_APPLICATION_CREDENTIALS", "GOOGLE_CLOUD_PROJECT", "CLOUD_ML_REGION", "KUBECONFIG"
]);
const PROGRAM_START_PREFIXES = [
  "ACCORD", "NODE_", "NPM_CONFIG_", "LD_", "DYLD_", "LC_", "PYTHON", "GIT_", "XDG_", "BUN_", "DENO_", "CARGO_", "RUSTUP_",
  "ANTHROPIC_", "CLAUDE_", "OPENAI_", "CODEX_", "GEMINI_", "GOOGLE_GENAI_", "XAI_", "GROK_", "AWS_", "AZURE_",
  "DOCKER_", "KUBE"
];
const PROGRAM_START_SUFFIXES = [
  "_BASE_URL", "_API_BASE", "_API_URL", "_ENDPOINT", "_ENDPOINT_URL", "_HOST", "_HOME", "_PROXY",
  "_CONFIG", "_CONFIG_FILE", "_CONFIG_DIR", "_CONFIG_PATH"
];

export function agentEnvironmentNameChangesHowProgramsStart(name: string): boolean {
  const upper = normalizeAgentEnvironmentKey(name).toUpperCase();
  return PROGRAM_START_EXACT.has(upper)
    || PROGRAM_START_PREFIXES.some((prefix) => upper.startsWith(prefix))
    || PROGRAM_START_SUFFIXES.some((suffix) => upper.endsWith(suffix));
}
