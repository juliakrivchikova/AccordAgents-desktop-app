import { createHash } from "node:crypto";
import { copyFile, link, lstat, mkdir, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { agentSetupVariantItems, type MachineSharingItem } from "../../../shared/machineSharing";
import type { PortableAgentSetupManifest, PortableAgentSetupManifestLink } from "../remoteAgentSetup/types";

/** Which choice item a place in the bundle belongs to. */
function itemOf(source: string): MachineSharingItem | undefined {
  if (source === "claude/CLAUDE.md") return "claudeMd";
  if (source === "codex/AGENTS.md") return "agentsMd";
  if (/^(codex|agents|claude|gemini)\/skills\//.test(source)) return "skills";
  if (/^(codex|claude)\/rules\//.test(source)) return "rules";
  return undefined;
}

/**
 * The bundle for machines whose owner left some of it out (shared/
 * machineSharing.ts): the full bundle without the places of those items,
 * written next to it (its files linked, not copied) with a manifest of what
 * is left. Its fingerprint is the full bundle's and the variant's, so it is
 * new whenever either is, and a machine's program, which activates whatever
 * bundle its settings name and removes the links of the one before, takes
 * it with no change of its own.
 */
export async function writeAgentSetupVariant(fullRoot: string, full: PortableAgentSetupManifest, variant: string, target: string,
  signal?: AbortSignal): Promise<PortableAgentSetupManifest> {
  const off = new Set(agentSetupVariantItems(variant));
  const kept = (source: string): boolean => { const item = itemOf(source); return !item || !off.has(item); };
  const links: PortableAgentSetupManifestLink[] = full.links.filter((entry) => kept(entry.source));
  const dropped = [...new Set(full.links.filter((entry) => !kept(entry.source)).map((entry) => entry.source))];
  const budget = { fileCount: 0, totalBytes: 0 };
  await mkdir(target, { recursive: true, mode: 0o700 });
  await copyTree(fullRoot, target, "", dropped, budget, signal);
  const manifest: PortableAgentSetupManifest = {
    ...full,
    fingerprint: createHash("sha256").update(`accordagents-agent-setup-variant-v1\0${full.fingerprint}\0${variant}`).digest("hex"),
    fileCount: budget.fileCount,
    totalBytes: budget.totalBytes,
    links
  };
  await writeFile(path.join(target, "manifest.json"), `${JSON.stringify(manifest)}\n`, { mode: 0o600 });
  return manifest;
}

async function copyTree(from: string, to: string, relative: string, dropped: readonly string[], budget: { fileCount: number; totalBytes: number },
  signal?: AbortSignal): Promise<void> {
  for (const name of (await readdir(relative ? path.join(from, relative) : from)).sort()) {
    signal?.throwIfAborted();
    const entry = relative ? `${relative}/${name}` : name;
    if (entry === "manifest.json" || dropped.some((source) => entry === source || entry.startsWith(`${source}/`))) continue;
    const source = path.join(from, ...entry.split("/"));
    const destination = path.join(to, ...entry.split("/"));
    const stats = await lstat(source);
    if (stats.isDirectory()) {
      await mkdir(destination, { recursive: true, mode: 0o700 });
      await copyTree(from, to, entry, dropped, budget, signal);
    } else if (stats.isFile()) {
      // The same volume (the variant sits next to the bundle): a link, so a
      // large setup is not written twice.
      await link(source, destination).catch(() => copyFile(source, destination));
      budget.fileCount += 1;
      budget.totalBytes += stats.size;
    }
  }
}
