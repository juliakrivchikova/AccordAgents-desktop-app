import { CLAUDE_TOOLS_WITHOUT_ROW, claudeBegunToolActivity, type ClaudeToolActivityContext } from "../../cliToolActivity";
import { emitBegunCall, takeBackBegunCall } from "../runs/outputText";
import { asRecord, stringField } from "../runs/records";
import type { CliAgentOutputCallback } from "../types";

/** Top-level Claude Code task-list tools that feed `claudePlanOps` and the
 *  live plan card directly; subagent calls (`parent_tool_use_id` set) still
 *  emit ordinary activity rows because they do not drive the member's plan. */
const CLAUDE_PLAN_TOOLS: ReadonlySet<string> = new Set(["TodoWrite", "TaskCreate", "TaskUpdate"]);

/** Whether a call of this tool is a row of the reply. */
export function claudeToolHasRow(name: string, isSubagent: boolean): boolean {
  return !CLAUDE_TOOLS_WITHOUT_ROW.has(name) && (isSubagent || !CLAUDE_PLAN_TOOLS.has(name));
}

/**
 * The member's own calls while the model still writes them: a long one (a
 * file, a paper) takes a minute or more, and its assistant record comes only
 * when it is whole. Each is told as it begins (`content_block_start`), and the
 * record brings the row itself, by the same id. A call whose record never
 * comes is taken back: its request is made again (`api_retry`, the next
 * `message_start`) or answered by another message.
 */
export function noteClaudeBegunCalls(onOutput: CliAgentOutputCallback | undefined, event: unknown, context: ClaudeToolActivityContext): void {
  const record = asRecord(event);
  if (!record || (record.parent_tool_use_id !== undefined && record.parent_tool_use_id !== null)) return;
  const begun = context.begunCalls ??= { ids: new Set() };
  const takeBack = (): void => {
    for (const id of begun.ids) takeBackBegunCall(onOutput, id);
    begun.ids.clear();
  };
  const type = stringField(record, "type");
  if (type === "system" && stringField(record, "subtype") === "api_retry") return takeBack();
  if (type === "assistant") {
    const message = asRecord(record.message) ?? record;
    if (stringField(message, "id") !== begun.messageId) takeBack();
    for (const block of Array.isArray(message.content) ? message.content : []) begun.ids.delete(stringField(asRecord(block) ?? {}, "id") ?? "");
    return;
  }
  const inner = type === "stream_event" ? asRecord(record.event) : undefined;
  const kind = stringField(inner ?? {}, "type");
  if (kind === "message_start") {
    takeBack();
    begun.messageId = stringField(asRecord(inner!.message) ?? {}, "id");
  } else if (kind === "content_block_start") {
    const block = asRecord(inner!.content_block) ?? {};
    const id = stringField(block, "id");
    const name = stringField(block, "name");
    if (stringField(block, "type") !== "tool_use" || !id || !name || !claudeToolHasRow(name, false)) return;
    const { label, kind: activityKind } = claudeBegunToolActivity(name, context);
    begun.ids.add(id);
    emitBegunCall(onOutput, id, label, activityKind);
  }
}
