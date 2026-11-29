import type { AgentContextUsage, ChatAgentActivityKind } from "../../../../shared/types";
import { asRecord, stringField } from "../runs/records";
import type { CliAgentImageInput } from "../types";

/** The ACP request Grok sends before a tool the mode asks about runs, and its
 *  plan approval, as the chat's approval callback receives them
 *  (codexApprovals prepares their cards). */
export { GROK_PERMISSION_APPROVAL_METHOD as GROK_PERMISSION_METHOD, GROK_PLAN_APPROVAL_METHOD } from "../../../../shared/codexApproval";

/** What Grok's Ctrl+C sends with a cancel (T3 Code, MIT): it also keeps stale
 *  background wakes from starting a turn until the next real message. */
export const GROK_CANCEL_META = { cancelTrigger: "ctrl_c" } as const;

/** T3 Code (MIT): a generic client silently denies Auto-review refusals; an
 *  extension client gets them as permission prompts, as the TUI asks. */
export const GROK_INITIALIZE_META = { clientType: "extension" } as const;

export interface GrokToolActivity {
  label: string;
  kind: ChatAgentActivityKind;
  detail?: string;
  status?: "started" | "completed" | "failed";
}

/** The prompt of one ACP `session/prompt`: the text, then the pictures. */
export function grokPromptBlocks(prompt: string, images: CliAgentImageInput[] | undefined): Array<Record<string, unknown>> {
  const blocks: Array<Record<string, unknown>> = [];
  if (prompt) blocks.push({ type: "text", text: prompt });
  for (const image of images ?? []) {
    blocks.push({ type: "image", mimeType: image.mimeType, data: image.dataBase64 });
  }
  if (blocks.length === 0) blocks.push({ type: "text", text: "" });
  return blocks;
}

/** A tool call's row, in Grok's own words: ACP's `title` is the line its
 *  terminal shows ("Write `/path`", "Execute `ls`"). */
export function grokToolActivity(update: Record<string, unknown>, previous?: GrokToolActivity): GrokToolActivity | undefined {
  const title = stringField(update, "title")?.trim();
  const acpKind = stringField(update, "kind");
  const raw = asRecord(update.rawInput);
  const meta = asRecord(asRecord(update._meta)?.["x.ai/tool"]);
  const toolLabel = stringField(meta ?? {}, "label");
  const label = title && title !== stringField(meta ?? {}, "name") ? title : previous?.label ?? toolLabel ?? title;
  if (!label) return undefined;
  const kind = grokActivityKind(acpKind, stringField(meta ?? {}, "kind")) ?? previous?.kind ?? "tool";
  const command = stringField(raw ?? {}, "command");
  const path = stringField(raw ?? {}, "file_path") ?? stringField(raw ?? {}, "path");
  const detail = command ?? path ?? previous?.detail;
  const status = grokActivityStatus(stringField(update, "status"));
  return { label, kind, ...(detail ? { detail } : {}), ...(status ? { status } : {}) };
}

function grokActivityKind(acpKind: string | undefined, toolKind: string | undefined): ChatAgentActivityKind | undefined {
  if (acpKind === "edit" || acpKind === "delete" || acpKind === "move" || toolKind === "write") return "file-edit";
  if (acpKind === "execute") return "command";
  if (acpKind === "fetch") return "web";
  if (acpKind) return "tool";
  return undefined;
}

function grokActivityStatus(status: string | undefined): GrokToolActivity["status"] {
  if (status === "completed") return "completed";
  if (status === "failed") return "failed";
  if (status === "pending" || status === "in_progress") return "started";
  return undefined;
}

/** The context the session holds, from the token count Grok stamps on its
 *  updates (`_meta.totalTokens`) and the model's window it announced. */
export function grokContextUsage(usedTokens: number | undefined, windowTokens: number | undefined, model: string | undefined): AgentContextUsage | undefined {
  if (!usedTokens || usedTokens <= 0 || !windowTokens || windowTokens <= 0) return undefined;
  return {
    usedTokens,
    contextWindowTokens: windowTokens,
    percentage: Math.min(100, Math.round((usedTokens / windowTokens) * 1000) / 10),
    source: "grok-cli",
    updatedAt: new Date().toISOString(),
    ...(model ? { model } : {}),
    windowFromCli: true
  };
}

/** The model the session runs on and its context window, from ACP's model
 *  state (`session/new`, `session/resume`, `_x.ai/models/update`). */
export function grokModelState(value: unknown): { model?: string; windowTokens?: number; effort?: string } {
  const state = asRecord(value);
  if (!state) return {};
  const model = stringField(state, "currentModelId")?.trim() || undefined;
  const models = Array.isArray(state.availableModels) ? state.availableModels : [];
  const current = models.map(asRecord).find((item) => item && stringField(item, "modelId") === model);
  const meta = asRecord(current?._meta);
  const window = typeof meta?.totalContextTokens === "number" ? meta.totalContextTokens : undefined;
  const effort = stringField(meta ?? {}, "reasoningEffort");
  return { ...(model ? { model } : {}), ...(window ? { windowTokens: window } : {}), ...(effort ? { effort } : {}) };
}

/** A session Grok cannot find (resume of a deleted or foreign session). */
export function isGrokSessionMissing(message: string): boolean {
  return /session/i.test(message) && /not found|no such|unknown|does not exist|missing/i.test(message);
}
