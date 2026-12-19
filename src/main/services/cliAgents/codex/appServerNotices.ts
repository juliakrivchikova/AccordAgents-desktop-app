import type { CliAgentOutputCallback } from "../types";
import { emitStatusRow, emitWarningRow, endCliStatusRow, noteCliThought, noteHookRow, showCliStatusRow, type CliStatusRows, type CliThought } from "../runs/outputText";
import { asRecord, stringField } from "../runs/records";

/** Where a turn's notices go: its rows, its thought, its message (a turn's, or the one whose thread is opening). */
export type CodexNoticeHolder = CliStatusRows & { thought?: CliThought; onOutput?: CliAgentOutputCallback; hooks?: Set<string> };

/**
 * What Codex's terminal shows of a turn besides its steps, in its words
 * (codex 0.177): its reasoning's latest line in the status line while it
 * thinks (gone after), its warnings ("⚠ …"), a wait it explains, its hooks.
 * True when it was one of them.
 */
export function handleCodexAppServerNotice(method: string, params: Record<string, unknown>, pending: CodexNoticeHolder): boolean {
  const out = pending.onOutput;
  switch (method) {
    case "item/reasoning/summaryTextDelta": {
      const itemId = stringField(params, "itemId");
      const delta = stringField(params, "delta") ?? "";
      const before = pending.thought && pending.thought.itemId === itemId ? pending.thought.text : "";
      noteCliThought(pending, out, delta, itemId, codexReasoningLine(before + delta));
      return true;
    }
    case "item/reasoning/summaryPartAdded":
      if (pending.thought) pending.thought.text += "\n\n";
      return true;
    case "warning":
    case "guardianWarning": {
      const message = stringField(params, "message");
      if (!message?.startsWith("Automatic approval review approved (")) emitWarningRow(out, message);
      return true;
    }
    case "configWarning":
    case "deprecationNotice":
      emitWarningRow(out, stringField(params, "summary"), stringField(params, "details"));
      return true;
    case "autoApprovalReview/strictReviewRequired":
      emitWarningRow(out, "This request requires additional safety checks, some tool calls might take extra time");
      return true;
    case "model/safetyBuffering/updated":
      if (params.showBufferingUi === true) showCliStatusRow(pending, out, "Giving this request a little extra thought", undefined, "waitRow");
      else endCliStatusRow(pending, out, "completed", "waitRow");
      return true;
    case "modelProvider/authRecoveryStarted":
    case "modelProvider/authRecoveryCompleted": {
      const message = stringField(params, "message");
      if (message) emitStatusRow(out, method.endsWith("Completed") ? `✓ ${message}` : message, "completed");
      return true;
    }
    case "hook/started":
    case "hook/completed":
      noteCodexHook(asRecord(params.run), pending);
      return true;
  }
  return false;
}

/** Its status line: the reasoning's latest finished line, a bold heading's words. */
function codexReasoningLine(summary: string): string | undefined {
  const lines = summary.split("\n");
  for (const raw of lines.slice(0, -1).reverse().concat(/^\s*\*\*.+\*\*\s*$/.test(lines.at(-1) ?? "") ? [lines.at(-1)!] : [])) {
    const line = raw.trim().replace(/^#+/, "").trim();
    if (!line || line === "*" || line.startsWith("<")) continue;
    const bold = /^\*\*(.*?)\*\*(.*)$/.exec(line);
    if (line.startsWith("**") && !bold?.[1]) continue;
    return bold ? `${bold[1]}${bold[2]}`.trim() : line;
  }
  return undefined;
}

const HOOK_ENDED: Record<string, string> = { failed: "Hook failed", blocked: "Blocked by hook", stopped: "Hook stopped" };

/** A hook as its TUI shows it: "Running hook" (or its own status words) while
 *  it runs; gone once done, unless it failed, blocked or said something. */
function noteCodexHook(run: Record<string, unknown> | undefined, pending: CodexNoticeHolder): void {
  const id = stringField(run ?? {}, "id");
  if (!run || !id) return;
  const itemId = `hook:${id}`;
  const status = stringField(run, "status") ?? "running";
  noteHookRow(pending, itemId, status === "running");
  if (status === "running") return emitStatusRow(pending.onOutput, stringField(run, "statusMessage")?.trim() || "Running hook", "started", itemId);
  const said = (Array.isArray(run.entries) ? run.entries : []).map(asRecord).find((entry) => entry?.kind === "warning");
  const text = stringField(said ?? {}, "text")?.trim();
  if (HOOK_ENDED[status]) return emitStatusRow(pending.onOutput, HOOK_ENDED[status]!, "failed", itemId, text);
  if (text) return emitStatusRow(pending.onOutput, `Hook · ${text}`, "completed", itemId);
  pending.onOutput?.({ kind: "tool", text: "Running hook", activityItemId: itemId, activityRemove: true });
}

/** What a Codex process says outside any one turn (codex 0.177): its MCP servers starting, as its status line says it
 *  (gone once none is starting; one that failed, a warning in its words), and its plan limits nearing (each threshold
 *  of each window once per process, as its TUI's warnings). */
export interface CodexProcessNotices extends CliStatusRows {
  servers?: Map<string, string>;
  failures: Map<string, string>;
  limitIndex: Record<"primary" | "secondary", number>;
}

const CODEX_LIMIT_THRESHOLDS = [50, 75, 90, 95];
const CODEX_LIMIT_WINDOWS: Array<[number, string]> = [[300, "5h"], [1440, "daily"], [10080, "weekly"], [43200, "monthly"], [525600, "annual"]];

export function handleCodexProcessNotice(method: string, params: Record<string, unknown>, notices: CodexProcessNotices, out: CliAgentOutputCallback | undefined): void {
  if (method === "account/rateLimits/updated") {
    const limits = asRecord(params.rateLimits);
    const used = (key: "primary" | "secondary") => asRecord(limits?.[key])?.usedPercent;
    // Nothing to say it in (between turns): its thresholds wait for the next turn's update.
    if (!out || !limits || used("primary") === 100 || used("secondary") === 100) return;
    for (const key of ["secondary", "primary"] as const) {
      const window = asRecord(limits[key]), percent = window?.usedPercent, minutes = window?.windowDurationMins;
      if (typeof percent !== "number") continue;
      const label = CODEX_LIMIT_WINDOWS.find(([at]) => typeof minutes === "number" && minutes >= at * 0.95 && minutes <= at * 1.05)?.[1];
      const least = /^(plus|team)$/i.test(stringField(limits, "planType") ?? "") && label === "5h" ? 50 : 75;
      let highest: number | undefined;
      for (; notices.limitIndex[key] < CODEX_LIMIT_THRESHOLDS.length && percent >= CODEX_LIMIT_THRESHOLDS[notices.limitIndex[key]]!; notices.limitIndex[key] += 1) {
        if (CODEX_LIMIT_THRESHOLDS[notices.limitIndex[key]]! >= least) highest = CODEX_LIMIT_THRESHOLDS[notices.limitIndex[key]];
      }
      const name = label ?? (key === "secondary" ? "secondary usage" : "usage");
      if (highest !== undefined) emitWarningRow(out, `Heads up, you have less than ${100 - highest}% of your ${name} limit left. Run /status for a breakdown.`);
    }
    return;
  }
  if (method !== "mcpServer/startupStatus/updated") return;
  const name = stringField(params, "name"), status = stringField(params, "status");
  if (!name || !status) return;
  const error = stringField(params, "error") ?? `MCP client for \`${name}\` failed to start`;
  if (status === "failed" && notices.failures.get(name) !== error) emitWarningRow(out, error);
  if (status === "failed") notices.failures.set(name, error);
  else notices.failures.delete(name);
  if (!notices.servers && status !== "starting") return;
  const servers = notices.servers ??= new Map();
  servers.set(name, status);
  const starting = [...servers].filter(([, state]) => state === "starting").map(([server]) => server).sort();
  if (starting.length === 0) {
    notices.servers = undefined;
    return endCliStatusRow(notices, out, "remove", "mcpRow");
  }
  const shown = [...starting.slice(0, 3), ...(starting.length > 3 ? ["…"] : [])].join(", ");
  showCliStatusRow(notices, out, servers.size > 1 ? `Starting MCP servers (${servers.size - starting.length}/${servers.size}): ${shown}` : `Booting MCP server: ${shown}`, undefined, "mcpRow");
}
