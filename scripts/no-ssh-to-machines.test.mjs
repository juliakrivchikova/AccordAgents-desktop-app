/**
 * Nothing reaches a machine over SSH any more (agreement «единый механизм
 * обслуживания машин через сервер», 2.10): every machine joins its owner's
 * server and is kept through it. What may still start ssh, rsync, scp or
 * ssh-keygen is listed below with why; anything else that does fails here,
 * before it reaches a machine.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

const repoRoot = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");

const ALLOWED = new Map([
  // Installing and updating the User's server itself: it cannot keep itself through itself (agreement, 1).
  ["src/main/services/hubInstaller.ts", "the server's own installer"],
  // The one-time move of a machine set up over SSH (2.9), until the release that deletes it.
  ["src/main/services/machineInstaller/sshTransport.ts", "the one-time move (2.9)"],
  ["src/main/services/cloudRunAws/access/sshExec.ts", "the one-time move's cleanup of this computer's key (2.9)"],
  // A copy inside one machine (its open root onto its own encrypted disk, agreement on disk encryption §5): no other device is reached.
  ["src/machine/diskEncryption.ts", "a local copy on the machine itself"],
  // `ssh -G` prints this computer's own ssh config (which host a git remote's alias means) and connects nowhere.
  ["src/main/services/github/pullRequests.ts", "reads the local ssh config for a git remote's alias"]
]);

const TOOLS = "ssh|rsync|scp|sftp|ssh-keygen";
// The program a call starts: its first argument names the tool, or falls back to it (`worker.sshPath || "ssh"`).
const SPAWN = new RegExp(`\\b(?:runCommand|spawn|spawnSync|execFile|execFileSync|run)\\s*\\(\\s*([^,()]*)`, "g");
const TOOL_LITERAL = new RegExp(`["'\`](?:${TOOLS})["'\`]`);
const FALLBACK = new RegExp(`\\|\\|\\s*["'\`](?:${TOOLS})["'\`]`);

function sources(dir) {
  const out = [];
  for (const entry of fs.readdirSync(path.join(repoRoot, dir), { withFileTypes: true })) {
    const relative = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== "node_modules" && entry.name !== "test") out.push(...sources(relative));
    } else if (/\.(ts|tsx|mjs|cjs)$/.test(entry.name) && !/\.test(-helpers)?\.(ts|tsx|mjs)$/.test(entry.name)) {
      out.push(relative);
    }
  }
  return out;
}

test("nothing but the server's installer and the one-time move starts ssh, rsync, scp or ssh-keygen", () => {
  const offenders = [];
  for (const file of ["src/main", "src/machine", "src/shared", "src/preload", "src/hub"].flatMap(sources)) {
    if (ALLOWED.has(file)) continue;
    const text = fs.readFileSync(path.join(repoRoot, file), "utf8");
    for (const match of text.matchAll(SPAWN)) {
      if (TOOL_LITERAL.test(match[1])) offenders.push(`${file}:${text.slice(0, match.index).split("\n").length} ${match[0].trim()}`);
    }
    for (const [index, line] of text.split("\n").entries()) {
      if (FALLBACK.test(line)) offenders.push(`${file}:${index + 1} ${line.trim()}`);
    }
  }
  assert.deepEqual(offenders, [], `These start an SSH tool toward a machine:\n${offenders.join("\n")}`);
});

test("every file allowed to start an SSH tool still exists and still does", () => {
  for (const [file, why] of ALLOWED) {
    const text = fs.readFileSync(path.join(repoRoot, file), "utf8");
    assert.ok([...text.matchAll(SPAWN)].some((match) => TOOL_LITERAL.test(match[1])), `${file} (${why}) no longer starts one: take it off the list.`);
  }
});
