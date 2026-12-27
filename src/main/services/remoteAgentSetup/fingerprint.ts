import { createHash } from "node:crypto";
import { createReadStream, type Stats } from "node:fs";
import { lstat, readFile, readdir, realpath } from "node:fs/promises";
import path from "node:path";
import { PORTABLE_AGENT_SETUP_VERSION } from "./constants";
import { assertPortableSetupNotAborted, isExcludedPortableNestedName, isExcludedPortableRootName } from "./portableCopy";
import type { PortableAgentSetupPreparedInvocation, PortableAgentSetupRoots } from "./types";

/** How the sources are copied: a setup packed another way is packed again. */
const COPIED = process.platform === "win32" ? "-lf-scripts" : "";

export async function hashPortableBundle(bundleRoot: string, signal?: AbortSignal): Promise<string> {
  const hash = createHash("sha256");
  hash.update(`portable-agent-setup-v${PORTABLE_AGENT_SETUP_VERSION}\0`);
  await hashPortableEntry(bundleRoot, "", hash, signal);
  return hash.digest("hex");
}

/** One entry of the sources an agent setup is built from, as the walk meets it. */
type PortableSourceEntry =
  | { kind: "missing" | "broken-link" | "cycle"; logicalPath: string }
  | { kind: "dir"; logicalPath: string; stats: Stats }
  | { kind: "file"; logicalPath: string; stats: Stats; sourcePath: string };

/** Content hashes of source files by where they were read, with the stat they
 *  were read at: a file whose stat did not move is not read again. */
export type PortableSourceFileHashes = Map<string, { stamp: string; hash: string }>;

/** Stat only: cheap, but a file rewritten as it was moves it. */
export async function computePortableAgentSetupSourceFingerprint(
  roots: PortableAgentSetupRoots,
  signal?: AbortSignal,
  preparedInvocation: PortableAgentSetupPreparedInvocation = {}
): Promise<string> {
  assertPortableSetupNotAborted(signal);
  const hash = createHash("sha256");
  hash.update(`portable-agent-setup-source-v${PORTABLE_AGENT_SETUP_VERSION}${COPIED}\0`);
  await walkPortableAgentSetupSources(roots, signal, (entry) => {
    if (entry.kind === "dir") {
      hash.update(`dir\0${entry.logicalPath}\0${entry.stats.mtimeMs}\0${entry.stats.ctimeMs}\0${entry.stats.ino}\0`);
    } else if (entry.kind === "file") {
      const { stats } = entry;
      hash.update(`file\0${entry.logicalPath}\0${stats.size}\0${stats.mtimeMs}\0${stats.ctimeMs}\0${stats.ino}\0${stats.mode & 0o7777}\0`);
    } else {
      hash.update(`${entry.kind}\0${entry.logicalPath}\0`);
    }
  });
  hash.update(`invocation\0${JSON.stringify(preparedInvocation)}\0`);
  return hash.digest("hex");
}

/**
 * What the sources hold: names, exec bits and contents, read again only for
 * the files whose stat moved since `known` saw them. Claude Code rewrites the
 * manifests of the skills it syncs as they were every few minutes; by stat
 * alone that looked like a change of a 1.4 GB setup each time (QA on AWS,
 * 2026-12-18).
 */
export async function computePortableAgentSetupSourceContentFingerprint(
  roots: PortableAgentSetupRoots,
  signal?: AbortSignal,
  preparedInvocation: PortableAgentSetupPreparedInvocation = {},
  known: PortableSourceFileHashes = new Map()
): Promise<string> {
  assertPortableSetupNotAborted(signal);
  const hash = createHash("sha256");
  hash.update(`portable-agent-setup-source-content-v${PORTABLE_AGENT_SETUP_VERSION}${COPIED}\0`);
  const seen = new Set<string>();
  await walkPortableAgentSetupSources(roots, signal, async (entry) => {
    if (entry.kind === "dir") {
      hash.update(`dir\0${entry.logicalPath}\0`);
    } else if (entry.kind === "file") {
      const { stats } = entry;
      const stamp = `${stats.size}:${stats.mtimeMs}:${stats.ctimeMs}:${stats.ino}`;
      let kept = known.get(entry.sourcePath);
      if (kept?.stamp !== stamp) {
        kept = { stamp, hash: await hashFileContent(entry.sourcePath, signal) };
        known.set(entry.sourcePath, kept);
      }
      seen.add(entry.sourcePath);
      hash.update(`file\0${entry.logicalPath}\0${stats.mode & 0o111}\0${kept.hash}\0`);
    } else {
      hash.update(`${entry.kind}\0${entry.logicalPath}\0`);
    }
  });
  for (const sourcePath of known.keys()) if (!seen.has(sourcePath)) known.delete(sourcePath);
  hash.update(`invocation\0${JSON.stringify(preparedInvocation)}\0`);
  return hash.digest("hex");
}

async function hashFileContent(sourcePath: string, signal?: AbortSignal): Promise<string> {
  const hash = createHash("sha256");
  try {
    for await (const chunk of createReadStream(sourcePath, signal ? { signal } : {})) hash.update(chunk as Buffer);
  } catch (error) {
    if (signal?.aborted) throw error;
    // Gone or unreadable since its stat: the next look sees its stat move.
    return `unreadable:${(error as NodeJS.ErrnoException).code ?? "error"}`;
  }
  return hash.digest("hex");
}

async function walkPortableAgentSetupSources(
  roots: PortableAgentSetupRoots,
  signal: AbortSignal | undefined,
  visit: (entry: PortableSourceEntry) => void | Promise<void>
): Promise<void> {
  const directories = [
    { source: path.join(roots.codexHomeDir, "skills"), logical: "codex/skills" },
    { source: path.join(roots.agentsHomeDir, "skills"), logical: "agents/skills" },
    { source: path.join(roots.claudeConfigDir, "skills"), logical: "claude/skills" },
    { source: path.join(roots.geminiConfigDir, "skills"), logical: "gemini/skills" },
    { source: path.join(roots.codexHomeDir, "rules"), logical: "codex/rules" },
    { source: path.join(roots.claudeConfigDir, "rules"), logical: "claude/rules" }
  ];
  const files = [
    { source: path.join(roots.codexHomeDir, "AGENTS.md"), logical: "codex/AGENTS.md" },
    { source: path.join(roots.claudeConfigDir, "CLAUDE.md"), logical: "claude/CLAUDE.md" }
  ];
  for (const entry of directories) await walkPortableSourceEntry(entry.source, entry.logical, visit, new Set(), true, signal);
  for (const entry of files) await walkPortableSourceEntry(entry.source, entry.logical, visit, new Set(), false, signal);
}

async function walkPortableSourceEntry(
  sourcePath: string,
  logicalPath: string,
  visit: (entry: PortableSourceEntry) => void | Promise<void>,
  activeDirectories: Set<string>,
  rootEntries: boolean,
  signal?: AbortSignal
): Promise<void> {
  assertPortableSetupNotAborted(signal);
  const sourceLstat = await lstat(sourcePath).catch(() => undefined);
  if (!sourceLstat) {
    await visit({ kind: "missing", logicalPath });
    return;
  }
  if (sourceLstat.isSymbolicLink()) {
    const resolved = await realpath(sourcePath).catch(() => undefined);
    if (!resolved) {
      await visit({ kind: "broken-link", logicalPath });
      return;
    }
    await walkPortableSourceEntry(resolved, logicalPath, visit, activeDirectories, rootEntries, signal);
    return;
  }
  if (sourceLstat.isDirectory()) {
    const resolved = await realpath(sourcePath).catch(() => path.resolve(sourcePath));
    if (activeDirectories.has(resolved)) {
      await visit({ kind: "cycle", logicalPath });
      return;
    }
    activeDirectories.add(resolved);
    await visit({ kind: "dir", logicalPath, stats: sourceLstat });
    const entries = await readdir(sourcePath, { withFileTypes: true }).catch(() => []);
    entries.sort((left, right) => left.name.localeCompare(right.name));
    for (const entry of entries) {
      assertPortableSetupNotAborted(signal);
      const excluded = rootEntries
        ? isExcludedPortableRootName(entry.name)
        : isExcludedPortableNestedName(entry.name);
      if (!excluded) {
        await walkPortableSourceEntry(path.join(sourcePath, entry.name), `${logicalPath}/${entry.name}`, visit, activeDirectories, false, signal);
      }
    }
    activeDirectories.delete(resolved);
    return;
  }
  if (sourceLstat.isFile()) {
    await visit({ kind: "file", logicalPath, stats: sourceLstat, sourcePath });
  }
}

async function hashPortableEntry(
  root: string,
  relativePath: string,
  hash: ReturnType<typeof createHash>,
  signal?: AbortSignal
): Promise<void> {
  assertPortableSetupNotAborted(signal);
  const absolutePath = relativePath ? path.join(root, relativePath) : root;
  const entryStats = await lstat(absolutePath);
  if (entryStats.isDirectory()) {
    if (relativePath) {
      hash.update(`dir\0${relativePath}\0`);
    }
    const entries = await readdir(absolutePath, { withFileTypes: true });
    entries.sort((left, right) => left.name.localeCompare(right.name));
    for (const entry of entries) {
      await hashPortableEntry(
        root,
        relativePath ? `${relativePath}/${entry.name}` : entry.name,
        hash,
        signal
      );
    }
    return;
  }
  if (!entryStats.isFile()) {
    return;
  }
  hash.update(`file\0${relativePath}\0${entryStats.mode & 0o111}\0`);
  hash.update(await readFile(absolutePath, { signal }));
  hash.update("\0");
}
