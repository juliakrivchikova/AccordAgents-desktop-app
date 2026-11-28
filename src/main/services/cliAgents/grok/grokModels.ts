import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import type { CliStartDefaults } from "../../../../shared/cliStartDefaults";
import type { ProviderModel, ProviderModelCatalog } from "../../../../shared/types";
import { reasoningEffortOptionsForProvider } from "../../../../shared/reasoningEffort";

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

export function grokModelCatalog(output: string, fetchedAt: string, access: string | undefined): ProviderModelCatalog {
  const { models, defaultModel } = parseGrokModelList(output);
  if (models.length === 0) throw new Error("`grok models` returned no models.");
  const label = defaultModel ? models.find((model) => model.id === defaultModel)?.label : undefined;
  const startDefaults: CliStartDefaults = {
    ...(access ? { access } : {}),
    ...(defaultModel ? { model: defaultModel, ...(label ? { modelLabel: label } : {}) } : {})
  };
  return { kind: "grok-cli", models, authoritative: true, fetchedAt, ...(Object.keys(startDefaults).length > 0 ? { startDefaults } : {}) };
}
