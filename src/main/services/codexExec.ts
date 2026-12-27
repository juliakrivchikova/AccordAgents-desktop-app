import { createReadStream } from "node:fs";
import { readFile } from "node:fs/promises";
import { createInterface } from "node:readline";
import type {
  ChatAgentActivityEvent,
  ChatAgentActivityKind,
  ChatAgentMode,
  ChatAgentPermissions,
  ChatProviderKind,
  ChatReasoningEffort,
  ConversationKind,
  GitDiffMode,
  ParticipantConfig
} from "../../shared/types";
import { effectiveChatAgentPermissionsForProvider, normalizeChatAgentMode, normalizeChatAgentPermissions } from "../../shared/agentPermissions";
import { codexCommandActivity, codexFileChangeActivity, codexMcpActivity, codexWebSearchActivity, type CliToolActivity } from "./cliToolActivity";
import { CODEX_APP_MCP_TOOL_TIMEOUT_SEC } from "./cliAgents/constants";

export const CODEX_APP_SERVER_MCP_TOKEN_ENV = "ACCORD_AGENTS_MCP_TOKEN";
export type CodexLiveOutputKind = "tool" | "text";

export interface CodexLiveOutputEvent {
  kind: CodexLiveOutputKind;
  text: string;
  cumulative?: string;
  activityKind?: ChatAgentActivityKind;
  activityStatus?: ChatAgentActivityEvent["status"];
  activityItemId?: string;
}

export type CodexLiveOutputCallback = (event: CodexLiveOutputEvent) => void;
export type CodexSessionIdCallback = (sessionId: string) => void;

export interface CodexExecRoleOptions {
  instructions: string;
}

export interface CodexExecAppMcpOptions {
  url: string;
  token: string;
}

export interface CodexExecRemoteSandboxOptions {
  // The remote worker box is a dedicated dev environment. For non-git work we
  // can keep workspace-write and open only the needed network/git roots; for
  // git-backed proof/implementation runs Codex needs full Git metadata access.
  networkAccess?: boolean;
  gitWritableRoot?: string;
  dangerFullAccess?: boolean;
}

export interface CodexExecOptions {
  sessionId?: string;
  extraReadableDirs?: string[];
  role?: CodexExecRoleOptions;
  appMcp?: CodexExecAppMcpOptions;
  agentMode?: ChatAgentMode;
  permissions?: ChatAgentPermissions;
  // When true, do NOT run no-repo sessions as `--ephemeral`, so codex persists
  // the rollout and `codex exec resume <sessionId>` can continue the session
  // (required for the remote offline-permission round-trip). Mirrors the
  // app-server `ephemeral: !persistSession` behavior used by local chat.
  persistSession?: boolean;
  remoteSandbox?: CodexExecRemoteSandboxOptions;
  // Extra environment for the codex process. App-managed per-run vars (the
  // App-MCP token) always take precedence over entries here.
  extraEnv?: NodeJS.ProcessEnv;
  // `-c` overrides this computer's Codex takes on every launch
  // (codexLaunchConfigOverrides: its node_repl reaching Chrome).
  launchConfigOverrides?: string[];
}

export interface CodexExecInvocation {
  args: string[];
  input: string;
  env?: NodeJS.ProcessEnv;
}

export interface BuildCodexExecInvocationRequest {
  participant: ParticipantConfig;
  prompt: string;
  outputPath: string;
  repoPath?: string;
  diffMode?: GitDiffMode;
  kind: ConversationKind;
  options?: CodexExecOptions;
}

export function buildCodexExecInvocation(request: BuildCodexExecInvocationRequest): CodexExecInvocation {
  const options = request.options ?? {};
  const resuming = Boolean(options.sessionId);
  const mode = agentModeForRun(request.kind, options);
  const permissions = permissionsForRun("codex-cli", mode, options);
  const sandboxMode = codexSandboxMode(mode, permissions, options.remoteSandbox);
  const args = resuming
    ? [
        "exec",
        "resume",
        "--json",
        "--output-last-message",
        request.outputPath,
        options.sessionId as string,
        "-"
      ]
    : [
        "exec",
        "--sandbox",
        sandboxMode,
        "--json",
        "--output-last-message",
        request.outputPath,
        "-"
      ];

  if (request.participant.model && !resuming) {
    args.splice(args.length - 1, 0, "--model", request.participant.model);
  }
  const reasoningEffort = codexReasoningEffort(request.participant.reasoningEffort);
  if (reasoningEffort) {
    insertCodexOptionBeforePrompt(args, resuming, "-c", `model_reasoning_effort=${tomlString(reasoningEffort)}`);
  }
  // Added-provider routing (custom model_provider, key env var, auth preference)
  // applies to fresh and resumed sessions alike: a resumed thread still has to
  // reach the same backend.
  for (const override of [...(request.participant.codexConfigOverrides ?? []), ...(options.launchConfigOverrides ?? [])]) {
    insertCodexOptionBeforePrompt(args, resuming, "-c", override);
  }
  if (!resuming) {
    for (const dir of normalizedExtraReadableDirs(options.extraReadableDirs)) {
      args.splice(args.length - 1, 0, "--add-dir", dir);
    }
  }
  if (request.repoPath && !resuming) {
    args.splice(1, 0, "--cd", request.repoPath);
    if (request.kind === "chat") {
      args.splice(1, 0, "--skip-git-repo-check");
    }
  } else if (!request.repoPath && !resuming) {
    const noRepoFlags = options.persistSession
      ? ["--skip-git-repo-check", "--ignore-rules"]
      : ["--skip-git-repo-check", "--ephemeral", "--ignore-rules"];
    args.splice(1, 0, ...noRepoFlags);
  } else if (!request.repoPath && resuming) {
    args.splice(2, 0, "--skip-git-repo-check");
  } else if (request.kind === "chat" && resuming) {
    args.splice(2, 0, "--skip-git-repo-check");
  }
  if (resuming) {
    insertCodexOptionBeforePrompt(
      args,
      resuming,
      "-c",
      `sandbox_mode=${tomlString(sandboxMode)}`
    );
  }
  if (sandboxMode === "workspace-write" && options.remoteSandbox?.networkAccess) {
    insertCodexOptionBeforePrompt(args, resuming, "-c", "sandbox_workspace_write.network_access=true");
  }
  if (sandboxMode === "workspace-write" && options.remoteSandbox?.gitWritableRoot) {
    insertCodexOptionBeforePrompt(
      args,
      resuming,
      "-c",
      `sandbox_workspace_write.writable_roots=[${tomlString(options.remoteSandbox.gitWritableRoot)}]`
    );
  }
  // `codex exec` has no interactive callback channel in AccordAgents. Always
  // override ambient config so every one-shot and remote run fails closed.
  insertCodexOptionBeforePrompt(
    args,
    resuming,
    "-c",
    `approval_policy=${tomlString("never")}`
  );
  if (options.role) {
    insertCodexOptionBeforePrompt(args, resuming, "-c", `developer_instructions=${tomlString(options.role.instructions)}`);
  }
  if (options.appMcp) {
    insertCodexOptionBeforePrompt(
      args,
      resuming,
      "-c",
      `mcp_servers.accord_agents.url=${tomlString(options.appMcp.url)}`,
      "-c",
      `mcp_servers.accord_agents.bearer_token_env_var=${tomlString(CODEX_APP_SERVER_MCP_TOKEN_ENV)}`,
      "-c",
      `mcp_servers.accord_agents.tool_timeout_sec=${CODEX_APP_MCP_TOOL_TIMEOUT_SEC}`
    );
  }
  if (permissions.webAccess) {
    args.unshift("--search");
  }

  return {
    args,
    input: codexPrompt(request.prompt, request.repoPath, request.diffMode, request.kind, options),
    env: codexInvocationEnv(options)
  };
}

function codexInvocationEnv(options: CodexExecOptions): NodeJS.ProcessEnv | undefined {
  const appMcpEnv = codexAppMcpEnv(options);
  if (!options.extraEnv && !appMcpEnv) {
    return undefined;
  }
  return { ...options.extraEnv, ...appMcpEnv };
}

export function codexAppMcpEnv(options: CodexExecOptions = {}): NodeJS.ProcessEnv | undefined {
  if (!options.appMcp) {
    return undefined;
  }
  return {
    [CODEX_APP_SERVER_MCP_TOKEN_ENV]: options.appMcp.token
  };
}

export function createCodexLineHandler(onLine: (line: string) => void): (chunk: string) => void {
  let buffer = "";
  return (chunk: string) => {
    buffer += chunk;
    let newline = buffer.indexOf("\n");
    while (newline >= 0) {
      const line = buffer.slice(0, newline).trim();
      buffer = buffer.slice(newline + 1);
      if (line) {
        onLine(line);
      }
      newline = buffer.indexOf("\n");
    }
  };
}

export function emitCodexLiveOutput(
  line: string,
  onOutput: CodexLiveOutputCallback | undefined,
  deltaAccumulator?: { value: string },
  onSessionId?: CodexSessionIdCallback
): void {
  try {
    const event = JSON.parse(line) as unknown;
    reportCodexSessionId(onSessionId, findCodexSessionIdInValue(event));
    if (!onOutput) {
      return;
    }
    const delta = extractCodexAssistantStreamingDelta(event);
    if (delta && deltaAccumulator) {
      deltaAccumulator.value += delta;
      emitLiveOutput(onOutput, "text", delta, deltaAccumulator.value);
      return;
    }
    const completedMessage = extractCodexAssistantMessage(event);
    if (completedMessage && deltaAccumulator && !deltaAccumulator.value.trim()) {
      deltaAccumulator.value = completedMessage;
      emitLiveOutput(onOutput, "text", completedMessage, deltaAccumulator.value);
      return;
    }
    const toolSummary = codexToolSummary(event);
    if (toolSummary) {
      emitLiveOutput(onOutput, "tool", `${toolSummary.label}\n`, undefined, {
        activityKind: toolSummary.kind,
        activityStatus: toolSummary.failed ? "failed" : toolSummary.finished ? "completed" : "started",
        ...(toolSummary.detail ? { activityDetail: toolSummary.detail } : {}),
        ...(toolSummary.itemId ? { activityItemId: toolSummary.itemId } : {})
      });
    }
  } catch {
    // Ignore non-JSON CLI output in live rendering; raw output is still spooled.
  }
}

export function reportCodexSessionId(
  onSessionId: CodexSessionIdCallback | undefined,
  sessionId: string | undefined
): void {
  const normalized = sessionId?.trim();
  if (!normalized) {
    return;
  }
  onSessionId?.(normalized);
}

export function extractCodexSessionId(stdout: string): string | undefined {
  for (const line of stdout.split(/\r?\n/)) {
    if (!line.trim()) {
      continue;
    }
    try {
      const event = JSON.parse(line) as unknown;
      const sessionId = findCodexSessionIdInValue(event);
      if (sessionId) {
        return sessionId;
      }
    } catch {
      // Ignore non-JSON status lines from the CLI.
    }
  }
  return undefined;
}

/** The last complete message wins, then text deltas, then plain CLI output. */
export async function readCodexExecText(file: string): Promise<string> {
  const lines = createInterface({ input: createReadStream(file, { encoding: "utf8" }), crlfDelay: Infinity });
  let message: string | undefined;
  let deltas = "";
  let plain = "";
  for await (const line of lines) {
    if (!line.trim()) continue;
    try {
      const event: unknown = JSON.parse(line);
      const completed = extractCodexAssistantMessage(event);
      if (completed) {
        message = completed;
        deltas = "";
        plain = "";
      } else if (!message) {
        deltas += extractCodexAssistantDelta(event) ?? "";
      }
    } catch {
      if (!message) plain += (plain ? "\n" : "") + line.trim();
    }
  }
  // With only unrecognized JSON events the CLI's literal output is the answer.
  return message ?? (deltas.trim() || plain || (await readFile(file, "utf8")).trim());
}

function emitLiveOutput(
  onOutput: CodexLiveOutputCallback | undefined,
  kind: CodexLiveOutputKind,
  text: string,
  cumulative?: string,
  activity?: {
    activityKind?: ChatAgentActivityKind;
    activityStatus?: ChatAgentActivityEvent["status"];
    activityDetail?: string;
    activityItemId?: string;
  }
): void {
  const clean = cleanLiveOutputText(text);
  if (!onOutput || !clean) {
    return;
  }
  const cleanCumulative = cumulative !== undefined ? cleanLiveOutputText(cumulative) : undefined;
  onOutput({ kind, text: clean, cumulative: cleanCumulative, ...activity });
}

function cleanLiveOutputText(text: string): string {
  return text.replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, "");
}

/** A `codex exec --json` item's row, in the words of Codex's TUI
 *  (cliToolActivity.ts): what it says while it runs, or once it finished. */
function codexToolSummary(event: unknown): (CliToolActivity & { itemId?: string; finished?: boolean; failed?: boolean }) | undefined {
  const record = asRecord(event);
  if (!record) {
    return undefined;
  }
  const method = stringField(record, "method");
  if (method === "item/autoApprovalReview/started") {
    return { label: "Auto-reviewing approval request", kind: "approval" };
  }
  if (method === "item/autoApprovalReview/completed") {
    return { label: "Auto-review completed", kind: "approval" };
  }
  const eventType = stringField(record, "type") ?? "";
  if (eventType !== "item.started" && eventType !== "item.updated" && eventType !== "item.completed") {
    return undefined;
  }
  const item = asRecord(record.item);
  if (!item) {
    return undefined;
  }
  const finished = eventType === "item.completed";
  const itemId = stringField(item, "id");
  const status = stringField(item, "status");
  const failed = status === "failed" || status === "declined";
  const withId = (activity: CliToolActivity) => ({ ...activity, finished, failed, ...(itemId ? { itemId } : {}) });
  switch (stringField(item, "type")) {
    case "command_execution":
      return withId(codexCommandActivity(stringField(item, "command"), undefined, finished, status));
    case "mcp_tool_call":
      return withId(codexMcpActivity(stringField(item, "server"), stringField(item, "tool"), item.arguments, finished));
    case "web_search":
      return withId(codexWebSearchActivity(stringField(item, "query"), finished));
    case "file_change": {
      const changes = Array.isArray(item.changes)
        ? item.changes.map((change) => {
          const entry = asRecord(change) ?? {};
          return { path: stringField(entry, "path"), kind: stringField(entry, "kind") };
        })
        : [];
      return withId(codexFileChangeActivity(changes, undefined, undefined, finished, status));
    }
    default:
      return undefined;
  }
}

function codexPrompt(
  prompt: string,
  repoPath: string | undefined,
  diffMode: GitDiffMode | undefined,
  kind: ConversationKind,
  options: CodexExecOptions = {}
): string {
  if (kind === "implementation-plan") {
    return [
      "You are running inside the selected repository in plan mode and read-only sandbox mode.",
      "Inspect files and git state as needed. Do not edit files, run mutating commands, install dependencies, or wait for terminal confirmation.",
      "If a blocking product or technical decision is needed, report it in the requested output format instead of asking interactively.",
      prompt
    ].join("\n\n");
  }

  if (kind === "chat") {
    // A chat turn is the member's message as it is (ChatService says the
    // rest once, in its instructions).
    return prompt;
  }

  const hasRepoContext = Boolean(repoPath) && (kind === "code-review" || Boolean(diffMode));

  return [
    hasRepoContext
      ? "You are running inside the selected repository in read-only mode. Inspect files and git state as needed. Do not edit files."
      : diffMode
        ? "Use the provided diff context. Do not inspect local files unless repository context is explicitly provided."
        : "Answer the user's question directly. Do not inspect local files unless context is explicitly provided.",
    diffMode ? `The user selected diff mode: ${diffMode}.` : "",
    prompt
  ]
    .filter(Boolean)
    .join("\n\n");
}

function agentModeForRun(kind: ConversationKind, options: CodexExecOptions): ChatAgentMode {
  return kind === "chat" ? normalizeChatAgentMode(options.agentMode) : "plan";
}

function permissionsForRun(
  providerKind: ChatProviderKind | undefined,
  mode: ChatAgentMode,
  options: CodexExecOptions
): ChatAgentPermissions {
  return effectiveChatAgentPermissionsForProvider(providerKind, mode, normalizeChatAgentPermissions(options.permissions));
}

function codexSandboxMode(
  mode: ChatAgentMode,
  permissions: ChatAgentPermissions,
  remoteSandbox: CodexExecRemoteSandboxOptions | undefined
): "read-only" | "workspace-write" | "danger-full-access" {
  // Codex's Full Access preset (src/shared/chatAccessModes.ts), chosen in
  // the User's menu (the CLI's own mode); anywhere else no wider than Auto.
  if (mode === "full-access" && permissions.cliApprovals === true) {
    return "danger-full-access";
  }
  if (remoteSandbox?.dangerFullAccess && permissions.workspaceWrite) {
    return "danger-full-access";
  }
  return permissions.workspaceWrite ? "workspace-write" : "read-only";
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

export function insertCodexOptionBeforePrompt(args: string[], resuming: boolean, ...items: string[]): void {
  const promptIndex = resuming ? Math.max(args.length - 2, 2) : Math.max(args.length - 1, 1);
  args.splice(promptIndex, 0, ...items);
}

function tomlString(value: string): string {
  return JSON.stringify(value);
}

function codexReasoningEffort(value: ChatReasoningEffort | undefined): ChatReasoningEffort | undefined {
  return value && value !== "none" ? value : undefined;
}

function extractCodexAssistantMessage(event: unknown): string | undefined {
  const record = asRecord(event);
  if (!record) {
    return undefined;
  }

  const type = stringField(record, "type");
  if (type === "agent_message") {
    return stringField(record, "message")?.trim();
  }

  const item = asRecord(record.item);
  if (item) {
    return textFromAssistantMessageItem(item);
  }

  return textFromAssistantMessageItem(record);
}

function extractCodexAssistantDelta(event: unknown): string | undefined {
  const record = asRecord(event);
  if (!record) {
    return undefined;
  }
  const type = stringField(record, "type") ?? "";
  if (!type.includes("output_text") && type !== "agent_message_delta") {
    return undefined;
  }
  return stringField(record, "delta") ?? stringField(record, "text") ?? stringField(record, "message");
}

function extractCodexAssistantStreamingDelta(event: unknown): string | undefined {
  const record = asRecord(event);
  if (!record) {
    return undefined;
  }
  const type = stringField(record, "type");
  if (type !== "agent_message_delta" && type !== "response.output_text.delta") {
    return undefined;
  }
  return stringField(record, "delta");
}

function textFromAssistantMessageItem(item: Record<string, unknown>): string | undefined {
  const itemType = stringField(item, "type");
  const role = stringField(item, "role");
  if (itemType !== "message" && itemType !== "assistant_message" && itemType !== "agent_message" && role !== "assistant") {
    return undefined;
  }
  if (role && role !== "assistant") {
    return undefined;
  }

  const directText = stringField(item, "message") ?? stringField(item, "text") ?? stringField(item, "output_text");
  if (directText?.trim()) {
    return directText.trim();
  }

  const content = item.content;
  if (typeof content === "string") {
    return content.trim() || undefined;
  }
  if (!Array.isArray(content)) {
    return undefined;
  }

  const texts = content
    .map((block) => {
      if (typeof block === "string") {
        return block;
      }
      const blockRecord = asRecord(block);
      if (!blockRecord) {
        return "";
      }
      return stringField(blockRecord, "text") ?? stringField(blockRecord, "output_text") ?? "";
    })
    .filter((text) => text.trim());

  return texts.length ? texts.join("\n").trim() : undefined;
}

function findCodexSessionIdInValue(value: unknown): string | undefined {
  const stack: unknown[] = [value];
  const preferredKeys = new Set(["session_id", "sessionId", "conversation_id", "conversationId", "thread_id", "threadId", "id"]);
  while (stack.length) {
    const current = stack.pop();
    if (Array.isArray(current)) {
      stack.push(...current);
      continue;
    }
    const record = asRecord(current);
    if (!record) {
      continue;
    }
    for (const key of preferredKeys) {
      const sessionId = uuidText(record[key]);
      if (sessionId) {
        return sessionId;
      }
    }
    const type = stringField(record, "type") ?? "";
    if (type.toLowerCase().includes("session")) {
      const sessionId = Object.values(record).map((nested) => uuidText(nested)).find(Boolean);
      if (sessionId) {
        return sessionId;
      }
    }
    stack.push(...Object.values(record).filter((nested) => nested && typeof nested === "object"));
  }
  return undefined;
}

function uuidText(value: unknown): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  const match = value.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/i);
  return match?.[0];
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

function stringField(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key];
  return typeof value === "string" ? value : undefined;
}
