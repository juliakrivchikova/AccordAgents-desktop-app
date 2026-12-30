import type { AgentContextUsage, AgentContextUsageSource, ProviderKind } from "./types";
import { type AppText, appSentence } from "./i18n/appText";

const OPENAI_MODEL_CONTEXT_WINDOWS: Record<string, number> = {
  "gpt-5.2": 400_000,
  "gpt-5.2-2025-12-11": 400_000,
  "gpt-5.2-codex": 400_000,
  "gpt-5.2-pro": 400_000,
  "gpt-5.2-chat-latest": 128_000,
  "gpt-5.5": 400_000,
  "gpt-5.5-codex": 400_000,
  "gpt-5.1": 400_000,
  "gpt-5.1-codex": 400_000,
  "gpt-5.1-codex-max": 400_000,
  "gpt-5.1-codex-mini": 400_000,
  "gpt-5.1-chat-latest": 128_000,
  "gpt-5": 400_000,
  "gpt-5-codex": 400_000,
  "gpt-5-mini": 400_000,
  "gpt-5-nano": 400_000,
  "gpt-5-chat-latest": 128_000,
  "gpt-4.1": 1_047_576,
  "gpt-4.1-mini": 1_047_576,
  "gpt-4.1-nano": 1_047_576
};

const CLAUDE_MODEL_CONTEXT_WINDOWS: Record<string, number> = {
  "sonnet": 1_000_000,
  "opus": 1_000_000,
  "haiku": 1_000_000,
  "fable": 1_000_000,
  "claude-fable-5": 1_000_000,
  "claude-sonnet-4-6": 1_000_000,
  "claude-opus-4-8": 1_000_000,
  "claude-opus-4-7": 1_000_000,
  "claude-opus-4-6": 1_000_000,
  "claude-sonnet-4-5": 200_000,
  "claude-haiku-4-5": 200_000,
  "claude-opus-4-1": 200_000,
  "claude-sonnet-4": 200_000,
  "claude-sonnet-4-20250514": 200_000,
  "claude-3-7-sonnet": 200_000,
  "claude-3-7-sonnet-latest": 200_000,
  "claude-3-5-sonnet": 200_000,
  "claude-3-5-sonnet-latest": 200_000,
  "claude-3-5-haiku": 200_000,
  "claude-3-opus": 200_000,
  "claude-3-sonnet": 200_000,
  "claude-3-haiku": 200_000
};

// Antigravity CLI (`agy`) model ids are the display labels from `agy models`,
// e.g. "Gemini 3.5 Flash (Medium)" — effort is baked into the label.
const GEMINI_CLI_MODEL_CONTEXT_WINDOWS: Record<string, number> = {
  "gemini 3.5 flash (low)": 1_048_576,
  "gemini 3.5 flash (medium)": 1_048_576,
  "gemini 3.5 flash (high)": 1_048_576,
  "gemini 3.1 pro (low)": 1_048_576,
  "gemini 3.1 pro (high)": 1_048_576,
  "claude sonnet 4.6 (thinking)": 1_000_000,
  "claude opus 4.6 (thinking)": 1_000_000,
  "gpt-oss 120b (medium)": 131_072
};

export function contextWindowForModel(kind: ProviderKind, model: string | undefined): number | undefined {
  const normalized = normalizeModelId(model);
  if (!normalized) {
    return undefined;
  }
  if (kind === "codex-cli" || kind === "openai") {
    return contextWindowFromMap(OPENAI_MODEL_CONTEXT_WINDOWS, normalized) ?? openAiFamilyContextWindow(normalized);
  }
  if (kind === "claude-code" || kind === "anthropic") {
    // The CLI's own suffix for a model run with the 1M window ("sonnet[1m]").
    if (/\[1m\]$/.test(normalized)) {
      return 1_000_000;
    }
    return contextWindowFromMap(CLAUDE_MODEL_CONTEXT_WINDOWS, normalized)
      ?? claudeFamilyContextWindow(normalized)
      ?? glmFamilyContextWindow(normalized);
  }
  if (kind === "gemini-cli" || kind === "gemini") {
    return contextWindowFromMap(GEMINI_CLI_MODEL_CONTEXT_WINDOWS, normalized) ?? geminiFamilyContextWindow(normalized);
  }
  if (kind === "grok-cli") {
    // Grok Build reports the window itself (its model state's
    // totalContextTokens); this is for a figure read without it. grok-4.7:
    // 256,000 (1.0.92).
    return /^grok[\s-]*4/.test(normalized) ? 256_000 : undefined;
  }
  return undefined;
}

function geminiFamilyContextWindow(normalizedModel: string): number | undefined {
  if (/^gemini[\s-]*[3-9]/.test(normalizedModel)) {
    return 1_048_576;
  }
  if (/^claude[\s-]*(?:opus|sonnet)[\s-]*4\.?6/.test(normalizedModel)) {
    return 1_000_000;
  }
  if (normalizedModel.startsWith("gpt-oss")) {
    return 131_072;
  }
  return undefined;
}

// Fallbacks so a newly released model id (e.g. claude-opus-4-8, gpt-5.5) still
// resolves a context window before its explicit entry is added above. The Claude
// session log carries no context-window field, so an unresolved window means the
// context indicator silently disappears — these keep it working across model bumps.
function claudeFamilyContextWindow(normalizedModel: string): number | undefined {
  // The minor version can be absent ("claude-opus-5"); the eight digits of a
  // snapshot date are not one.
  const frontier = normalizedModel.match(/^claude-(?:opus|sonnet)-(\d+)(?:-(\d{1,2}))?(?!\d)/);
  if (frontier) {
    const major = Number(frontier[1]);
    const minor = Number(frontier[2] ?? 0);
    if (major > 4 || (major === 4 && minor >= 6)) {
      return 1_000_000;
    }
    return 200_000;
  }
  if (normalizedModel.startsWith("claude-fable")) {
    return 1_000_000;
  }
  // Claude Code 2.1.330 runs claude-haiku-5-5 with a 1M window and
  // claude-haiku-4-5 with 200k (its own `modelUsage.contextWindow`).
  const haiku = normalizedModel.match(/^claude-haiku-(\d+)/);
  if (haiku) {
    return Number(haiku[1]) >= 5 ? 1_000_000 : 200_000;
  }
  return undefined;
}

// GLM-5.x served through Claude Code (Z.ai endpoint). Z.ai's sheet says 1M, but
// Claude Code 2.1.257 does not recognize GLM ids and reports `contextWindow:
// 200000` for them in its own stream, which is what the CLI's context display
// uses; the session-log fallback here matches that so both paths agree.
function glmFamilyContextWindow(normalizedModel: string): number | undefined {
  return /^glm-5(\.\d+)?(-flash)?$/.test(normalizedModel) ? 200_000 : undefined;
}

function openAiFamilyContextWindow(normalizedModel: string): number | undefined {
  if (/^gpt-5(\.\d+)?(-codex(-max|-mini)?|-pro)?$/.test(normalizedModel)) {
    return 400_000;
  }
  return undefined;
}

export function buildAgentContextUsage(input: {
  usedTokens: number | undefined;
  contextWindowTokens: number | undefined;
  source: AgentContextUsageSource;
  updatedAt?: string;
  model?: string;
  windowFromCli?: boolean;
}): AgentContextUsage | undefined {
  const usedTokens = positiveInteger(input.usedTokens);
  const contextWindowTokens = positiveInteger(input.contextWindowTokens);
  if (!usedTokens || !contextWindowTokens) {
    return undefined;
  }
  const percentage = contextUsedPercentage(input.source, usedTokens, contextWindowTokens);
  return {
    usedTokens,
    contextWindowTokens,
    percentage,
    source: input.source,
    updatedAt: input.updatedAt ?? new Date().toISOString(),
    model: input.model?.trim() || undefined,
    ...(input.windowFromCli ? { windowFromCli: true as const } : {})
  };
}

/** Tokens Codex counts as always in the context (system prompt, fixed tool
 *  instructions): its "% context left" leaves them out of both the used part
 *  and the window (`BASELINE_TOKENS`, codex-rs protocol and tui token_usage,
 *  0.155.1). */
const CODEX_BASELINE_TOKENS = 12_000;

/** How much of the window is used, as the member's own CLI says it:
 *  Claude Code's `/context` rounds used / window (2.1.330); Codex shows
 *  100 − its "% context left", which leaves its baseline out (0.155.1);
 *  Antigravity shows no figure of its own, so used / window. */
export function contextUsedPercentage(source: AgentContextUsageSource, usedTokens: number, contextWindowTokens: number): number {
  if (source === "codex-cli") {
    if (contextWindowTokens <= CODEX_BASELINE_TOKENS) {
      return 100;
    }
    const effectiveWindow = contextWindowTokens - CODEX_BASELINE_TOKENS;
    const used = Math.max(0, usedTokens - CODEX_BASELINE_TOKENS);
    const remaining = Math.max(0, effectiveWindow - used);
    const left = Math.max(0, Math.min(100, Math.round((remaining / effectiveWindow) * 100)));
    return 100 - left;
  }
  return Math.max(0, Math.min(100, Math.round((usedTokens / contextWindowTokens) * 100)));
}

export function formatContextUsageLabel(usage: AgentContextUsage): AppText {
  const remainingPercentage = Math.max(0, Math.min(100, 100 - usage.percentage));
  return appSentence(`${remainingPercentage}% left (${formatContextTokenCount(usage.usedTokens)} used / ${formatContextTokenCount(usage.contextWindowTokens)} tokens)`);
}

function formatContextTokenCount(tokens: number): string {
  if (tokens >= 1_000_000) {
    const value = tokens / 1_000_000;
    return `${Number.isInteger(value) ? value.toFixed(0) : value.toFixed(1)}M`;
  }
  if (tokens >= 1_000) {
    return `${Math.round(tokens / 1_000)}k`;
  }
  return `${tokens}`;
}

export function normalizeAgentContextUsage(value: unknown): AgentContextUsage | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }
  const record = value as Partial<AgentContextUsage>;
  const source =
    record.source === "codex-cli" || record.source === "claude-code" || record.source === "gemini-cli" || record.source === "grok-cli"
      ? record.source
      : undefined;
  if (!source || typeof record.updatedAt !== "string") {
    return undefined;
  }
  return buildAgentContextUsage({
    usedTokens: record.usedTokens,
    contextWindowTokens: record.contextWindowTokens,
    source,
    updatedAt: record.updatedAt,
    model: typeof record.model === "string" ? record.model : undefined,
    windowFromCli: record.windowFromCli === true
  });
}

function contextWindowFromMap(map: Record<string, number>, normalizedModel: string): number | undefined {
  const exact = map[normalizedModel];
  if (exact) {
    return exact;
  }
  const snapshot = normalizedModel.replace(/-\d{4}-\d{2}-\d{2}$/, "").replace(/-\d{8}$/, "");
  return map[snapshot];
}

function normalizeModelId(model: string | undefined): string {
  return model?.trim().toLowerCase() ?? "";
}

function positiveInteger(value: unknown): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    return undefined;
  }
  return Math.floor(value);
}
