import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { cpus, totalmem } from "node:os";
import type { MachineSystemSummary } from "../shared/machineMaintenance";

let known: MachineSystemSummary | undefined;

/**
 * What the machine is, for its page on its owner's computer (mockups H3,
 * D5: «Ubuntu 24.04 · 6 cores · 32 GB RAM · 200 GB disk»). Read once: the
 * disk grows only with a restart of the machine. The disk is the whole one
 * the root file system is on (under its encryption), as whoever hosts it
 * set its size.
 */
export function machineSystemSummary(): MachineSystemSummary {
  if (known) return known;
  known = { os: osName(), cores: cpus().length, memoryBytes: totalmem(), ...diskSize() };
  return known;
}

function osName(): string {
  try {
    const release = readFileSync("/etc/os-release", "utf8");
    const field = (name: string) => release.match(new RegExp(`^${name}="?([^"\\n]*)"?$`, "m"))?.[1];
    const name = field("NAME");
    const version = field("VERSION_ID");
    if (name) return version ? `${name} ${version}` : name;
  } catch {
    // Not Linux, or no release file: the platform's own name.
  }
  return process.platform === "darwin" ? "macOS" : "Linux";
}

function diskSize(): { diskBytes?: number } {
  try {
    const source = execFileSync("findmnt", ["-n", "-o", "SOURCE", "/"], { encoding: "utf8", timeout: 5_000 }).trim();
    const lines = execFileSync("lsblk", ["-b", "-n", "-s", "-o", "SIZE,TYPE", source], { encoding: "utf8", timeout: 5_000 }).trim().split("\n");
    const disk = lines.map((line) => line.trim().split(/\s+/)).find(([, type]) => type === "disk");
    const bytes = Number(disk?.[0]);
    return Number.isFinite(bytes) && bytes > 0 ? { diskBytes: bytes } : {};
  } catch {
    return {};
  }
}
