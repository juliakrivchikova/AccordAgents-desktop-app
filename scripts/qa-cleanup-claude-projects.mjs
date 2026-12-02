#!/usr/bin/env node
// Removes the Claude Code session folders that QA turns leave in
// ~/.claude/projects (one per folder a member ran in), so test runs do not
// pile up in the User's own Claude data (2026-12-02: about 200 folders,
// 366 MB). A folder is chosen by the working folder its transcripts record,
// never by its name alone, and only when that folder is a temporary one:
//
//   node scripts/qa-cleanup-claude-projects.mjs --root /private/tmp/aa-my-qa
//       the folders of turns that ran inside this QA root (run it when the
//       QA is done; the root may still exist)
//   node scripts/qa-cleanup-claude-projects.mjs --orphans
//       the folders of turns whose temporary working folder is gone
//
// It only lists what it would remove; add --yes to remove. A QA profile the
// User still works in (for example /private/tmp/accordagents-beta-preview)
// still exists, so --orphans never touches it, and --root touches only the
// roots you name.
import { createReadStream } from "node:fs";
import { access, readdir, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";

const TEMP_ROOTS = [...new Set(["/private/tmp", "/tmp", "/private/var/folders", "/var/folders", os.tmpdir()].map((item) => path.resolve(item)))];

function isTemporary(folder) {
  const resolved = path.resolve(folder);
  return TEMP_ROOTS.some((root) => resolved === root || resolved.startsWith(`${root}${path.sep}`));
}

function inside(folder, root) {
  const a = path.resolve(folder);
  const b = path.resolve(root);
  const alias = (value) => value.replace(/^\/private(?=\/(tmp|var)\b)/, "");
  return [a, alias(a)].some((left) => [b, alias(b)].some((right) => left === right || left.startsWith(`${right}${path.sep}`)));
}

async function exists(file) {
  try {
    await access(file);
    return true;
  } catch {
    return false;
  }
}

/** The working folder the first transcript in it records. */
async function recordedCwd(folder) {
  const entries = await readdir(folder, { withFileTypes: true });
  for (const entry of entries.filter((item) => item.isFile() && item.name.endsWith(".jsonl"))) {
    const lines = readline.createInterface({ input: createReadStream(path.join(folder, entry.name), { encoding: "utf8" }), crlfDelay: Infinity });
    let read = 0;
    for await (const line of lines) {
      read += 1;
      const match = /"cwd":"((?:[^"\\]|\\.)*)"/.exec(line);
      if (match) {
        lines.close();
        return JSON.parse(`"${match[1]}"`);
      }
      if (read > 200) break;
    }
    lines.close();
  }
  return undefined;
}

async function main() {
  const args = process.argv.slice(2);
  const roots = [];
  for (let index = 0; index < args.length; index += 1) {
    if (args[index] === "--root" && args[index + 1]) roots.push(path.resolve(args[++index]));
  }
  const orphans = args.includes("--orphans");
  const remove = args.includes("--yes");
  if (!roots.length && !orphans) {
    console.error("Name what to clean: --root <QA folder> (repeatable) and/or --orphans; add --yes to remove.");
    process.exit(2);
  }
  const notTemporary = roots.filter((root) => !isTemporary(root));
  if (notTemporary.length) {
    console.error(`Only temporary folders can be QA roots: ${notTemporary.join(", ")}`);
    process.exit(2);
  }
  const projects = process.env.CLAUDE_CONFIG_DIR ? path.join(process.env.CLAUDE_CONFIG_DIR, "projects") : path.join(os.homedir(), ".claude", "projects");
  const chosen = [];
  const unknown = [];
  for (const entry of await readdir(projects, { withFileTypes: true })) {
    if (!entry.isDirectory() || !/^-(private-)?(tmp|var-folders)-/.test(entry.name)) continue;
    const folder = path.join(projects, entry.name);
    const cwd = await recordedCwd(folder).catch(() => undefined);
    if (!cwd) {
      unknown.push(entry.name);
      continue;
    }
    if (!isTemporary(cwd)) continue;
    if (roots.some((root) => inside(cwd, root)) || (orphans && !(await exists(cwd)))) chosen.push({ folder, cwd });
  }
  let bytes = 0;
  for (const item of chosen) {
    bytes += await du(item.folder);
    console.log(`${remove ? "removing" : "would remove"} ${path.basename(item.folder)}  (ran in ${item.cwd})`);
    if (remove) await rm(item.folder, { recursive: true, force: true });
  }
  console.log(`${chosen.length} folder(s), ${(bytes / 1024 / 1024).toFixed(1)} MB${remove ? " removed" : "; add --yes to remove them"}.`);
  if (unknown.length) console.log(`${unknown.length} temporary-looking folder(s) record no working folder and were left as they are.`);
}

async function du(folder) {
  let total = 0;
  for (const entry of await readdir(folder, { withFileTypes: true })) {
    const full = path.join(folder, entry.name);
    total += entry.isDirectory() ? await du(full) : (await stat(full)).size;
  }
  return total;
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
