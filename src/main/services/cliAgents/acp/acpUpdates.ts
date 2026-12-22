import { emitLiveOutput, endCliThought, noteCliThought } from "../runs/outputText";
import { asRecord, stringField } from "../runs/records";
import { noteAcpFileEdits } from "./acpFileEdits";
import { acpTextChunk } from "./acpProtocol";
import type { AcpToolActivity, AcpTurn } from "./acpTypes";

function updateText(update: Record<string, unknown>): string {
  const content = asRecord(update.content);
  return content && stringField(content, "type") === "text" ? stringField(content, "text") ?? "" : "";
}

/** The CLI's thinking, as its terminal shows it: "Thinking" while it thinks, folded into "Thought for Ns" once it
 *  answers, acts or plans (Grok, agy). True for a piece of the thought. */
export function noteAcpThought(turn: AcpTurn, kind: string | undefined, update: Record<string, unknown>): boolean {
  if (kind === "agent_thought_chunk") {
    const text = updateText(update);
    if (text) noteCliThought(turn, turn.onOutput, text);
    return true;
  }
  if (kind === "agent_message_chunk" || kind === "tool_call" || kind === "tool_call_update" || kind === "plan") endCliThought(turn, turn.onOutput);
  return false;
}

/** The running turn's words and tool rows from its `session/update`. */
export function applyAcpUpdate(
  turn: AcpTurn,
  kind: string | undefined,
  update: Record<string, unknown>,
  toolActivity: (update: Record<string, unknown>, previous: AcpToolActivity | undefined) => AcpToolActivity | undefined
): void {
  if (kind === "agent_message_chunk") {
    const text = updateText(update);
    if (!text) return;
    const { piece, breakBeforeText } = acpTextChunk(turn.text, text, turn.breakBeforeText);
    turn.breakBeforeText = breakBeforeText;
    if (piece) {
      turn.text += piece;
      emitLiveOutput(turn.onOutput, "text", piece, turn.text);
    }
    return;
  }
  if (kind !== "tool_call" && kind !== "tool_call_update") return;
  const id = stringField(update, "toolCallId");
  if (!id) return;
  noteAcpFileEdits(turn, update);
  const previous = turn.activity.get(id);
  const activity = toolActivity(update, previous);
  if (!activity) return;
  turn.activity.set(id, activity);
  turn.breakBeforeText = true;
  const status = activity.status ?? (previous ? undefined : "started");
  if (!status || (previous?.status === status && previous.label === activity.label)) return;
  if (status === "completed") {
    for (const openedSite of activity.opens ?? []) turn.onOutput?.({ kind: "tool", text: "", openedSite });
  }
  emitLiveOutput(turn.onOutput, "tool", `${activity.label}\n`, undefined, {
    activityKind: activity.kind,
    activityStatus: status,
    ...(activity.detail ? { activityDetail: activity.detail } : {}),
    activityItemId: id
  });
}
