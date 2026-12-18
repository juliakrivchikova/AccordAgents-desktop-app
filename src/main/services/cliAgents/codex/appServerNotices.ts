import type { CodexAppServerPendingTurn } from "./types";
import { emitStatusRow, emitWarningRow, endCliStatusRow, noteCliThought, showCliStatusRow } from "../runs/outputText";
import { asRecord, stringField } from "../runs/records";

/**
 * What Codex's terminal shows of a turn besides its steps, in its words
 * (codex 0.177): its reasoning's latest line in the status line while it
 * thinks (gone after), its warnings ("⚠ …"), a wait it explains, its hooks.
 * True when it was one of them.
 */
export function handleCodexAppServerNotice(method: string, params: Record<string, unknown>, pending: CodexAppServerPendingTurn): boolean {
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
function noteCodexHook(run: Record<string, unknown> | undefined, pending: CodexAppServerPendingTurn): void {
  const id = stringField(run ?? {}, "id");
  if (!run || !id) return;
  const itemId = `hook:${id}`;
  const status = stringField(run, "status") ?? "running";
  if (status === "running") return emitStatusRow(pending.onOutput, stringField(run, "statusMessage")?.trim() || "Running hook", "started", itemId);
  const said = (Array.isArray(run.entries) ? run.entries : []).map(asRecord).find((entry) => entry?.kind === "warning");
  const text = stringField(said ?? {}, "text")?.trim();
  if (HOOK_ENDED[status]) return emitStatusRow(pending.onOutput, HOOK_ENDED[status]!, "failed", itemId, text);
  if (text) return emitStatusRow(pending.onOutput, `Hook · ${text}`, "completed", itemId);
  pending.onOutput?.({ kind: "tool", text: "Running hook", activityItemId: itemId, activityRemove: true });
}
