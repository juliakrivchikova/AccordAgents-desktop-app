import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, readdir } from "node:fs/promises";
import path from "node:path";
import { HUB_MACHINE_SETTINGS_MAX_BODIES } from "../../../shared/hubOps";
import { AGENT_SETUP_PIECE_BYTES } from "../../../shared/machineAgentSetup";
import type { TarEntry } from "../tarArchive";
import type { PortableAgentSetupManifest } from "../remoteAgentSetup/types";

/** A unit as the computer packs it: what it holds, by bundle path. */
export interface AgentSetupUnitPlan {
  hash: string;
  roots: string[];
  entries: TarEntry[];
  /** File bytes it holds (the archive is a little longer). */
  contentBytes: number;
}

/** A unit holding more than this is cut by its folders, so a change inside a
 *  large skill (its own dependencies, say) sends only the folder it is in. */
const SPLIT_BYTES = 64 * 1024 * 1024;
/** Inside a unit being cut, what holds less than this goes together. */
const OWN_UNIT_BYTES = 4 * 1024 * 1024;

type Group = { roots: string[]; entries: TarEntry[] };

/**
 * The bundle cut into units: each place a CLI is pointed at (a skill folder,
 * a rule, CLAUDE.md, AGENTS.md: the manifest's link sources) is one, and the
 * rest (the folders around them, the invocation, the manifest) one more. A
 * large one is cut further by its folders. A bundle that would need more
 * pieces than the server keeps for a machine is cut less, or goes whole.
 */
export async function agentSetupUnits(bundleRoot: string, manifest: PortableAgentSetupManifest, signal?: AbortSignal): Promise<AgentSetupUnitPlan[]> {
  const sources = new Set(manifest.links.map((link) => link.source));
  const walked = await walk(bundleRoot, signal);
  const byRoot = new Map<string, TarEntry[]>();
  const rest: TarEntry[] = [];
  for (const entry of walked) {
    const parts = entry.path.split("/");
    const root = parts.map((_, index) => parts.slice(0, index + 1).join("/")).find((prefix) => sources.has(prefix));
    if (!root) { rest.push(entry); continue; }
    const list = byRoot.get(root);
    if (list) list.push(entry); else byRoot.set(root, [entry]);
  }
  const restGroup: Group = { roots: rest.filter((entry) => entry.kind === "file").map((entry) => entry.path), entries: rest };
  const whole: Group[] = [...[...byRoot].map(([root, entries]) => ({ roots: [root], entries })), restGroup];
  const cut: Group[] = [...whole.slice(0, -1).flatMap((group) => cutLarge(group.roots[0]!, group.entries)), restGroup];
  const final = [cut, whole].find((groups) => piecesOf(groups) <= HUB_MACHINE_SETTINGS_MAX_BODIES / 2)
    ?? [{ roots: walked.filter((entry) => entry.kind === "file").map((entry) => entry.path), entries: walked }];
  const plans: AgentSetupUnitPlan[] = [];
  for (const group of final) {
    if (group.entries.length === 0) continue;
    plans.push({ ...group, hash: await unitHash(bundleRoot, group.entries, signal), contentBytes: fileBytes(group.entries) });
  }
  return plans;
}

function piecesOf(groups: Group[]): number {
  return groups.reduce((total, group) => total + Math.max(1, Math.ceil(fileBytes(group.entries) / AGENT_SETUP_PIECE_BYTES)), 0);
}

/** A folder too large for one unit as units by its entries: a large entry
 *  cut further, the small ones together with the folder itself. */
function cutLarge(root: string, entries: TarEntry[]): Group[] {
  const top = entries.find((entry) => entry.path === root);
  if (fileBytes(entries) <= SPLIT_BYTES || top?.kind !== "directory") return [{ roots: [root], entries }];
  const byChild = new Map<string, TarEntry[]>();
  for (const entry of entries) {
    if (entry === top) continue;
    const child = `${root}/${entry.path.slice(root.length + 1).split("/")[0]}`;
    const list = byChild.get(child);
    if (list) list.push(entry); else byChild.set(child, [entry]);
  }
  const small: Group = { roots: [], entries: [top] };
  const groups: Group[] = [];
  for (const [child, list] of byChild) {
    if (fileBytes(list) >= OWN_UNIT_BYTES) groups.push(...cutLarge(child, list));
    else { small.roots.push(child); small.entries.push(...list); }
  }
  return [...groups, small];
}

function fileBytes(entries: TarEntry[]): number {
  return entries.reduce((total, entry) => total + (entry.kind === "file" ? entry.size : 0), 0);
}

/** Every folder and file under the bundle, parents first, by "/" paths. */
async function walk(root: string, signal?: AbortSignal, relative = ""): Promise<TarEntry[]> {
  const out: TarEntry[] = [];
  const names = (await readdir(relative ? path.join(root, relative) : root)).sort();
  for (const name of names) {
    signal?.throwIfAborted();
    const entryPath = relative ? `${relative}/${name}` : name;
    const stats = await lstat(path.join(root, entryPath));
    if (stats.isDirectory()) {
      out.push({ kind: "directory", path: entryPath, mode: 0o700, mtimeMs: stats.mtimeMs });
      out.push(...await walk(root, signal, entryPath));
    } else if (stats.isFile()) {
      out.push({ kind: "file", path: entryPath, mode: stats.mode & 0o111 ? 0o700 : 0o600, mtimeMs: stats.mtimeMs, size: stats.size });
    }
  }
  return out;
}

/** What a unit holds, as one hash: paths, kinds, the executable bit and the
 *  bytes (not times: the same skill copied again is the same unit). */
async function unitHash(root: string, entries: TarEntry[], signal?: AbortSignal): Promise<string> {
  const hash = createHash("sha256");
  hash.update("agent-setup-unit-v1\0");
  for (const entry of entries) {
    signal?.throwIfAborted();
    hash.update(`${entry.kind}\0${entry.path}\0${entry.mode & 0o111 ? "x" : "-"}\0`);
    if (entry.kind !== "file") continue;
    hash.update(`${entry.size}\0`);
    for await (const chunk of createReadStream(path.join(root, ...entry.path.split("/")), signal ? { signal } : {})) hash.update(chunk as Buffer);
  }
  return hash.digest("hex");
}
