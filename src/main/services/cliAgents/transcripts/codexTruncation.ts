import { readFile } from "node:fs/promises";
import path from "node:path";
import { asRecord } from "../runs/records";
import type { CodexHistoryEntry } from "./codexRollout";

/**
 * Codex keeps a tool result in its model's history cut to a budget while its
 * rollout keeps the result whole (codex-rs 0.177.4 context_manager/history.rs
 * `record_item_with_metadata`, utils/output-truncation; step 0's big-output
 * probe: 61 228 bytes injected, 48 000 sent with "…3307 tokens truncated…").
 *
 * The budget is the limit Codex stored with the result
 * (`fallback_token_limit_override`, in tokens, allowance included), else the
 * model's `truncation_policy` with Codex's 20 % serialization allowance. Codex
 * counts a token as 4 bytes, rounded up. A text result is cut when its UTF-8
 * bytes exceed the budget; a result of parts spends the budget part by part
 * (images are free) and is cut at the first text part that does not fit.
 */
export interface CodexTruncationPolicy {
  mode: "tokens" | "bytes";
  limit: number;
}

/** The longest tool result Codex holds whole, in UTF-8 bytes of its text, on a
 *  model of Codex's catalog: every one has truncation_policy tokens 10 000
 *  (models_cache.json), × 1.2 allowance × 4 bytes per token. A longer result is
 *  held cut, so Codex is no target for a session that holds one. */
export const CODEX_TOOL_RESULT_MEMORY_LIMIT_BYTES = 48_000;

/** The same on a model Codex does not know (an added provider's): Codex's
 *  fallback truncation_policy is bytes 10 000 (models-manager
 *  `model_info_from_slug`), × 1.2 allowance. */
export const CODEX_UNKNOWN_MODEL_TOOL_RESULT_MEMORY_LIMIT_BYTES = 12_000;

const UNKNOWN_MODEL_POLICY: CodexTruncationPolicy = { mode: "bytes", limit: 10_000 };
const SERIALIZATION_ALLOWANCE = 1.2;
const BYTES_PER_TOKEN = 4;
const CONFIGURED_LIMIT_PATTERN = /^\s*tool_output_token_limit\s*=\s*([0-9][0-9_]*)\s*(?:#.*)?$/gm;

/**
 * The budget Codex cuts results to for `model` in this CODEX_HOME: the model's
 * policy from Codex's catalog cache, else Codex's policy for an unknown model.
 * A `tool_output_token_limit` anywhere in config.toml (a profile's too) counts
 * when it is stricter. A `-c` override of a run is not seen here.
 */
export async function codexToolResultPolicy(home: string, model: string | undefined): Promise<CodexTruncationPolicy> {
  const modelPolicy = (model ? await catalogPolicy(home, model) : undefined) ?? UNKNOWN_MODEL_POLICY;
  const configured = (await configuredTokenLimits(home)).map((tokens): CodexTruncationPolicy =>
    modelPolicy.mode === "tokens" ? { mode: "tokens", limit: tokens } : { mode: "bytes", limit: tokens * BYTES_PER_TOKEN }
  );
  const strictest = [modelPolicy, ...configured].reduce((kept, policy) => (byteBudget(policy) < byteBudget(kept) ? policy : kept));
  return { mode: strictest.mode, limit: Math.ceil(strictest.limit * SERIALIZATION_ALLOWANCE) };
}

/** Whether Codex holds this result cut. Codex does not cut a result whose
 *  audio it already budgeted (`tool_audio_budget_applied`). */
export function codexHoldsResultCut(entry: CodexHistoryEntry, policy: CodexTruncationPolicy): boolean {
  if (entry.metadata?.tool_audio_budget_applied === true) {
    return false;
  }
  const stored = entry.metadata?.fallback_token_limit_override;
  const effective: CodexTruncationPolicy = typeof stored === "number" && stored >= 0 ? { mode: "tokens", limit: stored } : policy;
  return codexCutsOutput(entry.item.output, effective);
}

/** `output` as a Responses item carries it: a text, or a list of parts. Empty
 *  text parts cost nothing: Codex drops them from the history. */
export function codexCutsOutput(output: unknown, policy: CodexTruncationPolicy): boolean {
  if (typeof output === "string") {
    return Buffer.byteLength(output, "utf8") > byteBudget(policy);
  }
  if (!Array.isArray(output)) {
    return false;
  }
  let remaining = policy.limit;
  for (const part of output) {
    const record = asRecord(part);
    const text = record?.type === "input_text" && typeof record.text === "string" ? record.text : "";
    if (!text) {
      continue;
    }
    const bytes = Buffer.byteLength(text, "utf8");
    const cost = policy.mode === "tokens" ? Math.ceil(bytes / BYTES_PER_TOKEN) : bytes;
    if (cost > remaining) {
      return true;
    }
    remaining -= cost;
  }
  return false;
}

function byteBudget(policy: CodexTruncationPolicy): number {
  return policy.mode === "tokens" ? policy.limit * BYTES_PER_TOKEN : policy.limit;
}

async function catalogPolicy(home: string, model: string): Promise<CodexTruncationPolicy | undefined> {
  let catalog: unknown;
  try {
    catalog = JSON.parse(await readFile(path.join(home, "models_cache.json"), "utf8")) as unknown;
  } catch {
    return undefined;
  }
  const models = Array.isArray(catalog) ? catalog : asRecord(catalog)?.models;
  const entry = Array.isArray(models) ? models.map(asRecord).find((record) => record?.slug === model) : undefined;
  const policy = asRecord(entry?.truncation_policy);
  const mode = policy?.mode;
  const limit = policy?.limit;
  if ((mode !== "tokens" && mode !== "bytes") || typeof limit !== "number" || !Number.isFinite(limit) || limit < 0) {
    return undefined;
  }
  return { mode, limit };
}

async function configuredTokenLimits(home: string): Promise<number[]> {
  let text: string;
  try {
    text = await readFile(path.join(home, "config.toml"), "utf8");
  } catch {
    return [];
  }
  return [...text.matchAll(CONFIGURED_LIMIT_PATTERN)].map((match) => Number(match[1].replace(/_/g, ""))).filter(Number.isFinite);
}
