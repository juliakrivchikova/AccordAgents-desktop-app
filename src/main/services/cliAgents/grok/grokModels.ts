import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import type { CliStartDefaults } from "../../../../shared/cliStartDefaults";
import type { ChatReasoningEffort, ProviderModel, ProviderModelCatalog, ProviderReasoningEffortOption } from "../../../../shared/types";
import { chatReasoningEffortLabel, normalizeChatReasoningEffort, reasoningEffortOptionsForProvider } from "../../../../shared/reasoningEffort";

/** Where Grok keeps its home: `GROK_HOME`, else `~/.grok`. */
export function grokHome(env: NodeJS.ProcessEnv): string {
  return env.GROK_HOME?.trim() || path.join(homedir(), ".grok");
}

/**
 * `grok models` (grok 1.0.92) says the sign-in, the default model and the
 * list, and exits 0 either way:
 *
 *     You are logged in with grok.com.
 *     Default model: grok-4.7
 *     Available models:
 *       * grok-4.7 (default)
 */
export function parseGrokModelList(output: string): { models: ProviderModel[]; defaultModel?: string } {
  const efforts = reasoningEffortOptionsForProvider("grok-cli").map((option) => ({
    ...option,
    ...(option.id === "high" ? { recommended: true } : {})
  }));
  const seen = new Set<string>();
  const models: ProviderModel[] = [];
  let defaultModel = /^\s*Default model:\s*(\S+)/im.exec(output)?.[1];
  for (const line of output.split(/\r?\n/)) {
    const bullet = /^\s*[*-]\s+(\S+)(.*)$/.exec(line);
    const id = bullet?.[1];
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const isDefault = /\(default\)/i.test(bullet?.[2] ?? "");
    if (isDefault) defaultModel ??= id;
    models.push({
      id,
      label: grokModelLabel(id),
      source: "cli",
      supportedReasoningEfforts: efforts,
      defaultReasoningEffort: "high",
      ...(isDefault || id === defaultModel ? { recommended: true } : {})
    });
  }
  return { models, ...(defaultModel ? { defaultModel } : {}) };
}

/** "grok-4.7" reads "Grok 4.7", as Grok's own model list names it. */
export function grokModelLabel(id: string): string {
  return id.split(/[-_]/g).map((part) => part.toLowerCase() === "grok" ? "Grok" : part).join(" ");
}

/** The mode Grok's own config starts it in (`[ui] permission_mode` in
 *  ~/.grok/config.toml), as the composer names it; none when unset (Grok's
 *  terminal then starts in Auto-review, defaultChatAccessOption). */
export function grokStartAccess(configToml: string): string | undefined {
  let inUi = false;
  for (const raw of configToml.split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, "").trim();
    const section = /^\[([^\]]+)\]$/.exec(line);
    if (section) {
      inUi = section[1]?.trim() === "ui";
      continue;
    }
    if (!inUi) continue;
    const value = /^permission_mode\s*=\s*"([^"]*)"/.exec(line)?.[1]?.trim().toLowerCase();
    if (!value) continue;
    if (value === "always-approve" || value === "bypasspermissions" || value === "yolo") return "always-approve";
    if (value === "auto" || value === "auto-review") return "auto-review";
    if (value === "plan") return "plan";
    if (value === "ask" || value === "default" || value === "normal") return "default";
    return undefined;
  }
  return undefined;
}

export async function readGrokStartAccess(env: NodeJS.ProcessEnv): Promise<string | undefined> {
  try {
    return grokStartAccess(await readFile(path.join(grokHome(env), "config.toml"), "utf8"));
  } catch {
    return undefined;
  }
}

/** What Grok's own model picker shows for a model. */
export interface GrokModelDetail {
  name?: string;
  description?: string;
  efforts?: ProviderReasoningEffortOption[];
  defaultEffort?: ChatReasoningEffort;
}

/**
 * Grok's model picker names each model, says what it is for and offers the
 * efforts that model takes (grok-4.5 has no Extra High); `grok models` prints
 * only ids. Grok keeps that list in ~/.grok/models_cache.json (grok 1.0.92:
 * `models.<id>.info` with `name`, `description`, `reasoning_effort` and
 * `reasoning_efforts: [{ id, label, description, default }]`), written when it
 * reads its models, as `grok models` does. Which models there are stays what
 * `grok models` says; anything unreadable gives no details.
 */
export function parseGrokModelDetails(cacheJson: string): Map<string, GrokModelDetail> {
  const details = new Map<string, GrokModelDetail>();
  let parsed: unknown;
  try {
    parsed = JSON.parse(cacheJson);
  } catch {
    return details;
  }
  const models = record(record(parsed)?.models);
  if (!models) return details;
  for (const [id, entry] of Object.entries(models)) {
    const info = record(record(entry)?.info);
    if (!info) continue;
    const detail: GrokModelDetail = {};
    const name = text(info.name);
    if (name) detail.name = name;
    const description = text(info.description);
    if (description) detail.description = description;
    const efforts: ProviderReasoningEffortOption[] = [];
    let marked: ChatReasoningEffort | undefined;
    for (const item of Array.isArray(info.reasoning_efforts) ? info.reasoning_efforts : []) {
      const option = record(item);
      const effort = normalizeChatReasoningEffort(option?.id ?? option?.value, "grok-cli");
      if (!option || !effort) continue;
      if (option.default === true) marked = effort;
      if (efforts.some((known) => known.id === effort)) continue;
      const optionDescription = text(option.description);
      efforts.push({ id: effort, label: text(option.label) ?? chatReasoningEffortLabel(effort), ...(optionDescription ? { description: optionDescription } : {}) });
    }
    const defaultEffort = marked ?? normalizeChatReasoningEffort(info.reasoning_effort, "grok-cli");
    if (efforts.length > 0) {
      detail.efforts = efforts.map((option) => option.id === defaultEffort ? { ...option, recommended: true } : option);
      if (defaultEffort && efforts.some((option) => option.id === defaultEffort)) detail.defaultEffort = defaultEffort;
    } else if (defaultEffort) {
      detail.defaultEffort = defaultEffort;
    }
    details.set(id, detail);
  }
  return details;
}

export async function readGrokModelDetails(env: NodeJS.ProcessEnv): Promise<Map<string, GrokModelDetail>> {
  try {
    return parseGrokModelDetails(await readFile(path.join(grokHome(env), "models_cache.json"), "utf8"));
  } catch {
    return new Map();
  }
}

function withGrokDetail(model: ProviderModel, detail: GrokModelDetail | undefined): ProviderModel {
  if (!detail) return model;
  const { defaultReasoningEffort: _fallback, ...rest } = model;
  const efforts = detail.efforts ?? model.supportedReasoningEfforts;
  const defaultEffort = detail.defaultEffort ?? (efforts?.some((option) => option.id === _fallback) ? _fallback : undefined);
  return {
    ...rest,
    ...(detail.name ? { label: detail.name } : {}),
    ...(detail.description ? { description: detail.description } : {}),
    ...(efforts ? { supportedReasoningEfforts: efforts } : {}),
    ...(detail.efforts ? { reasoningEffortsFromCli: true as const } : {}),
    ...(defaultEffort ? { defaultReasoningEffort: defaultEffort } : {})
  };
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function text(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

export function grokModelCatalog(
  output: string,
  fetchedAt: string,
  access: string | undefined,
  details: Map<string, GrokModelDetail> = new Map()
): ProviderModelCatalog {
  const listed = parseGrokModelList(output);
  const defaultModel = listed.defaultModel;
  const models = listed.models.map((model) => withGrokDetail(model, details.get(model.id)));
  if (models.length === 0) throw new Error("`grok models` returned no models.");
  const label = defaultModel ? models.find((model) => model.id === defaultModel)?.label : undefined;
  const startDefaults: CliStartDefaults = {
    ...(access ? { access } : {}),
    ...(defaultModel ? { model: defaultModel, ...(label ? { modelLabel: label } : {}) } : {})
  };
  return { kind: "grok-cli", models, authoritative: true, fetchedAt, ...(Object.keys(startDefaults).length > 0 ? { startDefaults } : {}) };
}
