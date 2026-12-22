import { randomUUID } from "node:crypto";
import { normalizeAgentToolSurface, type AgentToolSurface } from "../../../../shared/agentToolSurface";
import { claudeContextWindowFromResult, claudeMainThreadContext } from "../../cliContextUsage";
import {
  CLAUDE_TOOLS_WITHOUT_ROW, claudeToolActivity, mcpServerToolPrefix, mcpToolParts, type ClaudeToolActivityContext, type CliToolActivity
} from "../../cliToolActivity";
import { CLAUDE_WARM_CANCELLED_MESSAGE, CLAUDE_WARM_WITHDRAWN_MESSAGE } from "./constants";
import type { ClaudeWarmProcessHooks, ClaudeWarmProcessState } from "./types";
import { emitLiveOutput, reportSessionId } from "../runs/outputText";
import { claudeToolPlanOp, claudeToolResultPlanOp, type PlanOp } from "../../../../shared/taskPlan";
import type { ReportedFileEdit } from "../../../../shared/fileChanges";
import type { ChatOpenedSite } from "../../../../shared/types";
import { sitesOpenedByMcpCall } from "../../openedSiteCalls";
import type { StructuredPatchHunk } from "diff";
import { asRecord, stringField } from "../runs/records";
import type { ClaudeWarmReply, CliAgentOutputCallback, CliAgentReplyStart, CliAgentWarmOptions } from "../types";
import {
  appendClaudeTextDelta, applyClaudeNarration, claudeFinalText, extractClaudeStreamEventTextDelta, extractClaudeWarmAssistantText,
  extractClaudeWarmResultText, markClaudeTextAfterToolCall, noteClaudeAssistantText
} from "./streamText";

// Claude background tasks (Agent/Bash `run_in_background`) on the warm transport.
// Verified on Claude Code 2.1.257 and 2.1.280: the CLI resumes the model with
// the task notification on the same process, and kills its own tasks when stdin
// closes.
const CLAUDE_BACKGROUND_TASK_LABEL_MAX_CHARS = 160;

export function notifyClaudeReplyStarted(warm: CliAgentWarmOptions): void {
  try {
    warm.onReplyStarted?.();
  } catch {
    // An observer failure must not stop the run.
  }
}

export function noteClaudeWarmReplyIdentity(reply: ClaudeWarmReply, event: unknown, state: ClaudeWarmProcessState): void {
  reply.sessionId = state.sessionId ?? reply.sessionId;
  reportSessionId(reply.onSessionId, reply.sessionId);
  reply.model = state.model ?? reply.model;
  const context = claudeMainThreadContext(event);
  if (context) {
    reply.usedTokens = context.usedTokens;
    reply.contextModel = context.model ?? reply.contextModel;
  }
  reply.contextWindowTokens = claudeContextWindowFromResult(event, reply.contextModel ?? reply.model) ?? reply.contextWindowTokens;
}

/** Tool rows and text of the running step, streamed into its reply. */
export function applyClaudeWarmReplyEvent(reply: ClaudeWarmReply, event: unknown, toolContext: ClaudeToolActivityContext): void {
  const onOutput = claudeWarmReplyOutput(reply);
  emitClaudeToolRows(onOutput, event, toolContext);
  if (claudeMessageCallsTool(event)) markClaudeTextAfterToolCall(reply);
  if (claudeWarmTextBlockStarted(event) && reply.streamedText.trim()) {
    reply.nextTextBlockStartsBlock = true;
  }
  const streamDelta = extractClaudeStreamEventTextDelta(event);
  if (streamDelta) {
    appendClaudeTextDelta(reply, streamDelta, onOutput);
  }
  // The model's words the CLI sends as narration (narration_block_indexes).
  applyClaudeNarration(reply, event, onOutput);
  const assistantText = extractClaudeWarmAssistantText(event);
  if (assistantText) {
    noteClaudeAssistantText(reply, assistantText);
  }
  reply.lastAssistantUuid = claudeAssistantMessageUuid(event) ?? reply.lastAssistantUuid;
}

/** The session's uuid of a top-level assistant message on the stream (the
 *  one Claude Code writes to the transcript and `--resume-session-at`
 *  takes); none for a subagent's. */
export function claudeAssistantMessageUuid(event: unknown): string | undefined {
  const record = asRecord(event);
  if (!record || stringField(record, "type") !== "assistant") return undefined;
  if (record.parent_tool_use_id !== undefined && record.parent_tool_use_id !== null) return undefined;
  return stringField(record, "uuid");
}

export function claudeWarmReplyOutput(reply: ClaudeWarmReply): CliAgentOutputCallback | undefined {
  return reply.settled ? undefined : reply.onOutput;
}

export function newClaudeWarmReply(fields: Partial<ClaudeWarmReply> & Pick<ClaudeWarmReply, "resolve" | "reject">): ClaudeWarmReply {
  return {
    written: false,
    started: false,
    settled: false,
    stopRequested: false,
    startedAt: Date.now(),
    messages: [],
    streamedText: "",
    nextTextBlockStartsBlock: false,
    resultEvents: [],
    allowEmptyContent: false,
    ...fields
  };
}

export function activateClaudeWarmReply(state: ClaudeWarmProcessState, reply: ClaudeWarmReply, start?: CliAgentReplyStart): void {
  reply.withdrawn?.(false);
  reply.started = true;
  reply.stepStartedAt = start?.joinedStepStartedAt ?? Date.now();
  state.active = reply;
  try {
    reply.onStarted?.(start);
  } catch {
    // A failing observer must not stop the reply from being routed.
  }
  if (reply.localCommand) {
    // A command the CLI runs itself (`/compact`) never hands the model a
    // finished task's notification: the step the CLI starts for it after
    // the command still gets its row and the thread that started the task.
    return;
  }
  state.selfResumeExpectedUntil = 0;
  state.lastOrigin = reply.origin ?? state.lastOrigin;
  state.idleOrigin = undefined;
  const notices = state.pendingNotices.splice(0);
  const onOutput = claudeWarmReplyOutput(reply);
  for (const notice of notices) {
    onOutput?.(notice);
  }
}

export function handleClaudeWarmControlResponse(
  record: Record<string, unknown>,
  state: ClaudeWarmProcessState,
  hooks: ClaudeWarmProcessHooks
): void {
  const response = asRecord(record.response) ?? {};
  const requestId = stringField(response, "request_id");
  const waiter = requestId ? state.controlWaiters.get(requestId) : undefined;
  if (waiter) {
    waiter(response);
    return;
  }
  if (requestId && requestId === state.interruptRequestId) {
    // The CLI has taken the interrupt. With no step running it stopped
    // nothing, and must not be blamed for a later step's failure.
    state.interruptRequestId = undefined;
    if (!state.stepActive) {
      state.interruptTarget = undefined;
    }
    return;
  }
  const reply = requestId ? state.cancelRequests.get(requestId) : undefined;
  if (!requestId || !reply) {
    return;
  }
  state.cancelRequests.delete(requestId);
  const result = asRecord(response.response);
  if (stringField(response, "subtype") === "success" && result?.cancelled === true && !reply.settled && state.active !== reply) {
    reply.withdrawn?.(true);
    removeClaudeWarmReply(state, reply, new Error(reply.withdrawn ? CLAUDE_WARM_WITHDRAWN_MESSAGE : CLAUDE_WARM_CANCELLED_MESSAGE));
    hooks.settled();
    return;
  }
  reply.withdrawn?.(false);
  // Otherwise the message was already taken: its `started` frame interrupts
  // it, however long the step ahead of it runs, so the acknowledgement
  // deadline (which would retire the whole process) no longer applies.
  if (reply.stopTimer && !reply.settled) {
    clearTimeout(reply.stopTimer);
    reply.stopTimer = undefined;
  }
}

export function sendClaudeWarmControl(hooks: ClaudeWarmProcessHooks, request: Record<string, unknown>): string {
  const requestId = `accord-${randomUUID()}`;
  hooks.write({ type: "control_request", request_id: requestId, request });
  return requestId;
}

/** Takes a reply out of the process's replies; with `error`, its run ends with it (stopped, withdrawn, failed). */
export function removeClaudeWarmReply(state: ClaudeWarmProcessState, reply: ClaudeWarmReply, error?: Error): void {
  settleClaudeWarmReply(reply);
  state.replies = state.replies.filter((candidate) => candidate !== reply);
  for (const [requestId, candidate] of state.cancelRequests) {
    if (candidate === reply) {
      state.cancelRequests.delete(requestId);
    }
  }
  if (error) reply.reject(error);
}

export function settleClaudeWarmReply(reply: ClaudeWarmReply): void {
  reply.withdrawn?.(false);
  reply.settled = true;
  // A reply that ended before the app was told of it is not told of later.
  reply.offer = undefined;
  if (reply.timer) {
    clearTimeout(reply.timer);
    reply.timer = undefined;
  }
  if (reply.stopTimer) {
    clearTimeout(reply.stopTimer);
    reply.stopTimer = undefined;
  }
  reply.detachSignal?.();
  reply.detachSignal = undefined;
  // A self-started reply keeps its buffered output until the app attaches,
  // even when the step was faster than the attachment.
}

export function claudeWarmSegmentText(reply: ClaudeWarmReply, event: unknown): string {
  const resultText = event === undefined ? undefined : extractClaudeWarmResultText(event);
  // A command the CLI runs itself (`/compact`) with no text of its own: the
  // model's messages say what it did.
  const usable = resultText !== undefined && !(reply.localCommand && !resultText.trim() && reply.messages.length > 0) ? resultText : undefined;
  return claudeFinalText(reply, usable);
}

export function isClaudeWarmResult(event: unknown): boolean {
  return stringField(asRecord(event) ?? {}, "type") === "result";
}

/** Output only a running model step produces: its own text, its stream
 *  frames, and the tool results fed back into it. `system` events are not
 *  included — `init` states the step itself, and the rest (notifications,
 *  task bookkeeping) say nothing about whether one is running. */
export function claudeWarmEventShowsModelStep(eventType: string | undefined): boolean {
  return eventType === "assistant" || eventType === "stream_event" || eventType === "user";
}

/** Task descriptions are model-authored (for a Bash task, the raw command);
 *  keep the visible label one line and bounded. */
export function claudeBackgroundTaskLabel(text: string): string {
  const collapsed = text.replace(/\s+/g, " ").trim();
  return collapsed.length > CLAUDE_BACKGROUND_TASK_LABEL_MAX_CHARS
    ? `${collapsed.slice(0, CLAUDE_BACKGROUND_TASK_LABEL_MAX_CHARS - 1)}…`
    : collapsed;
}

export function claudeWarmTextBlockStarted(event: unknown): boolean {
  const record = asRecord(event);
  if (!record || stringField(record, "type") !== "stream_event") {
    return false;
  }
  const inner = asRecord(record.event);
  if (!inner || stringField(inner, "type") !== "content_block_start") {
    return false;
  }
  const block = asRecord(inner.content_block);
  return stringField(block ?? {}, "type") === "text";
}

/** One row per tool call of an assistant message (a subagent's too, as
 *  before), in the CLI's own words for it (cliToolActivity.ts), keyed by
 *  the call's id. */
export function emitClaudeToolRows(onOutput: CliAgentOutputCallback | undefined, event: unknown, toolContext: ClaudeToolActivityContext): void {
  for (const planOp of claudePlanOps(event)) onOutput?.({ kind: "tool", text: "", planOp });
  for (const fileEdit of claudeFileEdits(event)) onOutput?.({ kind: "tool", text: "", fileEdit });
  for (const openedSite of claudeOpenedSites(event, toolContext)) onOutput?.({ kind: "tool", text: "", openedSite });
  for (const call of claudeToolCalls(event, toolContext)) {
    emitLiveOutput(onOutput, "tool", `${call.label}\n`, undefined, {
      activityKind: call.kind,
      activityStatus: "started",
      ...(call.detail ? { activityDetail: call.detail } : {}),
      ...(call.id ? { activityItemId: call.id } : {})
    });
  }
}

/** The member's own message calls a tool (a subagent's calls are its own
 *  steps, and a tool with no row of its own counts too): the words it writes
 *  after it are a new block. */
export function claudeMessageCallsTool(event: unknown): boolean {
  const record = asRecord(event);
  if (!record || stringField(record, "type") !== "assistant") return false;
  if (record.parent_tool_use_id !== undefined && record.parent_tool_use_id !== null) return false;
  const content = (asRecord(record.message) ?? record).content;
  return Array.isArray(content) && content.some((block) => stringField(asRecord(block) ?? {}, "type") === "tool_use");
}

/** The member's own task list changes (not a subagent's): its task tool
 *  calls, and TaskCreate's answers that name the new task's id. */
function claudePlanOps(event: unknown): PlanOp[] {
  const record = asRecord(event);
  if (!record || (record.parent_tool_use_id !== undefined && record.parent_tool_use_id !== null)) return [];
  const type = stringField(record, "type");
  if (type !== "assistant" && type !== "user") return [];
  const content = (asRecord(record.message) ?? record).content;
  if (!Array.isArray(content)) return [];
  const ops: PlanOp[] = [];
  for (const block of content) {
    const part = asRecord(block);
    const kind = part ? stringField(part, "type") : undefined;
    const op = kind === "tool_use" ? claudeToolPlanOp(stringField(part!, "name") ?? "", part!.input)
      : kind === "tool_result" ? claudeToolResultPlanOp(part!.content) : undefined;
    if (op) ops.push(op);
  }
  return ops;
}

/** The file an Edit, MultiEdit or Write changed, from its result as Claude
 *  Code reports it (`tool_use_result`: `filePath`, `type` "create" for a new
 *  file, `structuredPatch`). A subagent's edits count too: they are the
 *  turn's changes as much as the member's own. A failed edit has no such
 *  result. */
export function claudeFileEdits(event: unknown): ReportedFileEdit[] {
  const record = asRecord(event);
  if (!record || stringField(record, "type") !== "user") return [];
  const result = asRecord(record.tool_use_result) ?? asRecord(record.toolUseResult);
  const filePath = result ? stringField(result, "filePath") : undefined;
  if (!result || !filePath) return [];
  if (stringField(result, "type") === "create") return [{ path: filePath, edit: { kind: "create" } }];
  if (!Array.isArray(result.structuredPatch)) return [];
  const hunks = result.structuredPatch.filter(isPatchHunk);
  return hunks.length === result.structuredPatch.length ? [{ path: filePath, edit: { kind: "hunks", hunks } }] : [];
}

/** The sites opened by the browser calls this event answers; the calls it
 *  makes are remembered until then. A call that failed or was refused opened
 *  nothing. */
export function claudeOpenedSites(event: unknown, toolContext: ClaudeToolActivityContext): ChatOpenedSite[] {
  const record = asRecord(event);
  const content = record && (asRecord(record.message) ?? record).content;
  if (!Array.isArray(content)) return [];
  return content.flatMap((item) => {
    const block = asRecord(item);
    if (!block) return [];
    if (stringField(block, "type") === "tool_use") {
      const id = stringField(block, "id");
      const call = mcpToolParts(stringField(block, "name") ?? "");
      const sites = call ? sitesOpenedByMcpCall(call.server, call.tool, block.input) : [];
      if (id && sites.length > 0) (toolContext.openingSites ??= new Map()).set(id, sites);
      return [];
    }
    const answered = stringField(block, "tool_use_id") ?? "";
    const sites = toolContext.openingSites?.get(answered);
    if (!sites) return [];
    toolContext.openingSites?.delete(answered);
    return block.is_error === true ? [] : sites;
  });
}

function isPatchHunk(value: unknown): value is StructuredPatchHunk {
  const hunk = asRecord(value);
  return Boolean(hunk)
    && typeof hunk!.oldStart === "number" && typeof hunk!.oldLines === "number"
    && typeof hunk!.newStart === "number" && typeof hunk!.newLines === "number"
    && Array.isArray(hunk!.lines) && hunk!.lines.every((line) => typeof line === "string");
}

/** Top-level Claude Code task-list tools that feed `claudePlanOps` and the
 *  live plan card directly; subagent calls (`parent_tool_use_id` set) still
 *  emit ordinary activity rows because they do not drive the member's plan. */
const CLAUDE_PLAN_TOOLS: ReadonlySet<string> = new Set(["TodoWrite", "TaskCreate", "TaskUpdate"]);

function claudeToolCalls(event: unknown, toolContext: ClaudeToolActivityContext): Array<CliToolActivity & { id?: string }> {
  const record = asRecord(event);
  if (!record) {
    return [];
  }
  const isSubagent = record.parent_tool_use_id !== undefined && record.parent_tool_use_id !== null;
  const message = asRecord(record.message) ?? record;
  const content = message.content;
  if (!Array.isArray(content)) {
    return [];
  }
  const calls: Array<CliToolActivity & { id?: string }> = [];
  for (const block of content) {
    const blockRecord = asRecord(block);
    if (!blockRecord || stringField(blockRecord, "type") !== "tool_use") {
      continue;
    }
    const name = stringField(blockRecord, "name");
    if (name && !CLAUDE_TOOLS_WITHOUT_ROW.has(name) && (isSubagent || !CLAUDE_PLAN_TOOLS.has(name))) {
      const id = stringField(blockRecord, "id");
      calls.push({ ...claudeToolActivity(name, asRecord(blockRecord.input), toolContext), ...(id ? { id } : {}) });
    }
  }
  return calls;
}

/** The session's folder, MCP servers and what it can use, from the CLI's
 *  `system/init`. */
export function noteClaudeToolContext(record: Record<string, unknown>, toolContext: ClaudeToolActivityContext): void {
  const cwd = stringField(record, "cwd");
  if (cwd) {
    toolContext.cwd = cwd;
  }
  if (Array.isArray(record.mcp_servers)) {
    const names = new Map<string, string>();
    for (const server of record.mcp_servers) {
      const name = stringField(asRecord(server) ?? {}, "name");
      if (name) {
        names.set(mcpServerToolPrefix(name), name);
      }
    }
    toolContext.mcpServerNames = names;
  }
  toolContext.toolSurface = claudeToolSurface(record) ?? toolContext.toolSurface;
}

/** The report with each server as the CLI's `mcp_status` says it is now: its
 *  state, and its tools once it is connected. */
export function claudeToolSurfaceNow(surface: AgentToolSurface, response: Record<string, unknown>, updatedAt = new Date().toISOString()): AgentToolSurface {
  const live = new Map<string, Record<string, unknown>>();
  for (const item of Array.isArray(response.mcpServers) ? response.mcpServers : []) {
    const record = asRecord(item);
    const name = record && stringField(record, "name");
    if (name) live.set(name, record);
  }
  return normalizeAgentToolSurface({
    ...surface,
    updatedAt,
    mcpServers: surface.mcpServers.map((server) => {
      const record = live.get(server.name);
      if (!record) return server;
      const { toolCount: before, ...rest } = server;
      const status = stringField(record, "status") ?? server.status;
      // A server that is not connected any more has no tools to count.
      const toolCount = status === "connected" ? (Array.isArray(record.tools) && record.tools.length) || before : undefined;
      return { ...rest, status, ...(toolCount ? { toolCount } : {}) };
    })
  }) ?? surface;
}

export function claudeHasPendingServers(surface: AgentToolSurface | undefined): boolean {
  return surface?.mcpServers.some((server) => server.status === "pending") ?? false;
}

/** `system/init` as a tool report: its own tools by name, and each MCP
 *  server with the state the CLI gave it and how many tools it lists for it
 *  (`mcp__<server>__<tool>`). A server still pending at init has its tools
 *  later; the report says pending, which proves nothing about them. */
export function claudeToolSurface(record: Record<string, unknown>, updatedAt = new Date().toISOString()): AgentToolSurface | undefined {
  if (!Array.isArray(record.tools) && !Array.isArray(record.mcp_servers)) {
    return undefined;
  }
  const servers = new Map<string, { name: string; status?: string; toolCount: number }>();
  for (const server of Array.isArray(record.mcp_servers) ? record.mcp_servers : []) {
    const item = asRecord(server) ?? {};
    const name = stringField(item, "name");
    if (name) {
      servers.set(mcpServerToolPrefix(name), { name, ...(stringField(item, "status") ? { status: stringField(item, "status") } : {}), toolCount: 0 });
    }
  }
  // Longest prefix first: a server's name may hold another's.
  const prefixes = [...servers.keys()].sort((left, right) => right.length - left.length);
  const tools: string[] = [];
  for (const tool of Array.isArray(record.tools) ? record.tools : []) {
    if (typeof tool !== "string") continue;
    const prefix = prefixes.find((item) => tool.startsWith(`mcp__${item}__`));
    const server = prefix ? servers.get(prefix) : undefined;
    if (server) server.toolCount += 1;
    else tools.push(tool);
  }
  return normalizeAgentToolSurface({ source: "claude-code", updatedAt, tools,
    mcpServers: [...servers.values()].map(({ toolCount, ...rest }) => ({ ...rest, ...(toolCount ? { toolCount } : {}) })) });
}
