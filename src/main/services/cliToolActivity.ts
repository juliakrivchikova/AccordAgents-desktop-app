// What a member's tool call says in its activity row: its CLI's own words for
// that call, not the app's ("Using Bash" told the User nothing, 2026-11-22).
//
// Claude Code 2.1.330 (verified in a real interactive session and in the
// CLI's own code): while a shell command, a read or a search runs, its line
// is "Running <description in its -ing form, or the command cut to 50
// characters>", "Reading <file>", "Searching for <pattern>", "Finding
// <pattern>"; an edit, a new file, a fetch, a web search and a subagent are
// rows of their own, "Update(<file>)", "Write(<file>)", "Fetch(<url>)", "Web
// Search("<query>")", "Agent(<description>)"; one MCP call is "<server> -
// <tool> (MCP)" (its live line, "Calling <server>…", names the server only, so
// one row per call takes the name the CLI gives the call). Paths are relative
// to the session's folder, as the CLI shows them; newlines read as spaces.

import path from "node:path";
import type { AgentToolSurface } from "../../shared/agentToolSurface";
import type { ChatAgentActivityKind, ChatOpenedSite } from "../../shared/types";
import { claudeRunningTitle } from "./claudeRunningTitle";

/** Where Claude Code cuts a command, a pattern or a URL in its line (its
 *  `Yx`): 49 characters and "…". */
export const CLI_ACTIVITY_SUMMARY_MAX_CHARS = 50;
/** A row is one line: what is kept of a label, at most. */
export const CLI_ACTIVITY_LABEL_MAX_CHARS = 200;
/** The whole invocation a row opens to (a command, an MCP call's arguments),
 *  at most: a heredoc that writes a file must not grow every reply. */
export const CLI_ACTIVITY_DETAIL_MAX_CHARS = 1_800;

export interface CliToolActivity {
  label: string;
  kind: ChatAgentActivityKind;
  detail?: string;
}

export interface ClaudeToolActivityContext {
  /** The session's folder (the CLI's `system/init` cwd). */
  cwd?: string;
  /** MCP servers by the name their tools carry (`claude_ai_Context7`), as
   *  the CLI named them in `system/init` (`claude.ai Context7`). */
  mcpServerNames?: ReadonlyMap<string, string>;
  /** Sites the calls still running open, by the call's id: opened once the
   *  call has answered. */
  openingSites?: Map<string, ChatOpenedSite[]>;
  /** What the CLI said in `system/init` its session can use. */
  toolSurface?: AgentToolSurface;
  /** The calls the member is writing now, by their ids, and the message they
   *  are in (claude/begunCalls.ts). */
  begunCalls?: { ids: Set<string>; messageId?: string };
}

/** Text on one line: newlines and runs of spaces read as one space. */
export function cliOneLine(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

/** How wide a character is on Claude Code's screen: a control character
 *  (a newline, a tab) takes no column. */
function cliColumns(char: string): number {
  return /[\u0000-\u001f\u007f-\u009f]/.test(char) ? 0 : 1;
}

/** Text cut the way Claude Code cuts it, then put on one line: at most `max`
 *  columns, the last of them "…", where a newline takes no column (so
 *  "sleep 3\necho line-2\n…" keeps more characters than a one-line command). */
export function cliTruncate(value: string, max: number): string {
  let kept = "";
  let columns = 0;
  let cut = false;
  for (const char of value) {
    const width = cliColumns(char);
    if (columns + width > max - 1) {
      // One more column fits only if nothing follows it.
      cut = true;
      break;
    }
    kept += char;
    columns += width;
  }
  if (!cut) return cliOneLine(value);
  const rest = value.slice(kept.length);
  let restColumns = 0;
  for (const char of rest) {
    restColumns += cliColumns(char);
    if (columns + restColumns > max) return `${cliOneLine(kept)}…`;
  }
  return cliOneLine(value);
}

/** A label as a row keeps it: one line, CLI_ACTIVITY_LABEL_MAX_CHARS at most. */
export function cliActivityLabel(value: string): string {
  return cliTruncate(cliOneLine(value), CLI_ACTIVITY_LABEL_MAX_CHARS);
}

/** An invocation as a row keeps it, with how much was left out. */
export function cliActivityDetail(value: string | undefined): string | undefined {
  const normalized = value?.trimEnd();
  if (!normalized) return undefined;
  if (normalized.length <= CLI_ACTIVITY_DETAIL_MAX_CHARS) return normalized;
  let keep = CLI_ACTIVITY_DETAIL_MAX_CHARS;
  let marker = `… [+${normalized.length - keep} chars omitted]`;
  while (keep + marker.length > CLI_ACTIVITY_DETAIL_MAX_CHARS) {
    keep = Math.max(0, CLI_ACTIVITY_DETAIL_MAX_CHARS - marker.length);
    marker = `… [+${normalized.length - keep} chars omitted]`;
  }
  return `${normalized.slice(0, keep)}${marker}`;
}

/** A path as Claude Code's transcript shows it: relative to the session's
 *  folder when inside it, else as given. */
export function cliDisplayPath(filePath: string, cwd: string | undefined): string {
  if (!cwd || !path.isAbsolute(filePath)) return filePath;
  const relative = path.relative(cwd, filePath);
  const outside = relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative);
  return relative && !outside ? relative : filePath;
}

/** The server and tool of an MCP tool's name (`mcp__<server>__<tool>`). */
export function mcpToolParts(name: string): { server: string; tool: string } | undefined {
  const match = /^mcp__(.+?)__(.+)$/.exec(name);
  return match ? { server: match[1], tool: match[2] } : undefined;
}

/** The name an MCP server's tools carry: what is not a letter, a digit, "_"
 *  or "-" in its configured name becomes "_" (`claude.ai Context7` →
 *  `claude_ai_Context7`). */
export function mcpServerToolPrefix(serverName: string): string {
  return serverName.replace(/[^a-zA-Z0-9_-]/g, "_");
}

function stringInput(input: Record<string, unknown> | undefined, key: string): string | undefined {
  const value = input?.[key];
  return typeof value === "string" && value.trim() ? value : undefined;
}

/** The app's own MCP server. What its tools carry and answer (a message, a
 *  request, a document, a note) the app keeps itself, so a step of it keeps
 *  short arguments only (an id, a limit), never such a body a second time. */
export const APP_MCP_SERVER = "accord_agents";
const APP_TOOL_DETAIL_MAX_CHARS = 200;

const APP_TOOL_REFUSAL_STATUS = /^(error|rejected|denied|unsupported|failed)$/i;
/** A refusal is never longer than this; a longer answer is not parsed. */
const APP_TOOL_REFUSAL_MAX_CHARS = 20_000;

/** Whether a step of the app's own tools keeps what the tool answered: a
 *  refusal (its reason: "ok": false, a status of error, rejected, denied,
 *  unsupported or failed, or an MCP error result) and a short answer stay;
 *  a long answer is what the app keeps itself (the messages read, a
 *  document). */
export function appToolOutputKept(output: string, isError: boolean): boolean {
  if (isError || output.length <= APP_TOOL_DETAIL_MAX_CHARS) return true;
  if (output.length > APP_TOOL_REFUSAL_MAX_CHARS || !output.trimStart().startsWith("{")) return false;
  try {
    const parsed = JSON.parse(output) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return false;
    const { ok, status } = parsed as { ok?: unknown; status?: unknown };
    return ok === false || (typeof status === "string" && APP_TOOL_REFUSAL_STATUS.test(status));
  } catch {
    return false;
  }
}

/** Claude Code tools that get no row: the CLI draws nothing when they are
 *  called. ExitPlanMode is its "Exit plan mode?" dialog, which is the plan
 *  card here; EnterPlanMode's "Entered plan mode" comes only with its result
 *  (a row is drawn at the call, so it could say so of a call she declined),
 *  and the mode chip follows the CLI into plan mode. */
export const CLAUDE_TOOLS_WITHOUT_ROW: ReadonlySet<string> = new Set(["ExitPlanMode", "EnterPlanMode"]);

/** A call's arguments as compact JSON ("" when there are none or they do
 *  not serialize). */
function compactJson(value: unknown): string {
  if (value === undefined || value === null) return "";
  try {
    return JSON.stringify(value) ?? "";
  } catch {
    return "";
  }
}

/** A call's arguments as its row keeps them: compact JSON. */
function jsonDetail(value: unknown, server?: string, compact = compactJson(value)): string | undefined {
  if (!compact || (typeof value === "object" && value !== null && Object.keys(value as Record<string, unknown>).length === 0)) return undefined;
  if (server === APP_MCP_SERVER && compact.length > APP_TOOL_DETAIL_MAX_CHARS) return undefined;
  return cliActivityDetail(compact);
}

/** A Claude Code tool call's row, in the CLI's words for it. */
export function claudeToolActivity(
  name: string,
  input: Record<string, unknown> | undefined,
  context: ClaudeToolActivityContext = {}
): CliToolActivity {
  const text = (key: string) => stringInput(input, key);
  const file = (key: string) => {
    const value = text(key);
    return value ? cliDisplayPath(value, context.cwd) : undefined;
  };
  const cut = (value: string) => cliTruncate(value, CLI_ACTIVITY_SUMMARY_MAX_CHARS);
  const row = (label: string, kind: ChatAgentActivityKind, detail?: string): CliToolActivity => ({
    label: cliActivityLabel(label),
    kind,
    ...(detail ? { detail } : {})
  });
  switch (name) {
    case "Bash":
    case "PowerShell": {
      const command = text("command");
      const description = text("description");
      const detail = cliActivityDetail(command);
      if (description) return row(claudeRunningTitle(cliOneLine(description)) ?? cliOneLine(description), "command", detail);
      return command ? row(`Running ${cut(command)}`, "command", detail) : row("Running command", "command");
    }
    case "Read": {
      const target = file("file_path");
      return row(target ? `Reading ${target}` : "Reading file", "tool");
    }
    case "Grep": {
      const pattern = text("pattern");
      return row(pattern ? `Searching for ${cut(pattern)}` : "Searching", "tool");
    }
    case "Glob": {
      const pattern = text("pattern");
      return row(pattern ? `Finding ${cut(pattern)}` : "Finding files", "tool");
    }
    case "Edit":
    case "MultiEdit": {
      const target = file("file_path");
      return row(target ? `Update(${target})` : "Update", "file-edit");
    }
    case "Write": {
      const target = file("file_path");
      return row(target ? `Write(${target})` : "Write", "file-edit");
    }
    case "NotebookEdit": {
      const target = file("notebook_path");
      return row(target ? `Edit Notebook(${target})` : "Edit Notebook", "file-edit");
    }
    case "WebFetch": {
      const url = text("url");
      return row(url ? `Fetch(${url})` : "Fetch", "web");
    }
    case "WebSearch": {
      const query = text("query");
      return row(query ? `Web Search("${cliOneLine(query)}")` : "Web Search", "web");
    }
    case "Task":
    case "Agent": {
      const description = text("description");
      return row(description ? `Agent(${cliOneLine(description)})` : "Agent", "tool", cliActivityDetail(text("prompt")));
    }
    default: {
      const mcp = mcpToolParts(name);
      if (mcp) {
        const server = context.mcpServerNames?.get(mcp.server) ?? mcp.server;
        return row(`${server} - ${mcp.tool} (MCP)`, "tool", jsonDetail(input, mcp.server));
      }
      return row(name, "tool", jsonDetail(input));
    }
  }
}

/** What Claude Code's line says while the model still writes one of these
 *  calls (2.1.355, its real terminal, 2027-01-01). Its other calls have no
 *  line there until they are whole. */
const CLAUDE_BEGUN_LABELS: Readonly<Record<string, string>> = {
  Bash: "Running 1 shell command…",
  PowerShell: "Running 1 shell command…",
  Read: "Reading 1 file…",
  Grep: "Searching for 1 pattern…",
  Glob: "Searching for 1 pattern…"
};

/** A call the member began to write, its arguments not known yet: the CLI's
 *  words for it, else what its row says without them ("Write", "papers -
 *  revise_paper (MCP)"). */
export function claudeBegunToolActivity(name: string, context: ClaudeToolActivityContext = {}): CliToolActivity {
  const { kind, label } = claudeToolActivity(name, undefined, context);
  return { kind, label: CLAUDE_BEGUN_LABELS[name] ?? label };
}

// Codex 0.155.1's TUI (verified in a real interactive session): a shell
// command is "Ran <command>" once it ran (with its shell wrapper taken off);
// reading, listing and searching commands are "Read <file>", "List <path>",
// "Search <query>" under "Explored"; an edit is "Edited <file> (+1 -1)",
// "Added <file> (+1 -0)", "Deleted <file>"; a web search "Searching the web",
// then "Searched the web for <query>"; an MCP call "Calling
// <server>.<tool>(<arguments>)", then "Called …". A command still running, an
// edit not applied yet and a step the User declined have no line of their own
// there; their rows say "Running …", "Editing …", "Declined …", never that the
// step happened.

/** How a Codex item ended: Codex's own status ("completed", "failed",
 *  "declined"), or none while it runs. */
export type CodexItemStatus = string | undefined;

function codexDeclined(status: CodexItemStatus): boolean {
  return status === "declined";
}

const POSIX_SHELL_WRAPPER = /^(?:\S*\/)?(?:bash|zsh|sh)\s+-l?c\s+(['"])([\s\S]*)\1\s*$/;
// Codex on Windows runs `"C:\\…\\powershell.exe" -Command '…'`.
const POWERSHELL_WRAPPER = /^(?:"[^"]*?(?:powershell|pwsh)(?:\.exe)?"|\S*?(?:powershell|pwsh)(?:\.exe)?)(?:\s+-(?:NoProfile|NoLogo|NonInteractive))*\s+-Command\s+(['"])([\s\S]*)\1\s*$/i;

/** The command as Codex's TUI shows it: a `bash -lc '…'` (on Windows a
 *  `powershell.exe -Command '…'`) wrapper taken off. */
export function codexDisplayCommand(command: string): string {
  const match = POSIX_SHELL_WRAPPER.exec(command.trim()) ?? POWERSHELL_WRAPPER.exec(command.trim());
  if (!match) return command.trim();
  return match[1] === "'" ? match[2].replace(/'\\''/g, "'") : match[2].replace(/\\(["\\$`])/g, "$1");
}

export interface CodexCommandAction {
  type?: string;
  command?: string;
  name?: string;
  path?: string | null;
  query?: string | null;
}

/** One exploring action's line: "Read a.ts", "List src", "Search foo in src". */
function codexExploreLine(action: CodexCommandAction): string | undefined {
  switch (action.type) {
    case "read":
      return action.name || action.path ? `Read ${action.name || action.path}` : undefined;
    case "listFiles":
      return `List ${action.path || codexDisplayCommand(action.command ?? "")}`.trimEnd();
    case "search":
      if (action.query) return action.path ? `Search ${action.query} in ${action.path}` : `Search ${action.query}`;
      return `Search ${codexDisplayCommand(action.command ?? "")}`.trimEnd();
    default:
      return undefined;
  }
}

/** A Codex command's row: its exploring lines when all it does is read, list
 *  or search; else "Running …" while it runs and "Ran …" once it ran (a
 *  failing command ran too); one the User declined is "Declined …". */
export function codexCommandActivity(
  command: string | undefined,
  actions: readonly CodexCommandAction[] | undefined,
  finished: boolean,
  status?: CodexItemStatus
): CliToolActivity {
  const detail = cliActivityDetail(command);
  const explore = actions && actions.length > 0 ? actions.map(codexExploreLine) : [];
  const declined = codexDeclined(status);
  if (explore.length > 0 && explore.every((line): line is string => Boolean(line))) {
    const lines = explore.join(", ");
    return { label: cliActivityLabel(declined ? `Declined ${lines}` : lines), kind: "tool", ...(detail ? { detail } : {}) };
  }
  const verb = declined ? "Declined" : finished ? "Ran" : "Running";
  if (!command?.trim()) return { label: `${verb} command`, kind: "command" };
  return { label: cliActivityLabel(`${verb} ${codexDisplayCommand(command)}`), kind: "command", ...(detail ? { detail } : {}) };
}

/** A Codex MCP call's row: "Calling server.tool({…})", then "Called …". */
export function codexMcpActivity(server: string | undefined, tool: string | undefined, args: unknown, finished: boolean): CliToolActivity {
  const name = [server, tool].filter(Boolean).join(".") || "tool";
  const compact = compactJson(args);
  const detail = jsonDetail(args, server, compact);
  return {
    label: cliActivityLabel(`${finished ? "Called" : "Calling"} ${name}(${compact})`),
    kind: "tool",
    ...(detail ? { detail } : {})
  };
}

/** A Codex web search's row. */
export function codexWebSearchActivity(query: string | undefined, finished: boolean): CliToolActivity {
  const shown = query?.trim() ? cliOneLine(query) : undefined;
  return {
    label: cliActivityLabel(finished && shown ? `Searched the web for ${shown}` : "Searching the web"),
    kind: "web",
    ...(shown ? { detail: shown } : {})
  };
}

export interface CodexFileChange {
  path?: string;
  kind?: string;
  diff?: string;
}

function diffCounts(diff: string | undefined, kind: string | undefined): { added: number; removed: number } | undefined {
  if (!diff) return undefined;
  const lines = diff.replace(/\n$/, "").split("\n");
  // A new file may come as its content rather than a diff: every line is added.
  if (kind === "add" && !diff.includes("@@") && !lines.every((line) => line.startsWith("+"))) {
    return { added: lines.length, removed: 0 };
  }
  let added = 0;
  let removed = 0;
  // Header lines ("--- a/x", "+++ b/x") only come before the first hunk.
  let inHunks = !diff.includes("@@");
  for (const line of lines) {
    if (line.startsWith("@@")) {
      inHunks = true;
      continue;
    }
    if (!inHunks) continue;
    if (line.startsWith("+")) added += 1;
    else if (line.startsWith("-")) removed += 1;
  }
  return { added, removed };
}

/** A Codex edit's row once applied: "Edited a.ts (+1 -1)", "Added d.txt
 *  (+1 -0)", "Deleted old.ts", "Edited 3 files (+9 -2)"; before that (still
 *  proposed, or it failed to apply) "Editing …", and "Declined …" when the
 *  User declined it. */
export function codexFileChangeActivity(
  changes: readonly CodexFileChange[],
  cwd: string | undefined,
  detail: string | undefined,
  applied = true,
  status?: CodexItemStatus
): CliToolActivity {
  const files = changes.filter((change) => change.path);
  const counts = files.filter((change) => change.kind !== "delete").map((change) => diffCounts(change.diff, change.kind));
  let total: { added: number; removed: number } | undefined = { added: 0, removed: 0 };
  for (const count of counts) {
    total = count && total ? { added: total.added + count.added, removed: total.removed + count.removed } : undefined;
  }
  const suffix = total ? ` (+${total.added} -${total.removed})` : "";
  const done = applied && status !== "failed" && !codexDeclined(status);
  const verb = (kind: string | undefined) => codexDeclined(status)
    ? "Declined"
    : kind === "add"
      ? (done ? "Added" : "Adding")
      : kind === "delete" ? (done ? "Deleted" : "Deleting") : (done ? "Edited" : "Editing");
  let label: string;
  if (files.length === 1) {
    const only = files[0];
    label = `${verb(only.kind)} ${cliDisplayPath(only.path ?? "", cwd)}${only.kind === "delete" ? "" : suffix}`;
  } else {
    label = files.length > 1 ? `${verb("update")} ${files.length} files${suffix}` : `${verb("update")} files`;
  }
  return { label: cliActivityLabel(label), kind: "file-edit", ...(detail ? { detail } : {}) };
}

// Antigravity CLI 1.5.19 (agy; verified in a real interactive session,
// 2026-11-29): a read is "Reading file…" while it runs, then "Exploring 1 file
// (calc.py)"; a shell command "Running command…", its line "Running (<the
// command>)", then "Ran" (geminiTranscriptStepReader). Print mode writes each call in its transcript
// (PLANNER_RESPONSE `tool_calls`) as the tool's name and its arguments, each
// argument JSON text (`"Path": "\"/repo/calc.py\""`); its executed steps only
// as GENERIC lines, without the name. A row names the step and what it is
// about: "Reading calc.py", "Running python3 -c …".

/** One argument of an agy call, its JSON text read ("\"a.py\"" is a.py,
 *  "true" is true); text that is not JSON as it is. */
export function antigravityArgument(args: Record<string, unknown> | undefined, key: string): unknown {
  const value = args?.[key];
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return value;
  }
}

/** What agy's `call_mcp_tool` calls: the server, its tool and the tool's
 *  arguments. None without a tool. */
export function antigravityMcpCall(args: Record<string, unknown> | undefined): { server?: string; tool: string; input: unknown } | undefined {
  const text = (...keys: string[]): string | undefined => keys.map((key) => antigravityArgument(args, key))
    .find((value): value is string => typeof value === "string" && value.trim() !== "")?.trim();
  const server = text("ServerName", "serverName", "server");
  const tool = text("ToolName", "toolName", "tool");
  return tool ? { ...(server ? { server } : {}), tool, input: antigravityArgument(args, "Arguments") ?? antigravityArgument(args, "arguments") } : undefined;
}

/** The command an agy `run_command` call runs. */
export function antigravityCommandLine(args: Record<string, unknown> | undefined): string | undefined {
  const value = antigravityArgument(args, "CommandLine");
  return typeof value === "string" && value.trim() ? value : undefined;
}

/** A path as agy's rows show it: relative to the run's folder (given as it
 *  was opened and as its real path, since agy may write either) when inside. */
function antigravityDisplayPath(filePath: string, cwd: string | readonly string[] | undefined): string {
  for (const folder of typeof cwd === "string" ? [cwd] : cwd ?? []) {
    const shown = cliDisplayPath(filePath, folder);
    if (shown !== filePath) return shown;
  }
  return filePath;
}

/** An agy call's row, in the CLI's words for it. */
export function antigravityToolActivity(name: string, args: Record<string, unknown> | undefined, cwd?: string | readonly string[]): CliToolActivity {
  const text = (...keys: string[]): string | undefined => {
    for (const key of keys) {
      const value = antigravityArgument(args, key);
      if (typeof value === "string" && value.trim()) return value;
    }
    return undefined;
  };
  const file = (...keys: string[]) => {
    const value = text(...keys);
    return value ? antigravityDisplayPath(value, cwd) : undefined;
  };
  const cut = (value: string) => cliTruncate(value, CLI_ACTIVITY_SUMMARY_MAX_CHARS);
  const row = (label: string, kind: ChatAgentActivityKind, detail?: string): CliToolActivity => ({
    label: cliActivityLabel(label),
    kind,
    ...(detail ? { detail } : {})
  });
  // What the model said the call is for, for a tool with no words of its own.
  const summary = text("toolSummary", "toolAction");
  switch (name) {
    case "run_command": {
      const command = antigravityCommandLine(args);
      return command ? row(`Running ${cliOneLine(command)}`, "command", cliActivityDetail(command)) : row("Running command", "command");
    }
    case "read_file":
    case "view_file":
    case "view_file_outline":
    case "view_code_item": {
      const target = file("Path", "AbsolutePath", "File", "TargetFile");
      return row(target ? `Reading ${target}` : "Reading file", "tool");
    }
    case "list_dir": {
      const target = file("DirectoryPath", "Path");
      return row(target ? `Listing ${target}` : "Listing files", "tool");
    }
    case "grep_search": {
      const query = text("Query", "Pattern");
      return row(query ? `Searching for ${cut(query)}` : "Searching files", "tool");
    }
    case "find_by_name": {
      const pattern = text("Pattern", "Query");
      return row(pattern ? `Finding ${cut(pattern)}` : "Finding files", "tool");
    }
    case "code_search":
    case "codebase_search": {
      const query = text("Query");
      return row(query ? `Searching code for ${cut(query)}` : "Searching code", "tool");
    }
    case "write_to_file":
    case "write_file": {
      const target = file("TargetFile", "Path");
      return row(target ? `Writing ${target}` : "Writing file", "file-edit");
    }
    case "replace_file_content":
    case "multi_replace_file_content":
    case "edit_file": {
      const target = file("TargetFile", "Path");
      return row(target ? `Editing ${target}` : "Editing file", "file-edit");
    }
    case "search_web": {
      const query = text("query", "Query");
      return row(query ? `Searching the web for ${cliOneLine(query)}` : "Searching the web", "web", query ? cliOneLine(query) : undefined);
    }
    case "read_url_content": {
      const url = text("Url", "url");
      return row(url ? `Fetching ${url}` : "Fetching URL", "web");
    }
    case "call_mcp_tool": {
      const call = antigravityMcpCall(args);
      const called = [call?.server, call?.tool].filter(Boolean).join(".");
      return row(called ? `Calling ${called}` : summary ?? "Calling MCP tool", "tool", jsonDetail(call?.input, call?.server));
    }
    default: {
      // An MCP tool agy calls by its own name: mcp_<server>_<tool>.
      const appTool = name.startsWith(`mcp_${APP_MCP_SERVER}_`) ? name.slice(`mcp_${APP_MCP_SERVER}_`.length) : undefined;
      if (appTool) return row(`Calling ${APP_MCP_SERVER}.${appTool}`, "tool");
      return row(summary ?? name, "tool");
    }
  }
}
