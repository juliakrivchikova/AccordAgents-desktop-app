import path from "node:path";
import type {
  ChatAgentActivityKind,
  ChatAgentMode,
  ChatAgentPermissions,
  ChatOpenedSite,
  ChatProviderKind,
  ConversationKind,
  ParticipantConfig
} from "../../shared/types";
import { chatAgentModeForKind, effectiveChatAgentPermissionsForProvider, normalizeChatAgentMode, normalizeChatAgentPermissions } from "../../shared/agentPermissions";
import { geminiModelId } from "../../shared/geminiModels";
import { ANTIGRAVITY_STEPS_TOOL, antigravityStepsPlanOp, type PlanOp } from "../../shared/taskPlan";
import { sitesOpenedByAntigravityCall } from "./openedSiteCalls";
import { antigravityCommandLine, antigravityToolActivity, cliActivityDetail, cliActivityLabel, cliOneLine } from "./cliToolActivity";

// Antigravity CLI (`agy`) discovers MCP servers from the global
// `~/.gemini/config/mcp_config.json` file only — there is no per-invocation MCP
// flag. The app therefore syncs one static `accord_agents` entry that launches
// the app's dedicated stdio-proxy launch mode, and passes the per-run bridge
// URL/token through the agy process environment. agy spawns MCP stdio servers
// with the parent environment inherited (verified empirically), so concurrent
// runs keep distinct tokens without racing on the shared config file.
export const GEMINI_MCP_URL_ENV = "ACCORD_AGENTS_MCP_URL";
export const GEMINI_MCP_TOKEN_ENV = "ACCORD_AGENTS_MCP_TOKEN";

export interface GeminiExecAppMcpOptions {
  url: string;
  token: string;
  /** The app tools this run exposes; agy is told to allow each. */
  toolNames?: string[];
}

/** The MCP server name the app's tools are under in agy's config. */
export const GEMINI_APP_MCP_SERVER = "accord_agents";

export interface GeminiExecOptions {
  sessionId?: string;
  extraReadableDirs?: string[];
  appMcp?: GeminiExecAppMcpOptions;
  agentMode?: ChatAgentMode;
  permissions?: ChatAgentPermissions;
  // Extra environment for the agy process. App-managed per-run vars (the
  // App-MCP url/token) always take precedence over entries here.
  extraEnv?: NodeJS.ProcessEnv;
  timeoutMs?: number;
  /** The User's own agy settings, so the session settings that allow the
   *  app's tools never drop her rules (geminiUserSettings). */
  userSettings?: GeminiUserSettings;
  /** Where the run's session settings file goes (in the run's own folder);
   *  without one they travel inline. */
  settingsPath?: string;
}

/** What the app could read of agy's settings.json: its `permissions`, or that
 *  it could not be read, in which case the app adds no session settings. */
export type GeminiUserSettings = { readable: true; permissions?: Record<string, unknown> } | { readable: false };

export interface GeminiExecInvocation {
  args: string[];
  env?: NodeJS.ProcessEnv;
  /** Session settings to write to options.settingsPath before the run. */
  settings?: Record<string, unknown>;
}

/** A print-mode run: agy reads its prompt from stdin when no prompt flag is
 *  given, as `cat prompt | agy` runs in a terminal (its changelog: "a piped
 *  prompt", and "no longer reading stdin when a prompt is provided via a
 *  flag"; agy 1.5.25 logs "Print mode: starting (promptLength=...)" with the
 *  whole piped prompt, 300 KB checked, and resumes with `--conversation`).
 *  A prompt in argv fails to start past 128 KB on Linux (one argument's
 *  limit) and past about 1 MB on macOS; stdin has no limit. */
export interface GeminiPrintInvocation extends GeminiExecInvocation {
  /** Written to agy's stdin, which is then closed. */
  stdin: string;
}

export interface GeminiInteractiveGoalInvocation extends GeminiExecInvocation {
  goalPrompt: string;
}

export interface BuildGeminiExecInvocationRequest {
  participant: ParticipantConfig;
  prompt: string;
  repoPath?: string;
  kind: ConversationKind;
  logFilePath?: string;
  options?: GeminiExecOptions;
}

export interface GeminiExecUsage {
  inputTokens?: number;
  outputTokens?: number;
  thinkingTokens?: number;
  totalTokens?: number;
}

export interface GeminiExecResult {
  conversationId?: string;
  status?: string;
  response?: string;
  error?: string;
  usage?: GeminiExecUsage;
}

export function buildGeminiExecInvocation(request: BuildGeminiExecInvocationRequest): GeminiPrintInvocation {
  const options = request.options ?? {};
  const mode = agentModeForRun(request.kind, options);
  const permissions = permissionsForRun("gemini-cli", mode, options);
  const args: string[] = [];

  if (options.sessionId) {
    args.push("--conversation", options.sessionId);
  }
  // No --print: the prompt goes on stdin (GeminiPrintInvocation). agy takes
  // an empty piped prompt for none and opens its terminal UI, so an empty one
  // goes as --print=, which agy answers with its own "empty prompt" error.
  const prompt = geminiPrompt(request.prompt, request.repoPath, request.kind);
  const piped = prompt.trim() !== "";
  if (!piped) {
    args.push(`--print=${prompt}`);
  }
  args.push("--output-format", "json");
  if (options.timeoutMs && options.timeoutMs > 0) {
    // Keep agy's own print-mode deadline behind the app-side runCommand timeout
    // so cancellation and timeout handling stay owned by the app.
    args.push("--print-timeout", `${Math.ceil(options.timeoutMs / 1000) + 60}s`);
  }
  if (request.logFilePath) {
    args.push("--log-file", request.logFilePath);
  }
  const model = geminiModelId(request.participant.model);
  if (model && !options.sessionId) {
    args.push("--model", model);
  }
  if (request.repoPath) {
    args.push("--add-dir", request.repoPath);
  }
  for (const dir of normalizedExtraReadableDirs(options.extraReadableDirs)) {
    args.push("--add-dir", dir);
  }
  const permissionArgs = geminiPermissionArgs(request.kind, mode, permissions, request.participant, options);
  args.push(...permissionArgs.args);

  return {
    args,
    env: geminiInvocationEnv(options),
    ...(permissionArgs.settings ? { settings: permissionArgs.settings } : {}),
    stdin: piped ? prompt : ""
  };
}

export function buildGeminiInteractiveGoalInvocation(
  request: BuildGeminiExecInvocationRequest
): GeminiInteractiveGoalInvocation {
  const options = request.options ?? {};
  const mode = agentModeForRun(request.kind, options);
  const permissions = permissionsForRun("gemini-cli", mode, options);
  const args: string[] = [];
  if (options.sessionId) {
    args.push("--conversation", options.sessionId);
  }
  if (request.logFilePath) {
    args.push("--log-file", request.logFilePath);
  }
  const model = geminiModelId(request.participant.model);
  if (model && !options.sessionId) {
    args.push("--model", model);
  }
  if (request.repoPath) {
    args.push("--add-dir", request.repoPath);
  }
  for (const dir of normalizedExtraReadableDirs(options.extraReadableDirs)) {
    args.push("--add-dir", dir);
  }
  const permissionArgs = geminiPermissionArgs(request.kind, mode, permissions, request.participant, options);
  args.push(...permissionArgs.args);
  return {
    args,
    env: geminiInvocationEnv(options),
    ...(permissionArgs.settings ? { settings: permissionArgs.settings } : {}),
    goalPrompt: `/goal ${geminiPrompt(request.prompt, request.repoPath, request.kind)}`
  };
}

/**
 * How agy is allowed to act. In the sessions view's access (`cliApprovals`)
 * agy runs in its own mode (`--mode`, its Default being `agentMode: ""`,
 * which `--mode` does not take), without skipping its confirmations: what
 * the mode would ask about, print mode refuses, as `agy -p` does in a
 * terminal (agy 1.5.14, 2026-11-21). The classic controls keep the app's
 * own mapping: granted writes and Auto-review skip every confirmation, else
 * a read-only instruction. Skip permissions (`full-access`) is agy's
 * `--dangerously-skip-permissions` in either, in agy's Default mode.
 */
function geminiPermissionArgs(
  kind: ConversationKind,
  mode: ChatAgentMode,
  permissions: ChatAgentPermissions,
  participant: Pick<ParticipantConfig, "geminiSettings">,
  options: GeminiExecOptions
): { args: string[]; settings?: Record<string, unknown> } {
  const args: string[] = [];
  let modeSettings: Record<string, unknown> | undefined;
  const ownMode = kind === "chat" && permissions.cliApprovals === true;
  // Print mode cannot answer interactive tool confirmations, so granted-write
  // and Auto-review runs of the classic controls skip them entirely.
  const skipsConfirmations = mode === "full-access" || (!ownMode && (mode === "auto" || permissions.workspaceWrite));
  if (ownMode) {
    const agyMode = geminiAgentMode(mode, permissions);
    if (agyMode) {
      args.push("--mode", agyMode);
    } else {
      modeSettings = { agentMode: "" };
    }
  }
  if (skipsConfirmations) args.push("--dangerously-skip-permissions");
  // No `--sandbox` in any mode, as agy's terminal runs by default (the User,
  // 2026-12-01). A read-only member: what agy's Default would ask about,
  // print mode refuses, and the rule is in its instructions and with every
  // chat message (ANTIGRAVITY_READ_ONLY_NOTE).
  const appTools = skipsConfirmations ? undefined : geminiAppToolSettings(options);
  const sessionSettings = geminiSessionSettings(participant, appTools);
  const settings = sessionSettings || modeSettings ? { ...(sessionSettings ?? {}), ...(modeSettings ?? {}) } : undefined;
  if (settings) {
    args.push("--settings", options.settingsPath ?? JSON.stringify(settings));
  }
  return { args, ...(settings ? { settings } : {}) };
}

/** agy's `--mode` for a member's mode and file-edit right; none for its
 *  Default, which Skip permissions runs in (its flag approves everything). */
export function geminiAgentMode(mode: ChatAgentMode, permissions: Pick<ChatAgentPermissions, "workspaceWrite">): "accept-edits" | "auto" | "plan" | undefined {
  if (mode === "full-access") return undefined;
  if (mode === "auto") return "auto";
  if (mode === "plan") return "plan";
  return permissions.workspaceWrite ? "accept-edits" : undefined;
}

/** agy takes one --settings: the member's own (its Gemini API key route)
 *  under the app-tool rules, which never set the same keys. */
function geminiSessionSettings(
  participant: Pick<ParticipantConfig, "geminiSettings">,
  appToolSettings: Record<string, unknown> | undefined
): Record<string, unknown> | undefined {
  const own = participant.geminiSettings && Object.keys(participant.geminiSettings).length > 0 ? participant.geminiSettings : undefined;
  return own || appToolSettings ? { ...(own ?? {}), ...(appToolSettings ?? {}) } : undefined;
}

/**
 * agy without --dangerously-skip-permissions cannot ask before a tool runs
 * when the app runs it: a tool no rule allows is denied, and a turn that only
 * wanted an app tool (naming the chat, say) ends with no answer (agy 1.5.x,
 * 2026-11-07). The app's own tools are allowed as Claude Code's --allowedTools
 * allows them; each asks the User itself where it must. The User's own
 * permission rules go along with them, so a session setting that replaces
 * hers instead of adding to them drops nothing; when her settings cannot be
 * read, nothing is added and agy keeps to her file alone.
 */
export function geminiAppToolSettings(options: GeminiExecOptions): Record<string, unknown> | undefined {
  const toolNames = (options.appMcp?.toolNames ?? []).filter((name) => /^[A-Za-z0-9_-]+$/.test(name));
  const user = options.userSettings ?? { readable: true };
  if (!options.appMcp || toolNames.length === 0 || !user.readable) {
    return undefined;
  }
  const own = user.permissions ?? {};
  const ownAllow = Array.isArray(own.allow) ? own.allow.filter((rule): rule is string => typeof rule === "string") : [];
  if (own.allow !== undefined && (!Array.isArray(own.allow) || ownAllow.length !== own.allow.length)) {
    // Rules the app would have to rewrite to add its own: leave them to agy.
    return undefined;
  }
  const allow = Array.from(new Set([...ownAllow, ...toolNames.map((name) => `mcp(${GEMINI_APP_MCP_SERVER}/${name})`)]));
  return { permissions: { ...own, allow } };
}

/** Reads agy's settings.json text: a missing file is no rules; a file that is
 *  not plain JSON (comments, say) is one the app does not try to understand. */
export function geminiUserSettings(settingsText: string | undefined): GeminiUserSettings {
  if (settingsText === undefined) {
    return { readable: true };
  }
  try {
    const parsed = JSON.parse(settingsText.replace(/^\uFEFF/, "")) as { permissions?: unknown } | null;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { readable: false };
    }
    const permissions = parsed.permissions;
    if (permissions === undefined) {
      return { readable: true };
    }
    return permissions && typeof permissions === "object" && !Array.isArray(permissions)
      ? { readable: true, permissions: permissions as Record<string, unknown> }
      : { readable: false };
  } catch {
    return { readable: false };
  }
}

/** agy's user settings, where its own permission rules live. */
export function geminiUserSettingsPath(homeDir: string): string {
  return path.join(homeDir, ".gemini", "antigravity-cli", "settings.json");
}

/** What agy says when headless mode denied a tool it could not ask about: its
 *  own words, without the flag advice the User cannot follow from the app, so
 *  she reads why instead of an empty reply. */
export function geminiHeadlessDenial(stderr: string): string | undefined {
  const line = stderr.split(/\r?\n/).map((text) => text.trim()).find((text) => /headless mode cannot prompt/i.test(text));
  if (!line) {
    return undefined;
  }
  return line
    .replace(/^jetski:\s*/i, "")
    .replace(/^no output produced\s*[—-]\s*/i, "")
    .split(/(?<=\.)\s+(?=[A-Z])/)
    .filter((sentence) => !/--dangerously-skip-permissions/.test(sentence))
    .join(" ")
    .replace(/^./, (first) => first.toUpperCase());
}

export function geminiAppMcpEnv(options: GeminiExecOptions = {}): NodeJS.ProcessEnv | undefined {
  if (!options.appMcp) {
    return undefined;
  }
  return {
    [GEMINI_MCP_URL_ENV]: options.appMcp.url,
    [GEMINI_MCP_TOKEN_ENV]: options.appMcp.token
  };
}

function geminiInvocationEnv(options: GeminiExecOptions): NodeJS.ProcessEnv | undefined {
  const appMcpEnv = geminiAppMcpEnv(options);
  if (!options.extraEnv && !appMcpEnv) {
    return undefined;
  }
  return { ...options.extraEnv, ...appMcpEnv };
}

export function parseGeminiExecResult(stdout: string): GeminiExecResult | undefined {
  const lines = stdout.split(/\r?\n/);
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = lines[index]?.trim();
    if (!line || !line.startsWith("{")) {
      continue;
    }
    try {
      const parsed = JSON.parse(line) as Record<string, unknown>;
      if (!parsed || typeof parsed !== "object") {
        continue;
      }
      if (!("conversation_id" in parsed) && !("response" in parsed) && !("status" in parsed)) {
        continue;
      }
      return {
        conversationId: stringField(parsed, "conversation_id"),
        status: stringField(parsed, "status"),
        response: stringField(parsed, "response"),
        error: stringField(parsed, "error"),
        usage: parseGeminiUsage(parsed.usage)
      };
    } catch {
      // Keep scanning: narration or log noise may precede the result object.
    }
  }
  return undefined;
}

export function isGeminiResumeMissText(text: string): boolean {
  return /(?:conversation|trajectory)\s+[\w-]*\s*(?:not found|does not exist)|no such conversation|unknown conversation/i.test(text);
}

// --- Live-run tailing -------------------------------------------------------
//
// agy print mode writes nothing useful to stdout until the final result JSON,
// but two on-disk artifacts update while the run progresses:
//   1. the glog file passed via `--log-file`, which names the conversation id
//      within the first seconds ("Print mode: conversation=<uuid>, sending
//      message" / "Print mode: resuming conversation <uuid>"), and
//   2. `~/.gemini/antigravity-cli/brain/<conversationId>/.system_generated/
//      logs/transcript.jsonl`, a step-indexed JSONL: each model response
//      (PLANNER_RESPONSE, with the tool calls it makes) as the call starts,
//      then each executed step (GENERIC in agy 1.5; RUN_COMMAND, VIEW_FILE,
//      ... in earlier versions) once it ends or goes to the background.
// The runner tails both: the log for an early session id (so Stop/crash does
// not lose the conversation), the transcript for the steps (geminiTranscriptStepReader).

const GEMINI_UUID_PATTERN = "[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}";
const GEMINI_LOG_CONVERSATION_PATTERNS: RegExp[] = [
  new RegExp(`Print mode: conversation=(${GEMINI_UUID_PATTERN})`),
  new RegExp(`Print mode: resuming conversation (${GEMINI_UUID_PATTERN})`),
  new RegExp(`Created conversation (${GEMINI_UUID_PATTERN})`),
  new RegExp(`Stream goroutine exited for (${GEMINI_UUID_PATTERN})`)
];

export function extractGeminiLogConversationId(logText: string): string | undefined {
  for (const pattern of GEMINI_LOG_CONVERSATION_PATTERNS) {
    const match = logText.match(pattern);
    if (match?.[1]) {
      return match[1].toLowerCase();
    }
  }
  return undefined;
}

export function geminiTranscriptPathForConversation(homeDir: string, conversationId: string): string {
  return path.join(homeDir, ".gemini", "antigravity-cli", "brain", conversationId, ".system_generated", "logs", "transcript.jsonl");
}

export type GeminiActivityKind = "command" | "tool" | "web" | "file-edit";

export interface GeminiTranscriptActivity {
  label: string;
  kind: GeminiActivityKind;
}

// Executed-step types observed in real transcripts, for a step no tool call
// was read for (geminiTranscriptStepReader): agy 1.5 writes every executed
// step as GENERIC, its name only in the call before it.
const GEMINI_TRANSCRIPT_TYPE_ACTIVITY: Record<string, GeminiTranscriptActivity> = {
  RUN_COMMAND: { label: "Running command", kind: "command" },
  VIEW_FILE: { label: "Reading file", kind: "tool" },
  VIEW_FILE_OUTLINE: { label: "Reading file outline", kind: "tool" },
  VIEW_CODE_ITEM: { label: "Reading code", kind: "tool" },
  LIST_DIR: { label: "Listing files", kind: "tool" },
  FIND_BY_NAME: { label: "Scanning files", kind: "tool" },
  GREP_SEARCH: { label: "Searching files", kind: "tool" },
  CODEBASE_SEARCH: { label: "Searching code", kind: "tool" },
  SEARCH_WEB: { label: "Using web search", kind: "web" },
  READ_URL_CONTENT: { label: "Fetching URL", kind: "web" },
  WRITE_TO_FILE: { label: "Updating files", kind: "file-edit" },
  REPLACE_FILE_CONTENT: { label: "Updating files", kind: "file-edit" },
  MULTI_REPLACE_FILE_CONTENT: { label: "Updating files", kind: "file-edit" },
  ERROR_MESSAGE: { label: "Handling a tool error", kind: "tool" },
  MCP_TOOL: { label: "Using app tool", kind: "tool" },
  GENERIC: { label: "Using tool", kind: "tool" }
};

/** A transcript line's record, or none. */
function geminiTranscriptRecord(line: string): Record<string, unknown> | undefined {
  const trimmed = line.trim();
  if (!trimmed.startsWith("{")) {
    return undefined;
  }
  try {
    const parsed = JSON.parse(trimmed) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : undefined;
  } catch {
    return undefined;
  }
}

export interface GeminiTranscriptStep {
  label: string;
  kind: ChatAgentActivityKind;
  detail?: string;
  /** The call's own key (conversation, step, call): its row, which the
   *  call's answer updates. */
  itemId?: string;
  /** How the call ended, once its answer came: "Ran …" when a command ran,
   *  failed with agy's reason when it was refused or could not run. */
  status?: "completed" | "failed";
}

/** agy's own step list (its `update_steps` call): the plan, not a row. */
export interface GeminiTranscriptPlan {
  planOp: PlanOp;
}

/** The sites a call opened, once its executed step says it ran: cards, not a row. */
export interface GeminiTranscriptSites {
  openedSites: ChatOpenedSite[];
}

/** What a transcript line adds to the run. */
export type GeminiTranscriptUpdate = GeminiTranscriptStep | GeminiTranscriptPlan | GeminiTranscriptSites;

// Lines that are not a tool call's executed step: they answer no call.
const GEMINI_TRANSCRIPT_NOT_STEPS = new Set([
  "PLANNER_RESPONSE", "USER_INPUT", "SYSTEM_MESSAGE", "CHECKPOINT", "CONVERSATION_HISTORY", "EPHEMERAL_MESSAGE", "ERROR_MESSAGE"
]);
// agy's message when a command it put in the background ends:
// `Task id "<conversation>/task-<step>" finished`, <step> being the step
// that said it went to the background.
const GEMINI_TASK_FINISHED_PATTERN = /Task id "[^"]*\/task-(\d+)" finished/;

interface GeminiTranscriptCall {
  step?: GeminiTranscriptStep;
  command?: string;
  /** agy's step list (its update_steps call): the plan once it ran. */
  planOp?: PlanOp;
  opens?: ChatOpenedSite[];
}

/** The reason agy gives for a step that failed, on one line. */
function geminiStepError(record: Record<string, unknown>): string | undefined {
  const error = typeof record.error === "string" ? record.error : undefined;
  const line = error?.split("\n").map((part) => part.trim()).filter(Boolean).join(" ");
  return line ? cliActivityDetail(line) : undefined;
}

/**
 * Reads one run's transcript lines in order into its steps, one row per tool
 * call, named as agy names it (antigravityToolActivity): a model response's
 * calls as they start (the response is written when they start; their
 * executed steps come only when they end or go to the background, a long
 * command 10 s later). The executed steps that follow answer those calls in
 * order and make no row of their own: a command that ran reads "Ran …", as
 * in agy; a refused or failed call is marked failed with agy's reason; a
 * command in the background reads "Ran …" once agy says its task finished.
 * An executed step no call was read for keeps its type's words. `cwd` lists
 * the run's folder (and its real path): paths in it read relative to it.
 */
export function geminiTranscriptStepReader(conversationId: string, cwd?: string | readonly string[]): (line: string) => GeminiTranscriptUpdate[] {
  let unanswered: GeminiTranscriptCall[] = [];
  const background = new Map<number, GeminiTranscriptCall>();
  const ran = (call: GeminiTranscriptCall): GeminiTranscriptUpdate[] => {
    if (call.opens) return [{ openedSites: call.opens }];
    return call.step && call.command !== undefined
      ? [{ ...call.step, label: cliActivityLabel(`Ran ${cliOneLine(call.command)}`), status: "completed" }]
      : [];
  };
  return (line) => {
    const record = geminiTranscriptRecord(line);
    const type = record?.type;
    if (!record || typeof type !== "string") {
      return [];
    }
    if (type === "PLANNER_RESPONSE") {
      const calls = Array.isArray(record.tool_calls) ? record.tool_calls : [];
      const step = typeof record.step_index === "number" ? record.step_index : undefined;
      unanswered = calls.map((call: unknown, index): GeminiTranscriptCall => {
        if (!call || typeof call !== "object" || Array.isArray(call)) return {};
        const { name, args } = call as { name?: unknown; args?: unknown };
        if (typeof name !== "string" || !name.trim()) return {};
        const argRecord = args && typeof args === "object" && !Array.isArray(args) ? args as Record<string, unknown> : undefined;
        // Its step list is never a row: the plan, once its executed step says it ran.
        if (name === ANTIGRAVITY_STEPS_TOOL) {
          const planOp = antigravityStepsPlanOp(name, argRecord);
          return planOp ? { planOp } : {};
        }
        const activity = antigravityToolActivity(name, argRecord, cwd);
        const command = name === "run_command" ? antigravityCommandLine(argRecord) : undefined;
        const opens = sitesOpenedByAntigravityCall(name, argRecord);
        return {
          step: { ...activity, ...(step !== undefined ? { itemId: `${conversationId}:${step}:${index}` } : {}) },
          ...(command !== undefined ? { command } : {}),
          ...(opens.length > 0 ? { opens } : {})
        };
      });
      return unanswered.flatMap((call) => call.step ? [call.step] : []);
    }
    // agy's automatic compaction as it is written, in its terminal's words (print mode has no /compact of its own).
    if (type === "CHECKPOINT") return [{ label: "Conversation compacted", kind: "status", detail: "Automatic", status: "completed" }];
    if (type === "SYSTEM_MESSAGE") {
      const finished = typeof record.content === "string" ? GEMINI_TASK_FINISHED_PATTERN.exec(record.content) : null;
      const call = finished ? background.get(Number(finished[1])) : undefined;
      if (!call) return [];
      background.delete(Number(finished?.[1]));
      return ran(call);
    }
    const answers = unanswered.length > 0 && (type === "ERROR_MESSAGE" || !GEMINI_TRANSCRIPT_NOT_STEPS.has(type));
    if (answers) {
      const call = unanswered.shift() as GeminiTranscriptCall;
      const status = record.status;
      if (type === "ERROR_MESSAGE" || status === "ERROR" || status === "INVALID") {
        if (!call.step) return [];
        const reason = geminiStepError(record);
        const detail = [call.step.detail, reason].filter(Boolean).join("\n");
        return [{ ...call.step, ...(detail ? { detail } : {}), status: "failed" }];
      }
      if (status === "RUNNING") {
        if (typeof record.step_index === "number") background.set(record.step_index, call);
        return [];
      }
      if (status !== "DONE") return [];
      return call.planOp ? [{ planOp: call.planOp }] : ran(call);
    }
    const activity = GEMINI_TRANSCRIPT_TYPE_ACTIVITY[type];
    return activity ? [{ ...activity }] : [];
  };
}

function parseGeminiUsage(value: unknown): GeminiExecUsage | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }
  const record = value as Record<string, unknown>;
  return {
    inputTokens: numberField(record, "input_tokens"),
    outputTokens: numberField(record, "output_tokens"),
    thinkingTokens: numberField(record, "thinking_tokens"),
    totalTokens: numberField(record, "total_tokens")
  };
}

export function geminiPrompt(
  prompt: string,
  repoPath: string | undefined,
  kind: ConversationKind
): string {
  if (kind !== "chat") {
    return [
      repoPath
        ? "You are running inside the selected repository in read-only mode. Inspect files as needed. Do not edit files."
        : "Answer the user's question directly. Do not inspect local files unless context is explicitly provided.",
      prompt
    ].join("\n\n");
  }
  // A chat turn is the member's message as ChatService built it: its mode,
  // workspace and what print mode cannot ask are in its session's
  // instructions, said once (antigravityAccessLines), and a
  // read-only member is reminded with every message (ANTIGRAVITY_READ_ONLY_NOTE).
  return prompt;
}

function agentModeForRun(kind: ConversationKind, options: GeminiExecOptions): ChatAgentMode {
  // Full Access is agy's Skip permissions (--dangerously-skip-permissions).
  return kind === "chat" ? chatAgentModeForKind("gemini-cli", options.agentMode) : "plan";
}

function permissionsForRun(
  providerKind: ChatProviderKind | undefined,
  mode: ChatAgentMode,
  options: GeminiExecOptions
): ChatAgentPermissions {
  return effectiveChatAgentPermissionsForProvider(providerKind, mode, normalizeChatAgentPermissions(options.permissions));
}

function normalizedExtraReadableDirs(dirs: string[] | undefined): string[] {
  const seen = new Set<string>();
  const normalized: string[] = [];
  for (const dir of dirs ?? []) {
    const trimmed = dir.trim();
    if (!trimmed || seen.has(trimmed)) {
      continue;
    }
    seen.add(trimmed);
    normalized.push(trimmed);
  }
  return normalized;
}

function stringField(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key];
  return typeof value === "string" ? value : undefined;
}

function numberField(record: Record<string, unknown>, key: string): number | undefined {
  const value = record[key];
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}
