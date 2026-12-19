import type { AgentContextUsage, AgentContextUsageSource } from "../../../../shared/types";
import { asRecord, stringField } from "../runs/records";
import type { CliAgentImageInput } from "../types";
import type { AcpToolActivity } from "./acpTypes";

/** The prompt of one ACP `session/prompt`: the text, then the pictures. */
export function acpPromptBlocks(prompt: string, images: CliAgentImageInput[] | undefined): Array<Record<string, unknown>> {
  const blocks: Array<Record<string, unknown>> = [];
  if (prompt) blocks.push({ type: "text", text: prompt });
  for (const image of images ?? []) {
    blocks.push({ type: "image", mimeType: image.mimeType, data: image.dataBase64 });
  }
  if (blocks.length === 0) blocks.push({ type: "text", text: "" });
  return blocks;
}

/** Joins streamed ACP text after a tool call with at most one blank line (`\n\n`),
 *  avoiding `\n\n\n\n` when the CLI already begins the next chunk with newlines. */
export function acpTextChunk(existing: string, text: string, breakBeforeText: boolean): { piece: string; breakBeforeText: boolean } {
  if (!breakBeforeText || !existing.trim()) return { piece: text, breakBeforeText: false };
  if (!text.trim()) return { piece: "", breakBeforeText: true };
  const tail = existing.slice(-4).replace(/\r\n/g, "\n");
  const sep = "\n".repeat(tail.endsWith("\n\n") ? 0 : tail.endsWith("\n") ? 1 : 2);
  return { piece: `${sep}${text.replace(/^(?:\r?\n)+/, "")}`, breakBeforeText: false };
}

/** The id of the CLI's first offered choice of these kinds. */
export function acpOptionId(params: Record<string, unknown>, kinds: string[]): string | undefined {
  const options = Array.isArray(params.options) ? params.options.map(asRecord) : [];
  for (const kind of kinds) {
    const option = options.find((item) => item && stringField(item, "kind") === kind);
    const id = option ? stringField(option, "optionId") : undefined;
    if (id) return id;
  }
  return undefined;
}

/** What the CLI gets when nobody can answer its prompt: its own "No"
 *  (reject once), or a cancel where it offers none. */
export function acpPermissionRefusal(params: Record<string, unknown>): unknown {
  const optionId = acpOptionId(params, ["reject_once", "reject_always"]);
  return optionId ? { outcome: { outcome: "selected", optionId } } : { outcome: { outcome: "cancelled" } };
}

/** A JSON-RPC error as the CLI's terminal says it: the message ("Rate
 *  limited") with what it carries ("API error (status 429 ...): You've used
 *  all the included free usage ..."). */
export function acpErrorText(error: Record<string, unknown>): string | undefined {
  const message = stringField(error, "message")?.trim();
  const data = error.data;
  const detail = (typeof data === "string" ? data : stringField(asRecord(data) ?? {}, "message"))?.trim();
  if (!detail || message?.includes(detail)) return message || undefined;
  return message ? `${message}: ${detail}` : detail;
}

/** Maps ACP tool call status values to live activity statuses. */
export function acpActivityStatus(status: string | undefined): AcpToolActivity["status"] {
  if (status === "completed") return "completed";
  if (status === "failed") return "failed";
  if (status === "pending" || status === "in_progress") return "started";
  return undefined;
}

/** The context a session holds, from the count and window the CLI gave. */
export function acpContextUsage(
  source: AgentContextUsageSource,
  usedTokens: number | undefined,
  windowTokens: number | undefined,
  model: string | undefined
): AgentContextUsage | undefined {
  if (!usedTokens || usedTokens <= 0 || !windowTokens || windowTokens <= 0) return undefined;
  return {
    usedTokens,
    contextWindowTokens: windowTokens,
    percentage: Math.min(100, Math.round((usedTokens / windowTokens) * 1000) / 10),
    source,
    updatedAt: new Date().toISOString(),
    ...(model ? { model } : {}),
    windowFromCli: true
  };
}
