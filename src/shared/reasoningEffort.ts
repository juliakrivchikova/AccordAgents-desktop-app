import type { ChatProviderKind, ChatReasoningEffort, ProviderReasoningEffortOption } from "./types";
import type { AppText } from "./i18n/appText";

const REASONING_EFFORT_LABELS: Record<ChatReasoningEffort, AppText> = {
  none: "None",
  minimal: "Minimal",
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "Extra High",
  max: "Max",
  ultra: "Ultra"
};

/** The app's names of the efforts; a CLI's catalog may name its own. */
export const REASONING_EFFORT_NAMES: readonly AppText[] = Object.values(REASONING_EFFORT_LABELS);

export const CHAT_REASONING_EFFORT_ORDER: readonly ChatReasoningEffort[] = ["none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra"];
const CODEX_REASONING_EFFORTS: ChatReasoningEffort[] = [...CHAT_REASONING_EFFORT_ORDER];
const CLAUDE_REASONING_EFFORTS: ChatReasoningEffort[] = ["low", "medium", "high", "xhigh", "max"];
// Antigravity CLI (`agy`) folds effort into the model label (e.g. "Gemini 3.5 Flash (High)"),
// so gemini-cli exposes no separate reasoning-effort dimension.
const GEMINI_CLI_REASONING_EFFORTS: ChatReasoningEffort[] = [];
// Grok Build 1.0.92's `/effort` for grok-4.7 (its ACP reasoning_effort
// option): Extra High, High (recommended, its default), Medium, Low.
const GROK_CLI_REASONING_EFFORTS: ChatReasoningEffort[] = ["low", "medium", "high", "xhigh"];

export function normalizeChatReasoningEffort(value: unknown, kind?: ChatProviderKind): ChatReasoningEffort | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  const key = value.trim().toLowerCase().replace(/[\s_-]+/g, "");
  const aliases: Record<string, ChatReasoningEffort> = {
    none: "none",
    no: "none",
    minimal: "minimal",
    min: "minimal",
    low: "low",
    medium: "medium",
    med: "medium",
    high: "high",
    xhigh: "xhigh",
    extrahigh: "xhigh",
    extra: "xhigh",
    max: "max",
    maximum: "max",
    ultra: "ultra"
  };
  const effort = aliases[key];
  if (!effort || (kind && !isReasoningEffortForProvider(effort, kind))) {
    return undefined;
  }
  return effort;
}

function reasoningEffortsForProvider(kind: ChatProviderKind): ChatReasoningEffort[] {
  if (kind === "claude-code") {
    return CLAUDE_REASONING_EFFORTS;
  }
  if (kind === "gemini-cli") {
    return GEMINI_CLI_REASONING_EFFORTS;
  }
  if (kind === "grok-cli") {
    return GROK_CLI_REASONING_EFFORTS;
  }
  return CODEX_REASONING_EFFORTS;
}

export function reasoningEffortOptionsForProvider(kind: ChatProviderKind): Array<ProviderReasoningEffortOption & { label: AppText }> {
  return reasoningEffortsForProvider(kind).map((id) => ({
    id,
    label: chatReasoningEffortLabel(id)
  }));
}

export function isReasoningEffortForProvider(effort: ChatReasoningEffort, kind: ChatProviderKind): boolean {
  return reasoningEffortsForProvider(kind).includes(effort);
}

export function chatReasoningEffortLabel(effort: ChatReasoningEffort): AppText {
  return REASONING_EFFORT_LABELS[effort];
}
