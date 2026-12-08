import { realpath, stat } from "node:fs/promises";
import path from "node:path";

import { isChatMemberFile } from "./chat/store/chatFolder";
import { isPathInside } from "./repoFile";

/**
 * Configuration, sign-in and service files of AccordAgents and the
 * configuration and sign-in files of the CLIs it runs: the side panel shows
 * them but never saves them (the User, 2026-12-08; as
 * Claude Code's own file pane, which opens `.mcp.json` and
 * `.claude/settings.json` view-only and sends the User to another app to
 * change them). Of the app's data folder everything is closed but the files
 * a member wrote in a chat folder (chatFolder.ts). Of a CLI's folder only
 * these files are closed, never the folder: instructions (`CLAUDE.md`,
 * `AGENTS.md`), skills, memory and every other program's files stay editable.
 *
 * The names were checked against each CLI's docs and its build on 2026-12-08
 * (Claude Code 2.1.337, Codex 0.174.0, agy 1.5.26, Grok 1.0.106); the list is
 * in docs/file-changes.md.
 */
export const VIEW_ONLY_FILE_REASON = "This file is view-only here. To change it, open it in another app with “Open in…” at the top.";

/**
 * A CLI's own files by the folder that holds them: the default folder's name
 * (matched anywhere, so a project's copy is closed as the User's is) and the
 * variable that moves the User's copy elsewhere.
 */
interface CliFolder {
  /** The folder's path below its parent, as segments (`.gemini/config`). */
  folder: string[];
  /** Where the User's copy is by default, below the home folder. */
  home: string[];
  /** The variable naming the User's copy instead (`CODEX_HOME`). */
  env?: string;
  /** File names directly in the folder; a name ending in `/` closes that subfolder's files. */
  names: string[];
}

const CLI_FOLDERS: CliFolder[] = [
  // Claude Code: settings at user and project level, its own state file
  // (account, trust, MCP servers) and its sign-in where no keychain takes it.
  { folder: [".claude"], home: [".claude"], env: "CLAUDE_CONFIG_DIR", names: ["settings.json", "settings.local.json", ".credentials.json", ".claude.json"] },
  // Codex: config.toml (user and project), sign-in, managed layers, hooks.
  { folder: [".codex"], home: [".codex"], env: "CODEX_HOME", names: ["config.toml", "auth.json", "managed_config.toml", "requirements.toml", "hooks.json"] },
  // Grok Build: config at user and project level, sign-in, managed layers, trust, LSP servers.
  { folder: [".grok"], home: [".grok"], env: "GROK_HOME", names: ["config.toml", "auth.json", "managed_config.toml", "requirements.toml", "trusted_folders.toml", "lsp.json"] },
  // Antigravity (agy): its config folder, its settings and sign-in.
  { folder: [".gemini", "config"], home: [".gemini", "config"], names: ["config.json", "mcp_config.json", "hooks.json"] },
  { folder: [".gemini", "antigravity-cli"], home: [".gemini", "antigravity-cli"], names: ["settings.json", "hooks.json", "antigravity-oauth-token", "mcp_oauth_tokens.json"] },
  { folder: [".gemini", "antigravity-cli", "cache"], home: [".gemini", "antigravity-cli", "cache"], names: ["acp-auth-state.json"] },
  // agy's hooks of a workspace.
  { folder: [".agents"], home: [".agents"], names: ["hooks.json"] }
];

/** Files a CLI reads wherever they lie by their own name: Claude Code's `~/.claude.json` and a project's `.mcp.json`. */
const NAMED_ANYWHERE = [".claude.json", ".mcp.json"];

/** Settings an administrator deploys for every user of the computer. */
function managedFolders(platform: NodeJS.Platform, env: NodeJS.ProcessEnv): Array<{ folder: string; names: string[] }> {
  const claude = ["managed-settings.json", "managed-mcp.json", "managed-settings.d/"];
  if (platform === "win32") {
    const programData = env.ProgramData?.trim() || "C:\\ProgramData";
    return [
      { folder: "C:\\Program Files\\ClaudeCode", names: claude },
      { folder: path.win32.join(programData, "OpenAI", "Codex"), names: ["requirements.toml"] }
    ];
  }
  return [
    { folder: platform === "darwin" ? "/Library/Application Support/ClaudeCode" : "/etc/claude-code", names: claude },
    { folder: "/etc/codex", names: ["config.toml", "managed_config.toml", "requirements.toml"] },
    { folder: "/etc/grok", names: ["managed_config.toml", "requirements.toml"] }
  ];
}

export interface ViewOnlyFilesContext {
  /** AccordAgents' own data folder (`app.getPath("userData")`). */
  userDataPath: string;
  home: string;
  /** The variables the CLIs run with (the computer's and those enabled in
   *  Settings), read each time: they can change. */
  env: () => NodeJS.ProcessEnv | Promise<NodeJS.ProcessEnv>;
  platform?: NodeJS.Platform;
}

function segmentsOf(file: string): string[] {
  return file.split(/[\\/]+/).filter(Boolean);
}

/** Whether `name` (a file name, or `sub/` for any file of that subfolder) names `rest`, the path below a folder. */
function nameMatches(name: string, rest: string[]): boolean {
  if (name.endsWith("/")) return rest.length === 2 && rest[0] === name.slice(0, -1);
  return rest.length === 1 && rest[0] === name;
}

/** A path whose own folder names make it a closed file, wherever it lies. */
export function closedByName(file: string): boolean {
  const segments = segmentsOf(file);
  const base = segments[segments.length - 1];
  if (base && NAMED_ANYWHERE.includes(base)) return true;
  for (const cli of CLI_FOLDERS) {
    const width = cli.folder.length;
    const start = segments.length - 1 - width;
    if (start < 0) continue;
    if (cli.folder.every((segment, index) => segments[start + index] === segment) && cli.names.includes(base ?? "")) return true;
  }
  return false;
}

/** The User's copies of the closed files, where the variables or the home folder put them. */
function knownFolders(context: ViewOnlyFilesContext, env: NodeJS.ProcessEnv): Array<{ folder: string; names: string[] }> {
  const folders = CLI_FOLDERS.map((cli) => ({
    folder: (cli.env && env[cli.env]?.trim()) || path.join(context.home, ...cli.home),
    names: cli.names
  }));
  // `.claude.json` sits beside `~/.claude` unless CLAUDE_CONFIG_DIR moves both.
  folders.push({ folder: context.home, names: [".claude.json"] });
  return [...folders, ...managedFolders(context.platform ?? process.platform, env)];
}

async function realOr(file: string): Promise<string> {
  return realpath(file).catch(() => file);
}

/**
 * Whether the panel must not save this file. `named` is the path the panel
 * was given, `realFile` the file it resolved to (symlinks resolved). A link
 * to a closed file (symbolic or hard), a closed file reached through a linked
 * folder, and a closed file that is itself a link (a dotfiles setup) are all
 * closed.
 */
export async function isViewOnlyFile(named: string, realFile: string, context: ViewOnlyFilesContext): Promise<boolean> {
  if (closedByName(named) || closedByName(realFile)) return true;
  const info = await stat(realFile).catch(() => undefined);
  // The app's data folder, all of it but the files a member wrote in a chat
  // folder (a chat with no project works there; chatFolder.ts). A member's
  // file with a second hard link may be one of the app's files under another
  // name, which realpath cannot tell: it is closed.
  const userData = path.resolve(context.userDataPath);
  for (const root of new Set([userData, await realOr(userData)])) {
    for (const file of [named, realFile]) {
      if (!isPathInside(root, file)) continue;
      if (!isChatMemberFile(path.relative(root, file)) || (info?.nlink ?? 1) > 1) return true;
    }
  }
  const known = knownFolders(context, await context.env());
  // Each folder and each of its files resolved at once: a few dozen lookups, mostly of files that are not there.
  const checks = await Promise.all(known.map(async ({ folder, names }) => {
    const realFolder = await realOr(folder);
    for (const root of new Set([path.resolve(folder), realFolder])) {
      for (const file of [named, realFile]) {
        if (isPathInside(root, file) && names.some((name) => nameMatches(name, segmentsOf(path.relative(root, file))))) return true;
      }
    }
    // The same file under any name: a symlink or a hard link to it.
    const exact = names.filter((name) => !name.endsWith("/")).map((name) => stat(path.join(folder, name)).catch(() => undefined));
    return (await Promise.all(exact)).some((same) => same !== undefined && info !== undefined && same.dev === info.dev && same.ino === info.ino);
  }));
  return checks.includes(true);
}
