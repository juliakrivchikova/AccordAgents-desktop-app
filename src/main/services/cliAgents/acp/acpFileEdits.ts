import type { ReportedFileEdit } from "../../../../shared/fileChanges";
import { asRecord, stringField } from "../runs/records";
import type { AcpTurn } from "./acpAgentProcess";

/** The diffs each tool call of a turn showed, until it completes. */
const turnDiffs = new WeakMap<AcpTurn, Map<string, ReportedFileEdit[]>>();

/** A tool call's `diff` content blocks (`path`, `oldText`: null or absent
 *  for a new file, `newText`) as edits: a fragment or the whole file. */
function acpDiffEdits(content: unknown): ReportedFileEdit[] {
  if (!Array.isArray(content)) return [];
  const edits: ReportedFileEdit[] = [];
  for (const block of content) {
    const diff = asRecord(block);
    const filePath = diff && stringField(diff, "type") === "diff" ? stringField(diff, "path") : undefined;
    const newText = diff ? stringField(diff, "newText") : undefined;
    if (!filePath || newText === undefined) continue;
    const oldText = stringField(diff!, "oldText");
    edits.push({ path: filePath, edit: oldText === undefined ? { kind: "create" } : { kind: "replace", oldText, newText } });
  }
  return edits;
}

/**
 * An ACP agent's edits (Antigravity, Grok), from its tool calls: the diffs
 * a call shows (in its updates, or in the permission prompt about it) are
 * the reply's edits once the call completes; a call that fails changed
 * nothing. `toolCall` is a `tool_call`/`tool_call_update` or a permission
 * prompt's `toolCall`.
 */
export function noteAcpFileEdits(turn: AcpTurn | undefined, toolCall: Record<string, unknown> | undefined): void {
  const id = toolCall ? stringField(toolCall, "toolCallId") : undefined;
  if (!turn || !toolCall || !id) return;
  const diffs = turnDiffs.get(turn) ?? new Map<string, ReportedFileEdit[]>();
  turnDiffs.set(turn, diffs);
  const shown = acpDiffEdits(toolCall.content);
  if (shown.length > 0) diffs.set(id, shown);
  const status = stringField(toolCall, "status");
  if (status === "failed") diffs.delete(id);
  if (status !== "completed") return;
  for (const fileEdit of diffs.get(id) ?? []) turn.onOutput?.({ kind: "tool", text: "", fileEdit });
  diffs.delete(id);
}
