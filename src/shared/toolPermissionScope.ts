/**
 * What an "Allow for this chat" answer on a member's permission card covers,
 * scoped the way Claude Code scopes its own "Yes, and don't ask again" (2.1.329):
 *
 * - Bash: the command's prefix, one for each command of a compound command
 *   (`Bash(mkdir:*)`; "Yes, and don't ask again for mkdir and date commands").
 * - PowerShell (the other shell Claude Code has on Windows): that very same
 *   command, since what reads Bash here would misread PowerShell.
 * - WebFetch: the domain (`WebFetch(domain:example.com)`).
 * - Browser (a page of the chat's browser, app_browser_*): the site, as the
 *   browser names it (browserSite), without a port.
 * - File edits (Edit, Write, NotebookEdit): the folder: the member's working
 *   folder for a file in it, else the file's own folder.
 * - Any other tool (WebSearch, an MCP tool): the tool itself, as the CLI's
 *   rule for it is.
 *
 * The scope is worked out once, when the card is raised, kept on its request
 * (`ChatToolPermissionRequest.chatScope`), shown on the card's option and
 * saved with the rule (`ChatAppToolApprovalPolicy.targetToolScope`), so the
 * User approves exactly what she reads. A request of a scoped tool the app
 * cannot read (a command substitution, a here-document) gets no "for this
 * chat" option: it is asked each time.
 */

import { browserSite } from "./browser";
import { type AppText, appSentence } from "./i18n/appText";

export type ChatToolPermissionScope =
  | { kind: "commands"; prefixes: string[] }
  | { kind: "domain"; domain: string }
  | { kind: "folder"; path: string };

/** How a card names the chat's browser (src/shared/browser.ts). */
export const BROWSER_PERMISSION_TOOL = "Browser";

export const CHAT_TOOL_PERMISSION_EDIT_TOOLS: readonly string[] = ["Edit", "Write", "NotebookEdit", "MultiEdit"];

const MAX_COMMAND_PREFIXES = 5;
const MAX_COMMAND_PREFIX_LENGTH = 160;
/** Constructs whose command is decided only when they run. */
const OPAQUE_COMMAND = /`|\$\(|<\(|>\(/;
/** Characters the shell reads otherwise than this parser would (a whitespace
 *  other than a space or a tab is part of a word to the shell; control
 *  characters) or that make a label read otherwise than it runs (bidi and
 *  zero-width marks). */
const UNREADABLE_TEXT = /[^\S \t]|[\u0000-\u0008\u000e-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/u;
/** Commands that run another command, a script or code they are given: their
 *  prefix is the whole command and covers only that same command, never the
 *  bare program (`Bash(sudo:*)` would allow anything); one with nothing after
 *  it is not scoped. */
const COMMAND_RUNNERS = new Set([
  "sudo", "doas", "su", "env", "exec", "eval", "command", "builtin", "nohup", "time", "timeout", "nice", "xargs", "watch",
  "caffeinate", "script", "source", ".", "open", "npx", "bunx", "pnpx",
  "bash", "sh", "zsh", "fish", "dash", "ksh", "csh", "tcsh", "python", "python3", "node", "deno", "bun", "ruby", "perl",
  "php", "lua", "osascript", "ssh", "find", "awk", "gawk", "sed", "tar", "curl", "wget", "git-shell", "parallel",
  "powershell", "pwsh", "cmd", "wsl", "winpty", "start", "py", "pythonw", "cscript", "wscript", "mshta", "rundll32", "regsvr32", "forfiles"
]);
/** Shell words that start or end a compound command: what they run is the
 *  command inside, which a prefix of them would never name. */
const SHELL_RESERVED_WORDS = new Set([
  "if", "then", "else", "elif", "fi", "for", "while", "until", "do", "done", "case", "esac", "select", "function",
  "coproc", "time", "{", "}", "!", "[[", "]]", "in"
]);
/** Programs whose first argument names what they do (`git commit`). */
const SUBCOMMAND_PROGRAMS = new Set([
  "git", "npm", "pnpm", "yarn", "cargo", "go", "docker", "kubectl", "gh", "brew", "pip", "pip3", "uv", "poetry",
  "make", "dotnet", "terraform", "aws", "gcloud", "swift", "xcodebuild", "rustup", "gradle", "mvn", "helm", "launchctl"
]);
const SCRIPT_RUNNERS = new Set(["npm", "pnpm", "yarn"]);
/** Files whose edit runs code later (a git hook, a shell's start-up file,
 *  the CLI's own settings): asked each time, never covered by a folder. In
 *  lower case: macOS and Windows open them by any. */
const PROTECTED_PATH_SEGMENTS = new Set([".git", ".claude", ".ssh", ".aws", ".gnupg", "launchagents", "launchdaemons", "start menu"]);
const PROTECTED_FILE_NAMES = new Set([
  ".bashrc", ".bash_profile", ".bash_login", ".bash_logout", ".profile", ".zshrc", ".zshenv", ".zprofile", ".zlogin", ".zlogout",
  ".gitconfig", ".gitmodules", ".npmrc", ".mcp.json", ".envrc", "profile.ps1", "microsoft.powershell_profile.ps1"
]);
/** The start of a path on a Windows drive. */
const WINDOWS_DRIVE = /^[A-Za-z]:[\\/]/;

/** Whether this tool's "for this chat" answer is scoped (the shells, WebFetch,
 *  file edits); another tool's covers the tool. */
export function chatToolPermissionIsScoped(toolName: string): boolean {
  return toolName === "Bash" || toolName === "PowerShell" || toolName === "WebFetch" || toolName === BROWSER_PERMISSION_TOOL || CHAT_TOOL_PERMISSION_EDIT_TOOLS.includes(toolName);
}

/** What "for this chat" would cover for this request; undefined when the
 *  tool is scoped and this request cannot be (it is asked each time), or
 *  when the tool is not scoped (its answer covers the tool). */
export function chatToolPermissionScope(
  toolName: string,
  toolInput: unknown,
  workingDirectory?: string
): ChatToolPermissionScope | undefined {
  const input = toolInput && typeof toolInput === "object" && !Array.isArray(toolInput) ? toolInput as Record<string, unknown> : {};
  if (toolName === "Bash") {
    const prefixes = typeof input.command === "string" ? commandPrefixes(input.command) : undefined;
    return prefixes ? { kind: "commands", prefixes } : undefined;
  }
  if (toolName === "PowerShell") {
    const command = wholeCommand(input);
    return command ? { kind: "commands", prefixes: [command] } : undefined;
  }
  if (toolName === "WebFetch" || toolName === BROWSER_PERMISSION_TOOL) {
    const domain = requestDomain(toolName, input);
    return domain ? { kind: "domain", domain } : undefined;
  }
  if (CHAT_TOOL_PERMISSION_EDIT_TOOLS.includes(toolName)) {
    const file = editedFile(input);
    if (!file || protectedFile(file)) return undefined;
    const home = workingDirectory ? normalizedAbsolute(workingDirectory) : undefined;
    const inHome = Boolean(home && within(file, home));
    const folder = inHome ? home : parentFolder(file);
    // A folder high up would cover far more than the file asked about: the
    // root or a top-level folder (/etc, /Users), and outside the working
    // folder also a user's home (/Users/name). A project may be right on a
    // Windows drive (D:\project).
    const depth = folder ? pathParts(folder).length : 0;
    return folder && depth >= (!inHome ? 3 : WINDOWS_DRIVE.test(folder) ? 1 : 2) ? { kind: "folder", path: folder } : undefined;
  }
  return undefined;
}

/** Whether the rules saved for a member cover this request (each command of
 *  a compound command by one of their prefixes, the URL's domain, the file's
 *  folder). A command that writes a file through a redirection is asked
 *  again: a command prefix never covers writing a file. */
export function chatToolPermissionCoveredByScopes(
  toolName: string,
  toolInput: unknown,
  scopes: ChatToolPermissionScope[]
): boolean {
  if (scopes.length === 0) return false;
  const input = toolInput && typeof toolInput === "object" && !Array.isArray(toolInput) ? toolInput as Record<string, unknown> : {};
  if (toolName === "Bash") {
    const prefixes = scopes.flatMap((scope) => scope.kind === "commands" ? scope.prefixes : []);
    const segments = typeof input.command === "string" ? commandSegments(input.command) : undefined;
    if (!segments || segments.length === 0 || prefixes.length === 0) return false;
    return segments.every((segment) => {
      if (segment.writes || segment.words.length === 0 || hasAssignment(segment.words)) return false;
      return prefixes.some((prefix) => prefixCovers(prefix, segment.words));
    });
  }
  if (toolName === "PowerShell") {
    const command = wholeCommand(input);
    return command !== undefined && scopes.some((scope) => scope.kind === "commands" && scope.prefixes.includes(command));
  }
  if (toolName === "WebFetch" || toolName === BROWSER_PERMISSION_TOOL) {
    const domain = requestDomain(toolName, input);
    return Boolean(domain) && scopes.some((scope) => scope.kind === "domain" && scope.domain === domain);
  }
  if (CHAT_TOOL_PERMISSION_EDIT_TOOLS.includes(toolName)) {
    const file = editedFile(input);
    return Boolean(file) && !protectedFile(file!) && scopes.some((scope) => scope.kind === "folder" && within(file!, scope.path));
  }
  return false;
}

/** Whether a saved prefix covers a command (its words, quotes removed): the
 *  same first words, one by one; a runner's (`bash -c …`, `find …`) only the
 *  very same command. */
function prefixCovers(prefix: string, words: string[]): boolean {
  const wanted = prefix.split(" ");
  if (wanted.length > words.length || wanted.some((word, index) => words[index] !== word)) return false;
  return wanted.length === words.length || !COMMAND_RUNNERS.has(programName(wanted[0]!));
}

/** The card's "for this chat" option, in Claude Code's words. */
export function chatToolPermissionScopeOptionLabel(scope: ChatToolPermissionScope): AppText {
  if (scope.kind === "commands") {
    return appSentence(`Yes, and don't ask again for ${listed(scope.prefixes)} commands in this chat`);
  }
  if (scope.kind === "domain") {
    return appSentence(`Yes, and don't ask again for ${scope.domain} in this chat`);
  }
  return appSentence(`Yes, and don't ask again for edits in ${scope.path} in this chat`);
}

/** What a saved rule covers, for the chat's system line ("Allowed @x to run
 *  mkdir commands for this chat."). */
export function chatToolPermissionScopeSummary(toolName: string, scope: ChatToolPermissionScope): AppText {
  if (scope.kind === "commands") return appSentence(`run ${listed(scope.prefixes)} commands`);
  if (scope.kind === "domain") return toolName === BROWSER_PERMISSION_TOOL ? browserUse(scope.domain) : appSentence(`fetch from ${scope.domain}`);
  return appSentence(`edit files in ${scope.path}`);
}

/** What a request to use the chat's browser asks for ("use example.com in
 *  the browser"); undefined for any other tool. Allowed once, it holds until
 *  the member's reply ends: a page is used in many calls. */
export function browserPermissionUse(toolName: string, toolInput: unknown): AppText | undefined {
  if (toolName !== BROWSER_PERMISSION_TOOL) return undefined;
  const page = browserPermissionPage(toolName, toolInput);
  return browserUse((page && browserSite(page)) ?? "a page");
}

/** The page such a request is about. */
export function browserPermissionPage(toolName: string, toolInput: unknown): string | undefined {
  const { url } = (toolInput ?? {}) as { url?: unknown };
  return toolName === BROWSER_PERMISSION_TOOL && typeof url === "string" ? url : undefined;
}

/** A scope as stored, or undefined when it is not one. */
export function normalizeChatToolPermissionScope(value: unknown): ChatToolPermissionScope | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  if (record.kind === "commands" && Array.isArray(record.prefixes)) {
    const prefixes = record.prefixes
      .filter((item): item is string => typeof item === "string" && item.trim().length > 0 && item.length <= MAX_COMMAND_PREFIX_LENGTH)
      .slice(0, MAX_COMMAND_PREFIXES);
    return prefixes.length > 0 && prefixes.length === record.prefixes.length ? { kind: "commands", prefixes } : undefined;
  }
  if (record.kind === "domain" && typeof record.domain === "string" && /^[a-z0-9.-]{1,253}$/.test(record.domain)) {
    return { kind: "domain", domain: record.domain };
  }
  if (record.kind === "folder" && typeof record.path === "string") {
    const path = normalizedAbsolute(record.path);
    return path && path === record.path ? { kind: "folder", path } : undefined;
  }
  return undefined;
}

export function chatToolPermissionScopesEqual(left: ChatToolPermissionScope | undefined, right: ChatToolPermissionScope | undefined): boolean {
  return JSON.stringify(left ?? null) === JSON.stringify(right ?? null);
}

// --- commands ------------------------------------------------------------------

interface CommandSegment {
  words: string[];
  /** Writes a file through an output redirection (`> file`, `>> file`). */
  writes: boolean;
}

/** The prefixes Claude Code's "don't ask again" would cover for a command:
 *  the program (with its subcommand for `git commit`, `npm run test`), the
 *  whole command for one that runs another command (`sudo`, `bash -c`, an
 *  interpreter). Undefined when the command cannot be read this way. */
export function commandPrefixes(command: string): string[] | undefined {
  const segments = commandSegments(command);
  if (!segments || segments.length === 0) return undefined;
  const prefixes: string[] = [];
  for (const segment of segments) {
    const prefix = segmentPrefix(segment.words);
    if (!prefix) return undefined;
    if (prefixes.includes(prefix)) continue;
    if (prefixes.length === MAX_COMMAND_PREFIXES) return undefined;
    prefixes.push(prefix);
  }
  return prefixes;
}

function segmentPrefix(words: string[]): string | undefined {
  // A command run with variables set for it (`PATH=… git status`,
  // `GIT_CONFIG_…`, `NODE_OPTIONS=…`) can run anything: not scoped.
  if (words.length === 0 || hasAssignment(words)) return undefined;
  const [program, ...args] = words;
  if (!program || /[$*?[\]{}~]/.test(program) || SHELL_RESERVED_WORDS.has(program)) return undefined;
  const name = programName(program);
  let prefix: string[];
  if (COMMAND_RUNNERS.has(name)) {
    if (args.length === 0) return undefined;
    prefix = words;
  } else if (SUBCOMMAND_PROGRAMS.has(name)) {
    // `git -C dir push`: the subcommand is not where it is looked for; the
    // bare program would cover every git command.
    if (!args[0] || args[0].startsWith("-")) return undefined;
    prefix = [program, args[0]];
    if (SCRIPT_RUNNERS.has(name) && args[0] === "run") {
      if (!args[1] || args[1].startsWith("-")) return undefined;
      prefix.push(args[1]);
    }
  } else {
    prefix = [program];
  }
  // A word of the prefix with a space in it (or none at all) would read
  // otherwise in the saved prefix.
  if (prefix.some((word) => word.length === 0 || /[ \t]/.test(word))) return undefined;
  const text = prefix.join(" ");
  return text.length <= MAX_COMMAND_PREFIX_LENGTH ? text : undefined;
}

/** The program a command names, however it is spelled: `/bin/bash`,
 *  `C:\Windows\System32\cmd.exe`, `PowerShell`. */
function programName(program: string): string {
  const name = program.slice(Math.max(program.lastIndexOf("/"), program.lastIndexOf("\\")) + 1).toLowerCase();
  return name.replace(/\.(?:exe|com|cmd|bat)$/, "");
}

/** A command as one whole, when a card's option can name it. */
function wholeCommand(input: Record<string, unknown>): string | undefined {
  const command = typeof input.command === "string" ? input.command.trim() : "";
  return command && command.length <= MAX_COMMAND_PREFIX_LENGTH && !UNREADABLE_TEXT.test(command) ? command : undefined;
}

function hasAssignment(words: string[]): boolean {
  return /^[A-Za-z_][A-Za-z0-9_]*\+?=/.test(words[0] ?? "");
}

/** A shell command split into its commands (at `&&`, `||`, `;`, `|`, `&`),
 *  each as its words with quotes removed and redirections left out. */
function commandSegments(command: string): CommandSegment[] | undefined {
  if (OPAQUE_COMMAND.test(command) || UNREADABLE_TEXT.test(command)) return undefined;
  const segments: CommandSegment[] = [];
  let words: string[] = [];
  let word = "";
  let inWord = false;
  let quote: "'" | "\"" | undefined;
  let writes = false;
  let redirect: "out" | "in" | undefined;
  let broken = false;
  const endWord = (): void => {
    if (!inWord) return;
    if (redirect) {
      if (redirect === "out" && word !== "/dev/null") writes = true;
      redirect = undefined;
    } else {
      words.push(word);
    }
    word = "";
    inWord = false;
  };
  const endSegment = (): void => {
    endWord();
    if (redirect) broken = true;
    if (words.length > 0) segments.push({ words, writes });
    else if (writes) broken = true;
    words = [];
    writes = false;
  };
  for (let index = 0; index < command.length && !broken; index++) {
    const char = command[index]!;
    const next = command[index + 1];
    if (quote) {
      if (char === quote) quote = undefined;
      // Between double quotes a backslash escapes only these: "C:\Tools\a.exe" keeps its own.
      else if (char === "\\" && quote === "\"" && next !== undefined && /["\\$`]/.test(next)) word += command[++index];
      else word += char;
      continue;
    }
    if (char === "'" || char === "\"") {
      quote = char;
      inWord = true;
      continue;
    }
    if (char === "\\") {
      if (next !== undefined) {
        word += command[++index];
        inWord = true;
      }
      continue;
    }
    if (char === " " || char === "\t") {
      endWord();
      continue;
    }
    if (char === "(" || char === ")") return undefined;
    if (char === "&" && next === ">") {
      endWord();
      index += command[index + 2] === ">" ? 2 : 1;
      redirect = "out";
      continue;
    }
    if (char === ";" || char === "|" || char === "&") {
      if ((char === "&" || char === "|") && next === char) index++;
      else if (char === "|" && next === "&") index++;
      endSegment();
      continue;
    }
    if (char === ">" || char === "<") {
      // A stream number before it (`2>`) belongs to the redirection.
      if (inWord && /^\d+$/.test(word)) {
        word = "";
        inWord = false;
      } else {
        endWord();
      }
      if (char === "<" && next === "<") return undefined;
      if (char === ">" && (next === ">" || next === "|")) index++;
      if (command[index + 1] === "&") {
        // `>&2`, `2>&1`, `>&-`: one stream into another (or closed), no
        // file. Anything else after `>&` (`>&file`, `>& ~/.zshrc`, `>&2x`)
        // is a file the shell writes.
        const rest = command.slice(index + 2);
        const stream = /^(\d+|-)(?=$|[ \t;&|<>()])/.exec(rest);
        if (stream) {
          index += 1 + stream[0].length;
          continue;
        }
        index++;
        if (char === ">") writes = true;
        redirect = char === ">" ? "out" : "in";
        continue;
      }
      redirect = char === ">" ? "out" : "in";
      continue;
    }
    word += char;
    inWord = true;
  }
  if (quote || broken) return undefined;
  endSegment();
  return broken ? undefined : segments;
}

function listed(items: string[]): string {
  if (items.length <= 1) return items[0] ?? "";
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

// --- domains and folders --------------------------------------------------------

function browserUse(site: string): AppText {
  return appSentence(`use ${site} in the browser`);
}

function requestDomain(toolName: string, input: Record<string, unknown>): string | undefined {
  if (typeof input.url !== "string") return undefined;
  if (toolName !== BROWSER_PERMISSION_TOOL) return urlDomain(input.url);
  // Another port is another site, which a domain alone does not name.
  const site = browserSite(input.url);
  return site && !site.includes(":") ? site : undefined;
}

function urlDomain(url: string): string | undefined {
  try {
    const host = new URL(url).hostname.toLowerCase().replace(/\.+$/, "");
    return host && !host.includes("*") ? host : undefined;
  } catch {
    return undefined;
  }
}

function editedFile(input: Record<string, unknown>): string | undefined {
  const raw = input.file_path ?? input.notebook_path ?? input.path;
  return typeof raw === "string" ? normalizedAbsolute(raw) : undefined;
}

/** An absolute path, POSIX or on a Windows drive (`C:\project`), with `.`
 *  and `..` resolved; undefined for a relative one, one that climbs above
 *  the root, or a Windows name that opens another file than it says. */
function normalizedAbsolute(path: string): string | undefined {
  const drive = WINDOWS_DRIVE.test(path) ? path.slice(0, 2).toUpperCase() : "";
  // On Windows `//server/share` is another computer's folder, not `/server/share`.
  if (!drive && !/^\/(?![\\/])/.test(path)) return undefined;
  const parts: string[] = [];
  for (const part of path.slice(drive.length).split(drive ? /[\\/]/ : "/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") {
      if (parts.length === 0) return undefined;
      parts.pop();
      continue;
    }
    // Windows opens `.git.`, `.git ` and `.git::$DATA` as `.git`.
    if (drive && /[. ]$|:/.test(part)) return undefined;
    parts.push(part);
  }
  return drive ? `${drive}\\${parts.join("\\")}` : `/${parts.join("/")}`;
}

/** The names in a normalized path, without its drive. */
function pathParts(path: string): string[] {
  return (WINDOWS_DRIVE.test(path) ? path.slice(2).split("\\") : path.split("/")).filter(Boolean);
}

function parentFolder(file: string): string | undefined {
  const index = file.lastIndexOf(WINDOWS_DRIVE.test(file) ? "\\" : "/");
  return index > 0 ? file.slice(0, index) : undefined;
}

function protectedFile(file: string): boolean {
  const parts = pathParts(file.toLowerCase());
  return parts.some((part) => PROTECTED_PATH_SEGMENTS.has(part)) || PROTECTED_FILE_NAMES.has(parts[parts.length - 1] ?? "");
}

/** Whether a normalized path is the folder or in it, in any case of letters on Windows. */
function within(file: string, folder: string): boolean {
  const comparable = (path: string): string => WINDOWS_DRIVE.test(path) ? path.toLowerCase().replace(/\\/g, "/") : path;
  const inner = comparable(file);
  const outer = comparable(folder);
  return outer.endsWith("/") ? inner.startsWith(outer) && inner !== outer : inner === outer || inner.startsWith(`${outer}/`);
}
