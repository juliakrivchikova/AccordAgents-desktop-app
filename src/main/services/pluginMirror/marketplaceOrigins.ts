import { readFile } from "node:fs/promises";
import path from "node:path";

/** How a git marketplace was added on this computer beyond its address:
 *  the branch or tag it follows and the folders it checks out. Another
 *  computer adds it the same way, or it would get other plugins. */
export interface MarketplaceGitOptions {
  ref?: string;
  sparsePaths?: string[];
}

/** Claude Code lists a marketplace's ref but not its sparse folders, which
 *  it keeps in `plugins/known_marketplaces.json` of its folder. */
export async function claudeMarketplaceSparsePaths(env: NodeJS.ProcessEnv): Promise<Map<string, string[]>> {
  const folder = env.CLAUDE_CONFIG_DIR || (env.HOME ? path.join(env.HOME, ".claude") : undefined);
  const found = new Map<string, string[]>();
  if (!folder) return found;
  const content = await readFile(path.join(folder, "plugins", "known_marketplaces.json"), "utf8").catch(() => undefined);
  if (!content) return found;
  try {
    const known = JSON.parse(content) as Record<string, { source?: { sparsePaths?: unknown } } | undefined>;
    for (const [name, entry] of Object.entries(known)) {
      const paths = stringList(entry?.source?.sparsePaths);
      if (paths.length > 0) found.set(name, paths);
    }
  } catch {
    // Not readable: added as listed, without folders.
  }
  return found;
}

/** Codex lists neither: both are in `[marketplaces.<name>]` of its
 *  config.toml (`ref`, `sparse_paths`), one line each as Codex writes them. */
export async function codexMarketplaceGitOptions(env: NodeJS.ProcessEnv): Promise<Map<string, MarketplaceGitOptions>> {
  const folder = env.CODEX_HOME || (env.HOME ? path.join(env.HOME, ".codex") : undefined);
  const found = new Map<string, MarketplaceGitOptions>();
  if (!folder) return found;
  const content = await readFile(path.join(folder, "config.toml"), "utf8").catch(() => undefined);
  if (!content) return found;
  let current: string | undefined;
  for (const line of content.split(/\r?\n/)) {
    const header = /^\s*\[([^\]]+)\]\s*(?:#.*)?$/.exec(line);
    if (header) {
      const table = /^marketplaces\.(?:"([^"]+)"|([A-Za-z0-9._-]+))$/.exec(header[1].trim());
      current = table ? table[1] ?? table[2] : undefined;
      continue;
    }
    if (!current) continue;
    const ref = /^\s*ref\s*=\s*"([^"]*)"\s*(?:#.*)?$/.exec(line);
    if (ref?.[1]) found.set(current, { ...found.get(current), ref: ref[1] });
    const sparse = /^\s*sparse_paths\s*=\s*\[(.*)\]\s*(?:#.*)?$/.exec(line);
    if (sparse) {
      const paths = [...sparse[1].matchAll(/"([^"]*)"/g)].map((match) => match[1]).filter(Boolean);
      if (paths.length > 0) found.set(current, { ...found.get(current), sparsePaths: paths });
    }
  }
  return found;
}

function stringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string" && item.trim() !== "") : [];
}
