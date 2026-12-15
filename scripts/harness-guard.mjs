#!/usr/bin/env node
// Repo-local agent harness for Antigravity, Claude Code, and Codex:
// 1. Re-injects AGENTS.md hard stops and previously loaded skills after
//    context compaction and emits writing-time reminders for risky subsystems.
// 2. Blocks agent `git push --no-verify`, blocks chained commit+push bypasses,
//    and enforces `review:manifest --committed-only --check-status --strict`
//    before `gh pr create` or pushes to shared branches (`beta`, `main`).
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  checkStatusReceipt,
  defaultStatusPath,
  generateReviewManifest,
  isTestFile,
  resolveDefaultBase
} from "./review-manifest.mjs";

const RENDERER_UI_RE = /^(?:src\/renderer\/|src\/components\/)/;
const PARITY_RUNTIME_RE =
  /^(?:src\/main\/services\/(?:(?:cliAgents|chat)[/.]|cloudRun|machine)|src\/hub\/|src\/machine\/|src\/mobile\/|forge\.config\.|scripts\/(?:build-|packaged-))/;
const SHARED_BRANCHES = new Set(["beta", "main"]);
const GIT_GLOBAL_VALUE_OPTS = new Set(["-C", "-c", "--git-dir", "--work-tree", "--namespace", "--super-prefix", "--config-env"]);
const GIT_PUSH_VALUE_OPTS = new Set(["--repo", "--receive-pack", "--exec", "--push-option", "-o"]);
const READ_TOOL_RE = /^(?:read_file|view_file|Read)$/i;
const EXEC_TOOL_RE = /^(?:run_command|Bash|exec_command|shell|shell_command)$/i;

function tryGit(cwd, args) {
  const res = spawnSync("git", args, { cwd, encoding: "utf8" });
  return res.status === 0 ? res.stdout.trim() : null;
}

/** Reads the `## Hard stops` bullet list directly from AGENTS.md (one owner). */
export function readHardStops(repoRoot) {
  const agentsPath = repoRoot ? path.join(repoRoot, "AGENTS.md") : "";
  if (!agentsPath || !fs.existsSync(agentsPath)) return [];
  const lines = fs.readFileSync(agentsPath, "utf8").split(/\r?\n/);
  const start = lines.findIndex((line) => /^##\s+Hard stops\b/i.test(line));
  if (start < 0) return [];
  const bullets = [];
  for (let i = start + 1; i < lines.length; i += 1) {
    if (/^##\s+/.test(lines[i])) break;
    if (/^\s*-\s+/.test(lines[i])) bullets.push(lines[i].trim());
  }
  return bullets;
}

export function collectRepoChanges(cwd) {
  const root = tryGit(cwd, ["rev-parse", "--show-toplevel"]);
  if (!root) return null;
  const base = resolveDefaultBase(root);
  const mergeBase = tryGit(root, ["merge-base", base, "HEAD"]) ?? base;
  const fileSet = new Set();
  const tracked = tryGit(root, ["diff", "--name-only", mergeBase]);
  if (tracked) {
    for (const file of tracked.split("\n").filter(Boolean)) fileSet.add(file.replace(/\\/g, "/"));
  }
  const untracked = tryGit(root, ["ls-files", "--others", "--exclude-standard"]);
  if (untracked) {
    for (const file of untracked.split("\n").filter(Boolean)) fileSet.add(file.replace(/\\/g, "/"));
  }
  const files = [...fileSet].sort();
  return { root, base, files, ...classifyRepoFiles(files) };
}

export function classifyRepoFiles(files) {
  const testFiles = files.filter((file) => isTestFile(file));
  const rendererFiles = files.filter((file) => RENDERER_UI_RE.test(file));
  const parityFiles = files.filter((file) => PARITY_RUNTIME_RE.test(file));
  const buckets = [];
  if (testFiles.length > 0) buckets.push("tests_modified");
  if (rendererFiles.length > 0) buckets.push("renderer_ui");
  if (parityFiles.length > 0) buckets.push("parity_runtime");
  return { testFiles, rendererFiles, parityFiles, buckets };
}

function extractSkillNamesFromText(text, out) {
  if (typeof text !== "string") return;
  for (const match of text.matchAll(/skills\/([a-zA-Z0-9._-]+)\/SKILL\.md/g)) {
    out.add(match[1]);
  }
}

function collectSkillsFromToolCall(name, input, out) {
  if (!name || !input) return;
  const args = typeof input === "string"
    ? (() => { try { return JSON.parse(input); } catch { return { command: input }; } })()
    : input;
  if (!args || typeof args !== "object") return;
  if (/^Skill$/i.test(name) && typeof args.skill === "string" && args.skill.trim()) {
    out.add(args.skill.trim().replace(/^\/+/, ""));
    return;
  }
  if (READ_TOOL_RE.test(name)) {
    for (const key of ["path", "Path", "file_path", "AbsolutePath"]) extractSkillNamesFromText(args[key], out);
    return;
  }
  if (EXEC_TOOL_RE.test(name)) {
    for (const key of ["cmd", "command", "CommandLine"]) extractSkillNamesFromText(args[key], out);
  }
}

function walkToolCalls(node, out) {
  if (!node || typeof node !== "object") return;
  if (Array.isArray(node)) {
    for (const item of node) walkToolCalls(item, out);
    return;
  }
  if (node.type === "tool_use" && typeof node.name === "string") {
    collectSkillsFromToolCall(node.name, node.input, out);
  } else if (node.type === "function_call" && typeof node.name === "string") {
    collectSkillsFromToolCall(node.name, node.arguments, out);
  } else if (node.type === "custom_tool_call") {
    extractSkillNamesFromText(typeof node.input === "string" ? node.input : JSON.stringify(node.input ?? ""), out);
  } else if (typeof node.toolName === "string" && node.args) {
    collectSkillsFromToolCall(node.toolName, node.args, out);
  }
  if (Array.isArray(node.tool_calls)) {
    for (const call of node.tool_calls) {
      if (call && typeof call === "object" && typeof call.name === "string") {
        collectSkillsFromToolCall(call.name, call.args ?? call.input ?? call.arguments, out);
      }
    }
  }
  // Antigravity transcript step shapes (`viewFile`, `readFile`, `runCommand`).
  if (node.viewFile) collectSkillsFromToolCall("view_file", node.viewFile, out);
  if (node.readFile) collectSkillsFromToolCall("read_file", node.readFile, out);
  if (node.runCommand) collectSkillsFromToolCall("run_command", node.runCommand, out);
  for (const key of ["message", "content", "payload", "toolCall", "metadata", "step"]) {
    if (node[key] && typeof node[key] === "object") walkToolCalls(node[key], out);
  }
}

export function inspectTranscript(transcriptPath) {
  if (!transcriptPath || !fs.existsSync(transcriptPath)) {
    return { checkpoints: 0, loadedSkills: [] };
  }
  const text = fs.readFileSync(transcriptPath, "utf8");
  const checkpoints = (text.match(/"type"\s*:\s*"CHECKPOINT"/g) ?? []).length;
  const skills = new Set();
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed[0] !== "{") continue;
    if (!/(?:SKILL\.md|"Skill"|tool_use|function_call|custom_tool_call|tool_calls|viewFile|readFile|runCommand|toolName)/i.test(trimmed)) continue;
    try {
      walkToolCalls(JSON.parse(trimmed), skills);
    } catch {
      // Ignore malformed JSONL lines.
    }
  }
  return { checkpoints, loadedSkills: [...skills].sort() };
}

export function buildHarnessMessage({ compacted, loadedSkills, changes, newBuckets }) {
  const lines = [];
  if (compacted) {
    lines.push("[accordagents-harness: post-compaction re-inject]");
    if (loadedSkills.length > 0) {
      lines.push(`Skills loaded before compaction: ${loadedSkills.join(", ")} (re-read before running their gates or procedures).`);
    }
    const stops = readHardStops(changes?.root);
    if (stops.length > 0) lines.push(...stops);
  } else if (newBuckets.length > 0) {
    lines.push("[accordagents-harness: active repo reminders]");
  } else {
    return "";
  }
  const active = compacted ? (changes?.buckets ?? []) : newBuckets;
  if (active.includes("tests_modified") && changes?.testFiles?.length) {
    lines.push(`[tests_modified] Touched tests (${changes.testFiles.slice(0, 6).join(", ")}): never weaken or delete pre-existing guard assertions without User confirmation.`);
  }
  if (active.includes("renderer_ui") && changes?.rendererFiles?.length) {
    lines.push("[renderer_ui] Check src/components/ui/AGENTS.md, renderer-ui-code skill, valid ui-* tokens, make lint-colors, make lint-lines (<=400 lines), and make lint-unused.");
  }
  if (active.includes("parity_runtime") && changes?.parityFiles?.length) {
    lines.push("[parity_runtime] Check docs/parity-requirements.md (cloud == local, participant == dedicated CLI), scripts/line-ratchets.json, and implement-change skill.");
  }
  return lines.join("\n");
}

/** Finds the first unquoted heredoc operator `<<` (not `<<<`) on one line while
 *  advancing the multi-line quote/substitution stack across lines. */
function findHeredocStart(line, stack) {
  let found = null;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    const top = stack.at(-1);
    if (top === "'") { if (ch === "'") stack.pop(); continue; }
    if (top === '"') {
      if (ch === "\\" && i + 1 < line.length) { i += 1; continue; }
      if (ch === '"') { stack.pop(); continue; }
      if (ch === "$" && line[i + 1] === "(") { stack.push("$("); i += 1; continue; }
      if (ch === "`") { stack.push("`"); continue; }
      continue;
    }
    if (ch === "#" && (i === 0 || /[\s;&|(]/.test(line[i - 1]))) break;
    if (ch === "\\" && i + 1 < line.length) { i += 1; continue; }
    if (ch === "'" || ch === '"') { stack.push(ch); continue; }
    if (ch === "$" && line[i + 1] === "(") { stack.push("$("); i += 1; continue; }
    if (ch === ")" && top === "$(") { stack.pop(); continue; }
    if (ch === "`") { if (top === "`") stack.pop(); else stack.push("`"); continue; }
    if (!found && ch === "<" && line[i + 1] === "<" && line[i - 1] !== "<" && line[i + 2] !== "<") {
      const m = line.slice(i).match(/^<<(-?)\s*(?:'([^']+)'|"([^"]+)"|\\?([A-Za-z_][A-Za-z0-9_.-]*))/);
      if (m) {
        found = { index: i, len: m[0].length, stripTabs: m[1] === "-", end: m[2] || m[3] || m[4] };
        i += m[0].length - 1;
      }
    }
  }
  return found;
}

/** Removes closed heredoc bodies line-by-line so apostrophes or shell words
 *  inside real heredocs never swallow or forge subsequent commands. */
function stripHeredocs(command) {
  const lines = command.split(/\r?\n/);
  const out = [];
  const stack = [];
  let pendingEnd = null;
  let stripTabs = false;
  for (let idx = 0; idx < lines.length; idx += 1) {
    const line = lines[idx];
    if (pendingEnd !== null) {
      const candidate = stripTabs ? line.replace(/^\t+/, "") : line;
      if (candidate.trimEnd() === pendingEnd) pendingEnd = null;
      continue;
    }
    const start = findHeredocStart(line, stack);
    if (start) {
      const closes = lines.slice(idx + 1).some((l) => (start.stripTabs ? l.replace(/^\t+/, "") : l).trimEnd() === start.end);
      if (closes) {
        stripTabs = start.stripTabs;
        pendingEnd = start.end;
        out.push(line.slice(0, start.index) + line.slice(start.index + start.len));
        continue;
      }
    }
    out.push(line);
  }
  return out.join("\n");
}

/** Splits a shell command into logical segments, respecting quotes, escapes,
 *  heredocs, `#` comments, redirects (`2>&1`, `&>`), and line continuations. */
function splitShellSegments(command) {
  const joined = stripHeredocs(command).replace(/\\\r?\n/g, " ");
  const segments = [];
  let current = "";
  let quote = null;
  const flush = () => {
    const trimmed = current.trim();
    if (trimmed) segments.push(trimmed);
    current = "";
  };
  for (let i = 0; i < joined.length; i += 1) {
    const ch = joined[i];
    if (quote) {
      current += ch;
      if (ch === "\\" && quote === '"' && i + 1 < joined.length) {
        current += joined[i + 1];
        i += 1;
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === "#" && (i === 0 || /[\s;&|(\n\r]/.test(joined[i - 1]))) {
      while (i < joined.length && joined[i] !== "\n") i += 1;
      flush();
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      current += ch;
      continue;
    }
    if (ch === "\\" && i + 1 < joined.length) {
      current += ch + joined[i + 1];
      i += 1;
      continue;
    }
    if (ch === "\n" || ch === "\r" || ch === ";" || ch === "(" || ch === ")") {
      flush();
      continue;
    }
    if ((ch === "&" || ch === "|") && joined[i + 1] === ch) {
      flush();
      i += 1;
      continue;
    }
    if (ch === "&" && (joined[i - 1] === ">" || joined[i - 1] === "<" || joined[i + 1] === ">")) {
      current += ch;
      continue;
    }
    if (ch === "|" || ch === "&") {
      flush();
      continue;
    }
    current += ch;
  }
  flush();
  return segments;
}

/** Tokenizes one shell segment into argv tokens (keeping track of whether a
 *  token contained unexpanded shell syntax like `$VAR` or `$(...)`). */
function tokenizeSegment(segment) {
  const tokens = [];
  let buf = "";
  let hasToken = false;
  let dynamic = false;
  let quote = null;
  const push = () => {
    if (hasToken) tokens.push({ value: buf, dynamic });
    buf = "";
    hasToken = false;
    dynamic = false;
  };
  for (let i = 0; i < segment.length; i += 1) {
    const ch = segment[i];
    if (quote) {
      if (quote === '"' && ch === "\\" && i + 1 < segment.length) {
        buf += segment[i + 1];
        i += 1;
      } else if (ch === quote) {
        quote = null;
      } else {
        if (quote === '"' && (ch === "$" || ch === "`")) dynamic = true;
        buf += ch;
      }
      continue;
    }
    if (/\s/.test(ch)) {
      push();
      continue;
    }
    if (ch === "'" || ch === '"') {
      hasToken = true;
      quote = ch;
      continue;
    }
    if (ch === "\\" && i + 1 < segment.length) {
      hasToken = true;
      buf += segment[i + 1];
      i += 1;
      continue;
    }
    if (ch === "&" && segment[i + 1] === ">") {
      if (hasToken) push();
      hasToken = true;
      buf += ch;
      continue;
    }
    if (ch === ">" || ch === "<") {
      if (hasToken && !/^(?:\d+|&)?[<>]?$/.test(buf)) push();
      hasToken = true;
      buf += ch;
      continue;
    }
    hasToken = true;
    if (ch === "$" || ch === "`") dynamic = true;
    buf += ch;
  }
  push();
  return tokens;
}

function stripEnvPrefixes(tokens) {
  let i = 0;
  while (i < tokens.length) {
    const val = tokens[i].value;
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(val)) { i += 1; continue; }
    if (val === "env") { i += 1; continue; }
    break;
  }
  return tokens.slice(i);
}

const STANDALONE_REDIRECT_RE = /^(?:\d*|&)?(?:>>?|<<?|<>)$/;
const INLINE_REDIRECT_RE = /^(?:\d*|&)?(?:>>?|<<?|<>)(?:&\d+|&-|\S+)$/;

function stripRedirects(tokens) {
  const out = [];
  for (let i = 0; i < tokens.length; i += 1) {
    const v = tokens[i].value;
    if (STANDALONE_REDIRECT_RE.test(v)) { i += 1; continue; }
    if (INLINE_REDIRECT_RE.test(v)) continue;
    out.push(tokens[i]);
  }
  return out;
}

function skipGitGlobalOpts(tokens) {
  let i = 1;
  const gitCArgs = [];
  while (i < tokens.length) {
    const t = tokens[i];
    if (!t.value.startsWith("-")) break;
    if (GIT_GLOBAL_VALUE_OPTS.has(t.value)) {
      const next = tokens[i + 1];
      if (t.value === "-C" && next) gitCArgs.push(next);
      i += 2;
      continue;
    }
    if (t.value.startsWith("-C") && t.value.length > 2) {
      gitCArgs.push({ value: t.value.slice(2), dynamic: t.dynamic });
    }
    i += 1;
  }
  return { subIndex: i, gitCArgs };
}

const GIT_CHECKOUT_CREATE_OPTS = new Set(["-b", "-B", "-c", "-C", "--create", "--force-create", "--orphan"]);
const GIT_CHECKOUT_VALUE_OPTS = new Set(["--conflict", "--pathspec-from-file", "-U", "--unified"]);
const GIT_CHECKOUT_PATH_OPTS = new Set(["--ours", "--theirs", "-p", "--patch"]);

function parseGitCheckoutBranch(rawTokens) {
  const tokens = stripRedirects(rawTokens);
  const { subIndex, gitCArgs } = skipGitGlobalOpts(tokens);
  const sub = tokens[subIndex]?.value;
  if (sub !== "checkout" && sub !== "switch") return null;
  let created = null;
  let track = false;
  let hasPathspecSep = false;
  let pathMode = false;
  const positionals = [];
  for (let j = subIndex + 1; j < tokens.length; j += 1) {
    const t = tokens[j];
    const v = t.value;
    if (v === "--") { hasPathspecSep = true; break; }
    if (GIT_CHECKOUT_CREATE_OPTS.has(v)) { created = tokens[j + 1] ?? null; j += 1; continue; }
    if (v.startsWith("--create=") || v.startsWith("--force-create=")) {
      created = { value: v.slice(v.indexOf("=") + 1), dynamic: t.dynamic };
      continue;
    }
    if (v === "-t" || v === "--track" || v.startsWith("--track=")) { track = true; continue; }
    if (GIT_CHECKOUT_PATH_OPTS.has(v)) { pathMode = true; continue; }
    if (GIT_CHECKOUT_VALUE_OPTS.has(v)) { j += 1; continue; }
    if (v.startsWith("-") && v !== "-") continue;
    positionals.push(t);
  }
  if (created) return { gitCArgs, branch: { value: stripRefsHeads(created.value), dynamic: created.dynamic, needsBranchCheck: false } };
  if (hasPathspecSep || positionals.length === 0) return null;
  if (sub === "checkout" && (pathMode || positionals.length !== 1)) return null;
  const target = positionals[0];
  let name = stripRefsHeads(target.value);
  if (track && !target.dynamic) name = name.replace(/^[^/]+\//, "");
  return { gitCArgs, branch: { value: name, dynamic: target.dynamic, needsBranchCheck: sub === "checkout" } };
}

function parseGitPushSegment(rawTokens) {
  const tokens = stripRedirects(rawTokens);
  const { subIndex: i, gitCArgs } = skipGitGlobalOpts(tokens);
  if (tokens[i]?.value !== "push") return null;
  let noVerify = false;
  let dryRun = false;
  let deleteFlag = false;
  let allOrMirror = false;
  let hasRepoOpt = false;
  const positionals = [];
  let afterDoubleDash = false;
  for (let j = i + 1; j < tokens.length; j += 1) {
    const t = tokens[j];
    const v = t.value;
    if (!afterDoubleDash && v === "--") { afterDoubleDash = true; continue; }
    if (!afterDoubleDash && v.startsWith("-")) {
      if (v === "--no-verify") noVerify = true;
      else if (v === "--dry-run" || v === "-n") dryRun = true;
      else if (v === "--delete" || v === "-d") deleteFlag = true;
      else if (v === "--all" || v === "--mirror") allOrMirror = true;
      else if (v === "--repo" || v.startsWith("--repo=")) { hasRepoOpt = true; if (v === "--repo") j += 1; }
      else if (GIT_PUSH_VALUE_OPTS.has(v)) j += 1;
      continue;
    }
    positionals.push(t);
  }
  const refspecs = hasRepoOpt ? positionals : positionals.slice(1);
  const deletionOnly = deleteFlag || (refspecs.length > 0 && refspecs.every((r) => !r.dynamic && r.value.startsWith(":")));
  return { kind: "git-push", noVerify, dryRun, deletionOnly, allOrMirror, refspecs, gitCArgs };
}

function parseGhPrCreateSegment(tokens) {
  if (tokens[0]?.value !== "gh") return null;
  let i = 1;
  while (i < tokens.length && tokens[i].value.startsWith("-")) i += 1;
  if (tokens[i]?.value === "pr" && tokens[i + 1]?.value === "create") {
    return { kind: "pr-create", noVerify: false, dryRun: false, deletionOnly: false, refspecs: [], gitCArgs: [] };
  }
  return null;
}

function parseCdTarget(rawTokens) {
  const tokens = stripRedirects(rawTokens);
  let i = 1;
  while (i < tokens.length && tokens[i].value.startsWith("-") && tokens[i].value !== "-") {
    const v = tokens[i].value;
    i += 1;
    if (v === "--") break;
  }
  return tokens[i] ?? { value: "~", dynamic: false };
}

export function parsePushOrPrCommand(command) {
  if (!command || typeof command !== "string") return null;
  const segments = splitShellSegments(command).map((seg) => stripEnvPrefixes(tokenizeSegment(seg))).filter((t) => t.length > 0);
  if (segments.length === 0) return null;
  const cdChain = [];
  let hasOtherWork = false;
  const branchSwitches = [];
  const actions = [];
  for (const tokens of segments) {
    const cmd = tokens[0].value;
    if (cmd === "cd") {
      cdChain.push({ ...parseCdTarget(tokens), isCd: true });
      continue;
    }
    const push = cmd === "git" ? parseGitPushSegment(tokens) : null;
    const pr = cmd === "gh" ? parseGhPrCreateSegment(tokens) : null;
    const action = push || pr;
    if (action) {
      actions.push({ ...action, targetDirs: [...cdChain, ...action.gitCArgs], precededByOther: hasOtherWork, branchSwitches: [...branchSwitches] });
    } else {
      const checkout = cmd === "git" ? parseGitCheckoutBranch(tokens) : null;
      if (checkout) branchSwitches.push({ ...checkout.branch, targetDirs: [...cdChain, ...checkout.gitCArgs] });
      hasOtherWork = true;
    }
  }
  if (actions.length === 0) return null;
  return { actions };
}

function resolveTargetDir(baseCwd, dirSteps) {
  let cur = baseCwd;
  let prev = null;
  for (const step of dirSteps ?? []) {
    if (!step) continue;
    if (step.dynamic) return { ok: false, error: `Cannot resolve dynamic target directory "${step.value}".` };
    let next;
    if (step.isCd && step.value === "-") {
      if (!prev) return { ok: false, error: 'Cannot resolve "cd -" without a prior cd in the same command.' };
      next = prev;
    } else {
      let raw = step.value;
      if (raw === "~") raw = os.homedir();
      else if (raw.startsWith("~/") || raw.startsWith("~\\")) raw = path.join(os.homedir(), raw.slice(2));
      next = path.resolve(cur, raw);
    }
    if (!fs.existsSync(next)) return { ok: false, error: `Target directory does not exist: ${step.value}` };
    if (step.isCd) prev = cur;
    cur = next;
  }
  return { ok: true, dir: cur };
}

function stripRefsHeads(ref) {
  return ref.replace(/^\+/, "").replace(/^refs\/heads\//, "");
}

function isExistingBranch(repoRoot, name) {
  if (!name || name === "-" || name.startsWith("-")) return name === "-";
  if (tryGit(repoRoot, ["rev-parse", "--verify", "--quiet", `refs/heads/${name}`])) return true;
  if (tryGit(repoRoot, ["rev-parse", "--verify", "--quiet", `refs/remotes/origin/${name}`])) return true;
  if (!/[*?[\]]/.test(name) && tryGit(repoRoot, ["for-each-ref", "--count=1", `refs/remotes/*/${name}`])) return true;
  return false;
}

const DYNAMIC_PREV_BRANCH = Symbol("dynamic-prev-branch");

function resolveSwitchedBranch(baseCwd, repoRoot, branchSwitches) {
  let current = tryGit(repoRoot, ["rev-parse", "--abbrev-ref", "HEAD"]) ?? "";
  let prev = undefined;
  let switched = false;
  let dynamic = null;
  for (const sw of branchSwitches ?? []) {
    const swDir = resolveTargetDir(baseCwd, sw.targetDirs);
    if (!swDir.ok) {
      dynamic = { value: sw.value, dynamic: true };
      continue;
    }
    if (tryGit(swDir.dir, ["rev-parse", "--show-toplevel"]) !== repoRoot) continue;
    if (sw.dynamic) {
      dynamic = { value: sw.value, dynamic: true };
      continue;
    }
    if (sw.needsBranchCheck && !isExistingBranch(repoRoot, sw.value)) continue;
    if (sw.value === "-") {
      if (dynamic || prev === DYNAMIC_PREV_BRANCH) {
        dynamic = { value: "-", dynamic: true };
        continue;
      }
      const next = prev === undefined ? (tryGit(repoRoot, ["rev-parse", "--abbrev-ref", "@{-1}"]) ?? "") : prev;
      prev = current;
      current = next;
      switched = true;
      continue;
    }
    prev = dynamic ? DYNAMIC_PREV_BRANCH : current;
    current = sw.value;
    dynamic = null;
    switched = true;
  }
  if (dynamic) return dynamic;
  return switched ? { value: current, dynamic: false } : null;
}

function resolvePushTargets(repoRoot, refspecs, switchedBranch = null) {
  const headBranch = switchedBranch || (tryGit(repoRoot, ["rev-parse", "--abbrev-ref", "HEAD"]) ?? "");
  if (refspecs.length === 0) {
    if (switchedBranch) return [{ source: "HEAD", dest: switchedBranch, dynamic: false }];
    const upstream = tryGit(repoRoot, ["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{upstream}"]);
    const dest = upstream ? upstream.replace(/^[^/]+\//, "") : headBranch;
    return [{ source: "HEAD", dest, dynamic: false }];
  }
  return refspecs.map((spec) => {
    const clean = spec.value.replace(/^\+/, "");
    const colon = clean.indexOf(":");
    if (colon < 0) {
      const dest = clean === "HEAD" ? headBranch : stripRefsHeads(clean);
      return { source: clean, dest, dynamic: spec.dynamic };
    }
    const source = clean.slice(0, colon) || "HEAD";
    const rawDest = clean.slice(colon + 1);
    return { source, dest: rawDest ? stripRefsHeads(rawDest) : "", dynamic: spec.dynamic };
  });
}

export function evaluatePushGate(baseCwd, command) {
  const parsed = parsePushOrPrCommand(command);
  if (!parsed) return { allowed: true, reasons: [] };

  for (const action of parsed.actions) {
    if (action.noVerify) {
      return { allowed: false, action, reasons: ["Agents cannot bypass git hooks with --no-verify."] };
    }
  }

  for (const action of parsed.actions) {
    if (action.kind === "git-push" && (action.dryRun || action.deletionOnly)) continue;

    const dirRes = resolveTargetDir(baseCwd, action.targetDirs);
    if (!dirRes.ok) {
      return {
        allowed: false,
        action,
        reasons: [dirRes.error, "Run the push or PR command as a standalone command from the repository root."]
      };
    }
    const repoRoot = tryGit(dirRes.dir, ["rev-parse", "--show-toplevel"]);
    if (!repoRoot || !fs.existsSync(path.join(repoRoot, "scripts", "review-manifest.mjs"))) {
      continue;
    }

    let targets = [];
    if (action.kind === "git-push") {
      const dynamicSpec = action.refspecs.find((r) => r.dynamic);
      if (dynamicSpec) {
        return {
          allowed: false,
          action,
          reasons: [`Cannot verify dynamic refspec "${dynamicSpec.value}"; write the branch name literally.`]
        };
      }
      const usesHeadDest = action.refspecs.length === 0 || action.refspecs.some((r) => r.value.replace(/^\+/, "") === "HEAD");
      const switchedBranch = resolveSwitchedBranch(baseCwd, repoRoot, action.branchSwitches);
      if (switchedBranch?.dynamic && usesHeadDest) {
        return {
          allowed: false,
          action,
          reasons: [`Cannot verify push after dynamic branch switch "${switchedBranch.value}"; run git push as its own standalone command.`]
        };
      }
      targets = resolvePushTargets(repoRoot, action.refspecs, switchedBranch?.value ?? null);
      const hitsShared = action.allOrMirror || targets.some((t) => SHARED_BRANCHES.has(t.dest));
      if (!hitsShared) continue;
    }

    if (action.precededByOther) {
      return {
        allowed: false,
        action,
        reasons: [`Run \`${action.kind === "pr-create" ? "gh pr create" : "git push"}\` as its own standalone command (not preceded by commit/merge/other commands) so the review receipt is verified against the final committed HEAD.`]
      };
    }

    if (action.kind === "git-push") {
      const headSha = tryGit(repoRoot, ["rev-parse", "HEAD"]);
      for (const target of targets) {
        if (!SHARED_BRANCHES.has(target.dest) || !target.source || target.source === "HEAD") continue;
        const srcSha = tryGit(repoRoot, ["rev-parse", `${target.source}^{commit}`]);
        if (srcSha && headSha && srcSha !== headSha) {
          return {
            allowed: false,
            action,
            reasons: [`Ref "${target.source}" (${srcSha.slice(0, 12)}) differs from checked-out HEAD (${headSha.slice(0, 12)}). Checkout the ref to verify its review receipt before pushing to ${target.dest}.`]
          };
        }
      }
    }

    const statusPath = defaultStatusPath(repoRoot);
    const base = resolveDefaultBase(repoRoot);
    let manifest;
    try {
      manifest = generateReviewManifest(repoRoot, { base, committedOnly: true, statusPath });
    } catch (error) {
      return {
        allowed: false,
        action,
        reasons: [`Could not compute review manifest (${error instanceof Error ? error.message : String(error)}).`]
      };
    }
    if (manifest.summary.totalFiles === 0) continue;

    let check;
    try {
      check = checkStatusReceipt(statusPath, manifest, true);
    } catch (error) {
      check = { ok: false, errors: [`Review status receipt is unreadable (${error instanceof Error ? error.message : String(error)}): ${statusPath}`] };
    }
    if (!check.ok) {
      return {
        allowed: false,
        action,
        reasons: [
          ...check.errors,
          `After verifying committed HEAD ${manifest.headSha.slice(0, 12)}, run: npm run review:manifest -- --base ${base} --committed-only --write-status && npm run review:manifest -- --base ${base} --committed-only --check-status --strict`
        ]
      };
    }
  }
  return { allowed: true, reasons: [] };
}

function readState(stateFile) {
  try {
    return fs.existsSync(stateFile) ? JSON.parse(fs.readFileSync(stateFile, "utf8")) : {};
  } catch {
    return {};
  }
}

function writeState(stateFile, state) {
  try {
    fs.mkdirSync(path.dirname(stateFile), { recursive: true });
    fs.writeFileSync(stateFile, `${JSON.stringify(state)}\n`, "utf8");
  } catch {
    // Non-fatal: reminder deduplication degrades to stateless.
  }
}

function readStdinJson() {
  try {
    const raw = fs.readFileSync(0, "utf8").trim();
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

function sanitizeId(raw) {
  return String(raw || "default").replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 64);
}

function handleAgyPreInvocation() {
  const input = readStdinJson();
  const isTurnStart = (input.invocationNum ?? 0) === 0;
  const cwd = input.cwd || input.workspacePaths?.[0] || process.cwd();
  const stateFile = path.join(os.tmpdir(), `accordagents-harness-agy-${sanitizeId(input.conversationId)}.json`);
  const state = readState(stateFile);

  let checkpoints = state.checkpoints || 0;
  let loadedSkills = [];
  let transcriptSize = state.transcriptSize || 0;
  let transcriptMtimeMs = state.transcriptMtimeMs || 0;
  let transcriptChanged = false;
  if (input.transcriptPath && fs.existsSync(input.transcriptPath)) {
    const stat = fs.statSync(input.transcriptPath);
    if (stat.size !== transcriptSize || stat.mtimeMs !== transcriptMtimeMs) {
      const inspected = inspectTranscript(input.transcriptPath);
      checkpoints = inspected.checkpoints;
      loadedSkills = inspected.loadedSkills;
      transcriptSize = stat.size;
      transcriptMtimeMs = stat.mtimeMs;
      transcriptChanged = true;
    }
  }
  const compacted = checkpoints > (state.checkpoints || 0);
  if (!compacted && !isTurnStart) {
    if (transcriptChanged) writeState(stateFile, { ...state, checkpoints, transcriptSize, transcriptMtimeMs });
    process.stdout.write("{}\n");
    return;
  }
  const changes = collectRepoChanges(cwd);
  const activeBuckets = changes?.buckets ?? [];
  const prevBuckets = compacted ? [] : (state.injectedBuckets || []);
  const newBuckets = isTurnStart || compacted ? activeBuckets.filter((bucket) => !prevBuckets.includes(bucket)) : [];
  const msg = buildHarnessMessage({ compacted, loadedSkills, changes, newBuckets });
  writeState(stateFile, { checkpoints, transcriptSize, transcriptMtimeMs, injectedBuckets: activeBuckets });
  process.stdout.write(msg ? `${JSON.stringify({ injectSteps: [{ systemMessage: { systemMessage: msg } }] })}\n` : "{}\n");
}

function handleAgyPreTool() {
  const input = readStdinJson();
  const cmd = input.toolCall?.args?.CommandLine || "";
  const cwd = input.cwd || input.workspacePaths?.[0] || process.cwd();
  const gate = evaluatePushGate(cwd, cmd);
  if (gate.allowed) {
    process.stdout.write(`${JSON.stringify({ decision: "allow" })}\n`);
    return;
  }
  process.stdout.write(`${JSON.stringify({ decision: "deny", reason: `[accordagents-harness] Blocked ${gate.action?.kind ?? "command"}:\n- ${gate.reasons.join("\n- ")}` })}\n`);
}

function handleClaudeCompact() {
  const input = readStdinJson();
  const cwd = input.cwd || process.cwd();
  const { loadedSkills } = inspectTranscript(input.transcript_path);
  const changes = collectRepoChanges(cwd);
  const stateFile = path.join(os.tmpdir(), `accordagents-harness-cli-${sanitizeId(input.session_id)}.json`);
  writeState(stateFile, { checkpoints: 1, injectedBuckets: changes?.buckets ?? [] });
  const msg = buildHarnessMessage({ compacted: true, loadedSkills, changes, newBuckets: changes?.buckets ?? [] });
  process.stdout.write(`${JSON.stringify({ hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: msg } })}\n`);
}

function handleClaudePrompt() {
  const input = readStdinJson();
  const cwd = input.cwd || process.cwd();
  const stateFile = path.join(os.tmpdir(), `accordagents-harness-cli-${sanitizeId(input.session_id)}.json`);
  const state = readState(stateFile);
  const changes = collectRepoChanges(cwd);
  const activeBuckets = changes?.buckets ?? [];
  const newBuckets = activeBuckets.filter((bucket) => !(state.injectedBuckets || []).includes(bucket));
  writeState(stateFile, { checkpoints: state.checkpoints || 0, injectedBuckets: activeBuckets });
  const msg = buildHarnessMessage({ compacted: false, loadedSkills: [], changes, newBuckets });
  process.stdout.write(msg ? `${JSON.stringify({ hookSpecificOutput: { hookEventName: "UserPromptSubmit", additionalContext: msg } })}\n` : "{}\n");
}

function handleClaudePreTool() {
  const input = readStdinJson();
  const cmd = input.tool_input?.command || input.tool_input?.cmd || "";
  const cwd = input.cwd || process.cwd();
  const gate = evaluatePushGate(cwd, cmd);
  if (gate.allowed) {
    process.stdout.write("{}\n");
    return;
  }
  process.stdout.write(`${JSON.stringify({
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
      permissionDecisionReason: `[accordagents-harness] Blocked ${gate.action?.kind ?? "command"}:\n- ${gate.reasons.join("\n- ")}`
    }
  })}\n`);
}

function runAsScript() {
  try {
    return fs.realpathSync(process.argv[1] ?? "") === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (runAsScript()) {
  switch (process.argv[2]) {
    case "agy-preinvocation": handleAgyPreInvocation(); break;
    case "agy-pretool": handleAgyPreTool(); break;
    case "claude-compact": handleClaudeCompact(); break;
    case "claude-prompt": handleClaudePrompt(); break;
    case "claude-pretool": handleClaudePreTool(); break;
    default:
      console.error("Usage: node scripts/harness-guard.mjs <agy-preinvocation|agy-pretool|claude-compact|claude-prompt|claude-pretool>");
      process.exit(1);
  }
}
