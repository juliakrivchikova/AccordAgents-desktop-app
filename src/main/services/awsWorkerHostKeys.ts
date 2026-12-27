import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";

/**
 * The SSH host keys this app pinned for the AWS instances an earlier version
 * set up over SSH, in its own known-hosts file, under the name every
 * connection to such an instance uses (`accordagents-<instanceId>`). Nothing
 * pins a new one any more: the lines stay only until the instance's one-time
 * move to the User's server (agreement «единый механизм…», 2.9) and its
 * cleanup.
 */
export function workerKnownHostsPath(keyDir: string): string {
  return path.join(keyDir, "known_hosts");
}

const ALIAS = /^accordagents-i-[0-9a-f]{8,32}$/;

/** Whether a connection name is one this app gives the AWS machines it makes. */
export function isAwsMachineAlias(alias: string): boolean {
  return ALIAS.test(alias);
}

/** The machine is no longer reached over SSH (2.9): what this app pinned of
 *  its host key goes. Lines of other machines stay. */
export async function forgetWorkerHostKey(keyDir: string, alias: string): Promise<void> {
  if (!ALIAS.test(alias)) throw new Error(`Not a machine's connection name: ${alias}`);
  const file = workerKnownHostsPath(keyDir);
  const text = await readFile(file, "utf8").catch(() => undefined);
  if (text === undefined) return;
  const lines = text.split("\n").filter((line) => line.trim());
  const kept = lines.filter((line) => line.split(" ")[0] !== alias);
  if (kept.length === lines.length) return;
  await writeFile(file, kept.length ? `${kept.join("\n")}\n` : "", { mode: 0o600 });
}
