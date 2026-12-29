import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { contextWindowForModel } from "../../../../shared/agentContext";
import type { CliProviderHost, ProviderSwitchTarget, ProviderSwitchTargetLimits } from "../../../../shared/types";
import { AGY_TOOL_OUTPUT_LIMIT_CHARS } from "../../cliAgents/transcripts/agy";
import { CODEX_PICTURE_TYPES, CODEX_TOOL_RESULT_MEMORY_LIMIT_BYTES } from "../../cliAgents/transcripts/codex";
import { GROK_MAX_REQUEST_BYTES, GROK_PICTURE_TYPES, GROK_REQUEST_RESERVE_BYTES } from "../../cliAgents/transcripts/grok";

/** Grok leaves out the pictures of a request bigger than 50 MiB (its own part is reserved), and those of other types (step 0). */
const GROK_PICTURE_LIMITS = {
  acceptsImages: true, imageTypes: GROK_PICTURE_TYPES, picturesDroppedAboveBytes: GROK_MAX_REQUEST_BYTES - GROK_REQUEST_RESERVE_BYTES
} satisfies ProviderSwitchTargetLimits;

/** Claude Code compacts this far below its window (step 0: window minus 33,000). */
const CLAUDE_COMPACT_MARGIN_TOKENS = 33_000;
/** On a subscription a server experiment caps Claude Code's window at 400,000
 *  after its first turn (step 0), unless the window is set. */
const CLAUDE_SUBSCRIPTION_WINDOW_CAP = 400_000;
/** The window AccordAgents sets for Claude Code on Z.ai and MiniMax hosts
 *  (CLAUDE_CODE_AUTO_COMPACT_WINDOW). */
const CLAUDE_HOSTED_WINDOW = 1_000_000;
/** Codex compacts at 90% of its window when its config sets no limit (step 0, ModelInfo::auto_compact_token_limit). */
const CODEX_AUTO_COMPACT_SHARE = 0.9;
/** Antigravity's own compaction points (step 0: max_context_tokens of its generation records). */
const AGY_GEMINI_COMPACT_TOKENS = 512_000;
const AGY_CLAUDE_COMPACT_TOKENS = 840_000;

interface CodexModelEntry {
  slug?: string;
  context_window?: number;
  input_modalities?: string[];
}

interface GrokModelEntry {
  info?: { context_window?: number; auto_compact_threshold_percent?: number };
}

async function readJson(file: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(file, "utf8"));
  } catch {
    return undefined;
  }
}

function homeOf(env: NodeJS.ProcessEnv): string {
  return env.HOME?.trim() || homedir();
}

/** What a target can hold, read where its CLI keeps it (Codex's and Grok's
 *  model caches) or as step 0 measured it. A limit not known is left out: the
 *  model is then not offered (the User's rule 3). */
export async function providerSwitchTargetLimits(
  target: ProviderSwitchTarget,
  host: CliProviderHost | undefined,
  env: NodeJS.ProcessEnv
): Promise<ProviderSwitchTargetLimits> {
  switch (target.kind) {
    case "claude-code": {
      const window = contextWindowForModel("claude-code", target.model);
      if (!window) return { acceptsImages: false };
      const cliWindow = host ? Math.min(window, CLAUDE_HOSTED_WINDOW) : Math.min(window, CLAUDE_SUBSCRIPTION_WINDOW_CAP);
      // Only Anthropic's own API is known to take the pictures Claude Code sends (Z.ai takes none, step 0).
      return { autoCompactTokens: cliWindow - CLAUDE_COMPACT_MARGIN_TOKENS, acceptsImages: !host || host.vendor === "anthropic" };
    }
    case "codex-cli": {
      if (host) return { acceptsImages: false };
      const codexHome = env.CODEX_HOME?.trim() || path.join(homeOf(env), ".codex");
      const cache = await readJson(path.join(codexHome, "models_cache.json")) as { models?: CodexModelEntry[] } | undefined;
      const entry = cache?.models?.find((model) => model.slug === target.model);
      if (!entry?.context_window) return { acceptsImages: false };
      // A result injected into Codex carries its 12,000-token budget: a longer one is held cut.
      return {
        autoCompactTokens: Math.floor(entry.context_window * CODEX_AUTO_COMPACT_SHARE),
        acceptsImages: entry.input_modalities?.includes("image") === true,
        imageTypes: CODEX_PICTURE_TYPES,
        maxToolResultBytes: CODEX_TOOL_RESULT_MEMORY_LIMIT_BYTES
      };
    }
    case "gemini-cli": {
      const model = target.model.toLowerCase();
      const autoCompactTokens = /claude/.test(model) ? AGY_CLAUDE_COMPACT_TOKENS : /gemini/.test(model) ? AGY_GEMINI_COMPACT_TOKENS : undefined;
      // Antigravity holds a tool's output cut to its limit (in characters; a
      // UTF-8 byte count is never smaller): a longer result may not be held whole.
      return { ...(autoCompactTokens ? { autoCompactTokens } : {}), acceptsImages: true, maxToolResultBytes: AGY_TOOL_OUTPUT_LIMIT_CHARS };
    }
    case "grok-cli": {
      const grokHome = env.GROK_HOME?.trim() || path.join(homeOf(env), ".grok");
      const cache = await readJson(path.join(grokHome, "models_cache.json")) as { models?: Record<string, GrokModelEntry> } | undefined;
      const info = cache?.models?.[target.model]?.info;
      if (!info?.context_window || !info.auto_compact_threshold_percent) return GROK_PICTURE_LIMITS;
      return {
        autoCompactTokens: Math.floor((info.context_window * info.auto_compact_threshold_percent) / 100),
        ...GROK_PICTURE_LIMITS
      };
    }
  }
}
