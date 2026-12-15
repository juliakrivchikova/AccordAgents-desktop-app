#!/usr/bin/env node
// Generates a complete review manifest, <=400-line subsystem diff chunks,
// guard-test assertion diff, ui-* token check, per-doc decision hits, and
// SHA-bound review status receipts stored under .git by default.
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isTestFile } from "./check-line-ratchets.mjs";

export { isTestFile };

const DEFAULT_MAX_CHUNK_LINES = 400;
const DEFAULT_STATUS_FILENAME = "accordagents-review-status.json";
const RISKY_CSS_CLASS_RE = /\.(?:xterm|cm|is|has)-[a-z0-9_-]+/gi;
const UI_UTILITY_RE =
  /\b(bg|text|border(?:-[tblrxy])?|ring(?:-offset)?|outline|divide|fill|stroke|accent|caret|decoration|from|via|to|placeholder|rounded(?:-[tblr]{1,2})?|shadow|ease)-ui-([a-z0-9-]+)(?:\/(?:\d+|\[[^\]]+\]))?\b/g;

const DOC_DECISION_RE = /\b202\d-\d{2}-\d{2}\b|\bthe User\b|approved exception|standing decision|User personally|User agreed|User chose|User set|never by an engineer/i;
const GENERIC_KEYWORDS = new Set([
  "index", "test", "tests", "spec", "types", "type", "util", "utils", "main", "renderer",
  "shared", "component", "components", "service", "services", "chat", "conversation",
  "script", "scripts", "docs", "review", "manifest", "style", "styles", "panel", "panels",
  "view", "state", "props", "hook", "hooks", "data", "helper", "helpers", "common",
  "config", "client", "server", "process", "agent", "agents", "runs", "model", "models",
  "file", "files", "line", "lines", "list", "item", "items", "card", "button", "dialog",
  "check", "build", "skill", "skills", "rules", "default", "defaults", "mode", "modes",
  "status", "summary", "session", "sessions", "member", "members", "participant", "participants",
  "change", "through", "right", "tool", "tools", "turn", "report", "full", "fold", "cuts",
  "desktop", "readme", "json", "package", "implement", "requests", "access", "contracts"
]);

function git(repoRoot, args, options = {}) {
  return execFileSync("git", args, {
    cwd: repoRoot,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    ...options
  });
}

function tryGit(repoRoot, args) {
  try {
    return git(repoRoot, args, { stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return undefined;
  }
}

export function resolveDefaultBase(repoRoot) {
  for (const candidate of ["origin/beta", "beta", "origin/main", "main"]) {
    if (tryGit(repoRoot, ["rev-parse", "--verify", "--quiet", candidate])) return candidate;
  }
  return "HEAD~1";
}

export function defaultStatusPath(repoRoot) {
  const gitPath = tryGit(repoRoot, ["rev-parse", "--git-path", DEFAULT_STATUS_FILENAME]);
  return gitPath ? path.resolve(repoRoot, gitPath) : path.join(repoRoot, ".git", DEFAULT_STATUS_FILENAME);
}

function readSubsystemPrefixes(repoRoot) {
  const ratchetsPath = path.join(repoRoot, "scripts", "line-ratchets.json");
  if (!fs.existsSync(ratchetsPath)) return [];
  try {
    const parsed = JSON.parse(fs.readFileSync(ratchetsPath, "utf8"));
    return Object.keys(parsed.subsystems ?? {}).sort((a, b) => b.length - a.length);
  } catch {
    return [];
  }
}

export function subsystemForFile(filePath, prefixes) {
  const normalized = filePath.replace(/\\/g, "/");
  for (const prefix of prefixes) {
    if (normalized === prefix || normalized.startsWith(`${prefix}/`) || normalized.startsWith(`${prefix}.`)) {
      return prefix;
    }
  }
  const parts = normalized.split("/");
  if (parts[0] === ".agents" && parts[1] === "skills") return ".agents/skills";
  if (parts[0] === ".claude" && parts[1] === "skills") return ".claude/skills";
  return parts.length > 1 ? parts[0] : "root";
}

/** Parses `@theme inline { ... }` from app-theme.css into allowed ui-* utility
 *  tokens and marks surface/border `--color-ui-*` variables. */
export function parseUiThemeTokens(themeCss) {
  const colorTokens = new Map();
  const textTokens = new Set();
  const radiusTokens = new Set();
  const shadowTokens = new Set();
  const easeTokens = new Set();
  const start = themeCss.indexOf("@theme inline");
  if (start < 0) return { colorTokens, textTokens, radiusTokens, shadowTokens, easeTokens };
  const openBrace = themeCss.indexOf("{", start);
  if (openBrace < 0) return { colorTokens, textTokens, radiusTokens, shadowTokens, easeTokens };
  let depth = 0;
  let end = -1;
  for (let i = openBrace; i < themeCss.length; i += 1) {
    if (themeCss[i] === "{") depth += 1;
    else if (themeCss[i] === "}") {
      depth -= 1;
      if (depth === 0) { end = i; break; }
    }
  }
  const block = end > openBrace ? themeCss.slice(openBrace + 1, end) : "";
  const declRe = /--(color|text|radius|shadow|ease)-ui-([a-z0-9-]+)\s*:\s*([^;]+);/g;
  for (const match of block.matchAll(declRe)) {
    const [, group, rawName, rawValue] = match;
    if (rawName.includes("--")) continue;
    const value = rawValue.trim();
    if (group === "color") colorTokens.set(rawName, value);
    else if (group === "text") textTokens.add(rawName);
    else if (group === "radius") radiusTokens.add(rawName);
    else if (group === "shadow") shadowTokens.add(rawName);
    else if (group === "ease") easeTokens.add(rawName);
  }
  return { colorTokens, textTokens, radiusTokens, shadowTokens, easeTokens };
}

/** Validates `*-ui-*` Tailwind utility classes added in renderer/component diffs. */
export function findInvalidUiTokensInDiff(filePath, diffText, themeTokens) {
  const normalized = filePath.replace(/\\/g, "/");
  if (!normalized.startsWith("src/renderer/") && !normalized.startsWith("src/components/")) return [];
  if (!/\.(?:tsx?|css)$/i.test(normalized)) return [];
  if (normalized === "src/renderer/styles/app-theme.css") return [];
  const findings = [];
  let lineNo = 0;
  for (const line of diffText.split("\n")) {
    const hunk = line.match(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
    if (hunk) { lineNo = Number(hunk[1]); continue; }
    if (line.startsWith("+++") || line.startsWith("---")) continue;
    if (line.startsWith("+")) {
      const text = line.slice(1);
      for (const match of text.matchAll(UI_UTILITY_RE)) {
        const [full, prefix, name] = match;
        const issue = validateUiUtility(prefix, name, themeTokens);
        if (issue) findings.push({ file: normalized, line: lineNo, token: full, reason: issue });
      }
      lineNo += 1;
    } else if (!line.startsWith("-")) {
      lineNo += 1;
    }
  }
  return findings;
}

function validateUiUtility(prefix, name, themeTokens) {
  if (prefix.startsWith("rounded")) {
    return themeTokens.radiusTokens.has(name) ? undefined : `no --radius-ui-${name} in @theme inline`;
  }
  if (prefix === "shadow") {
    return themeTokens.shadowTokens.has(name) ? undefined : `no --shadow-ui-${name} in @theme inline`;
  }
  if (prefix === "ease") {
    return themeTokens.easeTokens.has(name) ? undefined : `no --ease-ui-${name} in @theme inline`;
  }
  if (prefix === "text") {
    if (themeTokens.textTokens.has(name)) return undefined;
    const mapped = themeTokens.colorTokens.get(name);
    if (!mapped) return `no --color-ui-${name} or --text-ui-${name} in @theme inline`;
    // `text-ui-bg` is a legitimate inverse foreground on filled controls (e.g. checkbox.tsx).
    if (name === "bg") return undefined;
    if (/var\(--ui-(?:bg-|border|overlay|row-)|--ui-[a-z0-9-]+-bg\b/.test(mapped)) {
      return `--color-ui-${name} maps to surface/border variable ${mapped}, not a text color`;
    }
    return undefined;
  }
  return themeTokens.colorTokens.has(name) ? undefined : `no --color-ui-${name} in @theme inline`;
}

export function findRiskyCssDeletionsInDiff(filePath, diffText) {
  const normalized = filePath.replace(/\\/g, "/");
  if (!normalized.endsWith(".css")) return [];
  const addedClasses = new Set();
  const lines = diffText.split("\n");
  for (const line of lines) {
    if (!line.startsWith("+") || line.startsWith("+++")) continue;
    for (const match of line.slice(1).matchAll(RISKY_CSS_CLASS_RE)) addedClasses.add(match[0].toLowerCase());
  }
  const findings = [];
  for (const line of lines) {
    if (!line.startsWith("-") || line.startsWith("---")) continue;
    const text = line.slice(1);
    const hits = [...new Set([...text.matchAll(RISKY_CSS_CLASS_RE)].map((m) => m[0]))]
      .filter((cls) => !addedClasses.has(cls.toLowerCase()));
    if (hits.length > 0) {
      findings.push({ file: normalized, classes: hits, line: text.trim().slice(0, 140) });
    }
  }
  return findings;
}

const TEST_DECL_RE = /^\s*(?:test|it)(?:\.(?:only|skip|todo))?\(\s*(["'`])((?:\\.|(?!\1).)+)\1/;
const ASSERT_RE = /\b(?:assert(?:\.[a-zA-Z]+)?|expect)\s*\(/;

function findEnclosingTestName(repoRoot, filePath, targetLine) {
  if (!repoRoot || !targetLine) return undefined;
  const full = path.join(repoRoot, filePath);
  if (!fs.existsSync(full)) return undefined;
  try {
    const lines = fs.readFileSync(full, "utf8").split("\n");
    for (let i = Math.min(targetLine - 1, lines.length - 1); i >= 0; i -= 1) {
      const decl = lines[i].match(TEST_DECL_RE);
      if (decl) return decl[2];
    }
  } catch {
    return undefined;
  }
  return undefined;
}

export function inspectModifiedTestDiff(filePath, status, diffText, repoRoot) {
  const removedTests = [];
  const addedTests = [];
  const removedAssertionLines = [];
  let removedAssertions = 0;
  let addedAssertions = 0;
  let currentTest;
  let newLineNo = 0;
  for (const line of diffText.split("\n")) {
    const hunk = line.match(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/);
    if (hunk) {
      newLineNo = Number(hunk[1]);
      const headerTest = hunk[2].match(TEST_DECL_RE);
      currentTest = headerTest ? headerTest[2] : findEnclosingTestName(repoRoot, filePath, newLineNo);
      continue;
    }
    if (line.startsWith("+++") || line.startsWith("---")) continue;
    const prefix = line[0];
    const body = line.slice(1);
    const decl = body.match(TEST_DECL_RE);
    if (prefix === "-") {
      if (decl) { removedTests.push(decl[2]); currentTest = decl[2]; }
      if (ASSERT_RE.test(body)) {
        removedAssertions += 1;
        removedAssertionLines.push({ test: currentTest ?? "(unknown test)", line: body.trim().slice(0, 140) });
      }
    } else if (prefix === "+") {
      if (decl) { addedTests.push(decl[2]); currentTest = decl[2]; }
      if (ASSERT_RE.test(body)) addedAssertions += 1;
      newLineNo += 1;
    } else {
      if (decl) currentTest = decl[2];
      newLineNo += 1;
    }
  }
  return { file: filePath, status, removedTests, addedTests, removedAssertions, addedAssertions, removedAssertionLines };
}

export function extractDomainKeywords(filePaths) {
  const keywords = new Set();
  for (const filePath of filePaths) {
    const clean = filePath.replace(/\\/g, "/").replace(/\.(?:test|spec)\.[cm]?[jt]sx?$/i, "").replace(/\.[^.]+$/, "");
    for (const segment of clean.split("/")) {
      const parts = segment
        .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
        .split(/[^A-Za-z0-9]+/)
        .map((part) => part.toLowerCase())
        .filter((part) => part.length >= 4 && !GENERIC_KEYWORDS.has(part));
      for (const part of parts) keywords.add(part);
    }
  }
  return [...keywords].sort();
}

export function findAffectedDocDecisions(repoRoot, filePaths, maxPerDoc = 4) {
  const docsDir = path.join(repoRoot, "docs");
  if (!fs.existsSync(docsDir)) return { hits: [], truncatedByFile: {} };
  const keywords = extractDomainKeywords(filePaths);
  const keywordMatchers = keywords.map((kw) => ({ kw, re: new RegExp(`\\b${kw.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i") }));
  const basenames = new Set(filePaths.map((file) => path.basename(file)).filter((name) => name.length >= 6 && name !== "SKILL.md" && name !== "package.json"));
  if (keywordMatchers.length === 0 && basenames.size === 0) return { hits: [], truncatedByFile: {} };

  const hits = [];
  const truncatedByFile = {};
  for (const fullPath of collectMarkdownFiles(docsDir)) {
    const rel = path.relative(repoRoot, fullPath).replace(/\\/g, "/");
    const lines = fs.readFileSync(fullPath, "utf8").split("\n");
    const docHits = [];
    for (let index = 0; index < lines.length; index += 1) {
      const line = lines[index];
      if (!DOC_DECISION_RE.test(line)) continue;
      const matched = [
        ...keywordMatchers.filter(({ re }) => re.test(line)).map(({ kw }) => kw),
        ...[...basenames].filter((name) => line.includes(name))
      ];
      if (matched.length === 0) continue;
      const uniqueMatched = [...new Set(matched)];
      docHits.push({
        file: rel,
        line: index + 1,
        matched: uniqueMatched.slice(0, 5),
        score: uniqueMatched.length,
        excerpt: line.trim().slice(0, 180)
      });
    }
    if (docHits.length === 0) continue;
    docHits.sort((a, b) => b.score - a.score || a.line - b.line);
    if (docHits.length > maxPerDoc) {
      truncatedByFile[rel] = docHits.length - maxPerDoc;
    }
    for (const { score: _score, ...hit } of docHits.slice(0, maxPerDoc)) hits.push(hit);
  }
  return { hits, truncatedByFile };
}

function collectMarkdownFiles(dir, result = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) collectMarkdownFiles(full, result);
    else if (entry.name.endsWith(".md")) result.push(full);
  }
  return result.sort();
}

function parseNameStatusZ(raw) {
  const tokens = raw.split("\0");
  const records = [];
  for (let i = 0; i < tokens.length; i += 1) {
    const statusToken = tokens[i];
    if (!statusToken) continue;
    const code = statusToken[0];
    if (code === "R" || code === "C") {
      const oldPath = tokens[i + 1];
      const newPath = tokens[i + 2];
      i += 2;
      if (newPath) records.push({ status: code, file: newPath, oldPath });
    } else {
      const file = tokens[i + 1];
      i += 1;
      if (file) records.push({ status: code, file });
    }
  }
  return records;
}

function parseNumstatZ(raw) {
  const map = new Map();
  const tokens = raw.split("\0");
  for (let i = 0; i < tokens.length; i += 1) {
    const entry = tokens[i];
    if (!entry) continue;
    const match = entry.match(/^(\d+|-)\t(\d+|-)\t(.*)$/);
    if (!match) continue;
    const added = match[1] === "-" ? 0 : Number(match[1]);
    const removed = match[2] === "-" ? 0 : Number(match[2]);
    const binary = match[1] === "-" && match[2] === "-";
    let file = match[3];
    if (!file) {
      file = tokens[i + 2] ?? "";
      i += 2;
    }
    if (file) map.set(file, { added, removed, binary });
  }
  return map;
}

function syntheticUntrackedDiff(repoRoot, filePath) {
  const full = path.join(repoRoot, filePath);
  const stat = fs.lstatSync(full);
  if (stat.isSymbolicLink()) {
    const target = fs.readlinkSync(full);
    return {
      diff: `diff --git a/${filePath} b/${filePath}\nnew file mode 120000\n--- /dev/null\n+++ b/${filePath}\n@@ -0,0 +1 @@\n+${target}\n`,
      added: 1,
      removed: 0,
      binary: false
    };
  }
  if (stat.isDirectory()) {
    return {
      diff: `diff --git a/${filePath} b/${filePath}\nnew directory (not read)\n`,
      added: 0,
      removed: 0,
      binary: false
    };
  }
  const buf = fs.readFileSync(full);
  if (buf.includes(0)) {
    const digest = crypto.createHash("sha256").update(buf).digest("hex");
    return {
      diff: `diff --git a/${filePath} b/${filePath}\nnew file mode 100644\nBinary files /dev/null and b/${filePath} differ (sha256:${digest})\n`,
      added: 0,
      removed: 0,
      binary: true
    };
  }
  const text = buf.toString("utf8");
  const lines = text.length === 0 ? [] : text.replace(/\n$/, "").split("\n");
  const body = lines.map((line) => `+${line}`).join("\n");
  const header = `diff --git a/${filePath} b/${filePath}\nnew file mode 100644\n--- /dev/null\n+++ b/${filePath}\n@@ -0,0 +1,${lines.length} @@\n`;
  return { diff: `${header}${body}${body ? "\n" : ""}`, added: lines.length, removed: 0, binary: false };
}

/** Splits an oversized single-file diff into parts strictly <= maxChunkLines,
 *  repeating the file header on each continuation part. */
function splitOversizedDiff(filePath, diffText, maxChunkLines) {
  const allLines = diffText.replace(/\n$/, "").split("\n");
  if (allLines.length <= maxChunkLines) return [{ file: filePath, diff: diffText, diffLines: allLines.length }];
  let headerEnd = 0;
  while (headerEnd < allLines.length && !allLines[headerEnd].startsWith("@@ ")) headerEnd += 1;
  const header = allLines.slice(0, Math.min(headerEnd, 6));
  const body = allLines.slice(header.length);
  const bodyBudget = Math.max(20, maxChunkLines - header.length - 1);
  const parts = [];
  for (let offset = 0; offset < body.length; offset += bodyBudget) {
    const slice = body.slice(offset, offset + bodyBudget);
    const partNo = parts.length + 1;
    const partLines = [...header, `# part ${partNo} of ${filePath}`, ...slice];
    parts.push({ file: filePath, diff: `${partLines.join("\n")}\n`, diffLines: partLines.length });
  }
  return parts;
}

export function buildChunks(entries, maxChunkLines) {
  const bySubsystem = new Map();
  for (const entry of entries) {
    const list = bySubsystem.get(entry.subsystem) ?? [];
    list.push(entry);
    bySubsystem.set(entry.subsystem, list);
  }
  const chunks = [];
  let index = 1;
  for (const subsystem of [...bySubsystem.keys()].sort()) {
    const group = bySubsystem.get(subsystem).sort((a, b) => a.file.localeCompare(b.file));
    const segments = group.flatMap((item) => splitOversizedDiff(item.file, item.diff, maxChunkLines));
    let current = null;
    const flush = () => {
      if (!current) return;
      const slug = subsystem.replace(/[^a-z0-9]+/gi, "-").replace(/^-|-$/g, "") || "root";
      chunks.push({
        id: `chunk-${String(index).padStart(2, "0")}-${slug}`,
        subsystem,
        lineCount: current.lineCount,
        files: [...new Set(current.files)],
        diff: current.diffs.join("\n")
      });
      index += 1;
      current = null;
    };
    for (const seg of segments) {
      if (current && current.lineCount + seg.diffLines > maxChunkLines) flush();
      if (!current) current = { lineCount: 0, files: [], diffs: [] };
      current.files.push(seg.file);
      current.diffs.push(seg.diff);
      current.lineCount += seg.diffLines;
      if (current.lineCount >= maxChunkLines) flush();
    }
    flush();
  }
  return chunks;
}

function isExcludedPath(filePath, excludedPrefixes) {
  if (!excludedPrefixes || excludedPrefixes.length === 0) return false;
  const normalized = filePath.replace(/\\/g, "/");
  return excludedPrefixes.some((raw) => {
    const prefix = raw.replace(/\\/g, "/").replace(/\/+$/, "");
    return normalized === prefix || normalized.startsWith(`${prefix}/`);
  });
}

function repoRelativeExclusion(repoRoot, maybePath) {
  if (!maybePath) return undefined;
  const rel = path.relative(path.resolve(repoRoot), path.resolve(maybePath)).replace(/\\/g, "/");
  return rel && !rel.startsWith("..") && !path.isAbsolute(rel) ? rel : undefined;
}

export function generateReviewManifest(repoRoot, options = {}) {
  const base = options.base ?? resolveDefaultBase(repoRoot);
  const committedOnly = options.committedOnly === true;
  const maxChunkLines = options.maxChunkLines ?? DEFAULT_MAX_CHUNK_LINES;
  const excludePrefixes = [
    ...(Array.isArray(options.exclude) ? options.exclude : []),
    ...[repoRelativeExclusion(repoRoot, options.statusPath)].filter(Boolean)
  ];
  const headSha = git(repoRoot, ["rev-parse", "HEAD"]).trim();
  const mergeBase = git(repoRoot, ["merge-base", base, "HEAD"]).trim();
  const rangeArgs = committedOnly ? [`${mergeBase}...HEAD`] : [mergeBase];

  const tracked = parseNameStatusZ(git(repoRoot, ["diff", "--name-status", "-z", "--no-ext-diff", ...rangeArgs]))
    .filter((record) => !isExcludedPath(record.file, excludePrefixes));
  const numstats = parseNumstatZ(git(repoRoot, ["diff", "--numstat", "-z", "--no-ext-diff", ...rangeArgs]));
  const untracked = committedOnly
    ? []
    : git(repoRoot, ["ls-files", "--others", "--exclude-standard", "-z"]).split("\0").filter((file) => Boolean(file) && !isExcludedPath(file, excludePrefixes));

  const prefixes = readSubsystemPrefixes(repoRoot);
  const themePath = path.join(repoRoot, "src", "renderer", "styles", "app-theme.css");
  const themeTokens = fs.existsSync(themePath)
    ? parseUiThemeTokens(fs.readFileSync(themePath, "utf8"))
    : parseUiThemeTokens("");

  const entries = [];
  const seen = new Set();
  for (const record of tracked) {
    seen.add(record.file);
    const diffArgs = committedOnly
      ? ["diff", "-U3", "--no-ext-diff", "--no-color", `${mergeBase}...HEAD`, "--", ...(record.oldPath ? [record.oldPath, record.file] : [record.file])]
      : ["diff", "-U3", "--no-ext-diff", "--no-color", mergeBase, "--", ...(record.oldPath ? [record.oldPath, record.file] : [record.file])];
    const diff = git(repoRoot, diffArgs);
    const stat = numstats.get(record.file) ?? { added: 0, removed: 0, binary: false };
    entries.push({
      file: record.file,
      status: record.status,
      ...(record.oldPath ? { oldPath: record.oldPath } : {}),
      added: stat.added,
      removed: stat.removed,
      binary: stat.binary,
      isTest: isTestFile(record.file),
      subsystem: subsystemForFile(record.file, prefixes),
      diff,
      diffLines: diff ? diff.replace(/\n$/, "").split("\n").length : 0
    });
  }
  for (const file of untracked) {
    if (seen.has(file)) continue;
    const synth = syntheticUntrackedDiff(repoRoot, file);
    entries.push({
      file,
      status: "?",
      added: synth.added,
      removed: synth.removed,
      binary: synth.binary,
      isTest: isTestFile(file),
      subsystem: subsystemForFile(file, prefixes),
      diff: synth.diff,
      diffLines: synth.diff ? synth.diff.replace(/\n$/, "").split("\n").length : 0
    });
  }
  entries.sort((a, b) => a.file.localeCompare(b.file));

  const chunks = buildChunks(entries, maxChunkLines);
  const chunksByFile = new Map();
  for (const chunk of chunks) {
    for (const file of chunk.files) {
      const list = chunksByFile.get(file) ?? [];
      list.push(chunk.id);
      chunksByFile.set(file, list);
    }
  }

  const hash = crypto.createHash("sha256");
  for (const entry of entries) {
    hash.update(`${entry.status}\0${entry.file}\0${entry.diff}\0`);
  }
  const treeFingerprint = hash.digest("hex");

  const modifiedPreExistingTests = entries
    .filter((entry) => entry.isTest && entry.status !== "A" && entry.status !== "?")
    .map((entry) => inspectModifiedTestDiff(entry.file, entry.status, entry.diff, repoRoot));
  const invalidUiTokens = entries.flatMap((entry) => findInvalidUiTokensInDiff(entry.file, entry.diff, themeTokens));
  const riskyCssDeletions = entries.flatMap((entry) => findRiskyCssDeletionsInDiff(entry.file, entry.diff));
  const { hits: docDecisions, truncatedByFile: docDecisionsTruncated } = findAffectedDocDecisions(repoRoot, entries.map((entry) => entry.file));

  const totalAdded = entries.reduce((sum, item) => sum + item.added, 0);
  const totalRemoved = entries.reduce((sum, item) => sum + item.removed, 0);
  const files = entries.map(({ diff: _diff, ...meta }) => ({ ...meta, chunks: chunksByFile.get(meta.file) ?? [] }));

  return {
    version: 1,
    base,
    mergeBase,
    headSha,
    committedOnly,
    ...(excludePrefixes.length > 0 ? { excludePrefixes } : {}),
    treeFingerprint,
    maxChunkLines,
    summary: {
      totalFiles: files.length,
      testFiles: files.filter((file) => file.isTest).length,
      totalAdded,
      totalRemoved,
      chunkCount: chunks.length
    },
    files,
    modifiedPreExistingTests,
    invalidUiTokens,
    riskyCssDeletions,
    docDecisions,
    docDecisionsTruncated,
    chunks: chunks.map(({ diff: _diff, ...meta }) => meta),
    chunkDiffs: Object.fromEntries(chunks.map((chunk) => [chunk.id, chunk.diff]))
  };
}

export function formatManifestMarkdown(manifest) {
  const lines = [
    "# Review Manifest",
    "",
    `- Base: \`${manifest.base}\` (merge-base \`${manifest.mergeBase.slice(0, 12)}\`)`,
    `- HEAD: \`${manifest.headSha}\``,
    `- Mode: ${manifest.committedOnly ? "committed only (merge-base...HEAD)" : "working tree + untracked"}`,
    ...(manifest.excludePrefixes?.length ? [`- Excluded prefixes: ${manifest.excludePrefixes.map((p) => `\`${p}\``).join(", ")}`] : []),
    `- Fingerprint: \`${manifest.treeFingerprint.slice(0, 16)}\``,
    `- Files listed: ${manifest.summary.totalFiles} (${manifest.summary.testFiles} tests), +${manifest.summary.totalAdded} / -${manifest.summary.totalRemoved}, ${manifest.summary.chunkCount} chunks (<= ${manifest.maxChunkLines} lines each)`,
    "",
    "## Files (tests included)",
    "",
    "| Status | File | + / - | Test | Chunks |",
    "| --- | --- | --- | --- | --- |"
  ];
  for (const file of manifest.files) {
    lines.push(`| ${file.status} | \`${file.file}\` | +${file.added} / -${file.removed} | ${file.isTest ? "yes" : "no"} | ${file.chunks.map((c) => `\`${c}\``).join(", ")} |`);
  }
  lines.push("", "## Modified or Deleted Pre-Existing Tests", "");
  if (manifest.modifiedPreExistingTests.length === 0) {
    lines.push("None.");
  } else {
    for (const item of manifest.modifiedPreExistingTests) {
      lines.push(`- \`${item.file}\` (${item.status}): assertions -${item.removedAssertions} / +${item.addedAssertions}`);
      if (item.removedTests.length > 0) lines.push(`  - Removed tests: ${item.removedTests.map((t) => `"${t}"`).join(", ")}`);
      if (item.addedTests.length > 0) lines.push(`  - Added tests: ${item.addedTests.map((t) => `"${t}"`).join(", ")}`);
      for (const removed of item.removedAssertionLines ?? []) {
        lines.push(`  - Removed assertion in "${removed.test}": \`${removed.line}\``);
      }
    }
  }
  lines.push("", "## Invalid or Mismatched ui-* Tokens", "");
  if (manifest.invalidUiTokens.length === 0) {
    lines.push("None.");
  } else {
    for (const item of manifest.invalidUiTokens) {
      lines.push(`- \`${item.file}:${item.line}\` \`${item.token}\`: ${item.reason}`);
    }
  }
  lines.push("", "## Risky CSS Class Deletions (.xterm-*, .cm-*, .is-*, .has-*)", "");
  if (manifest.riskyCssDeletions.length === 0) {
    lines.push("None.");
  } else {
    for (const item of manifest.riskyCssDeletions) {
      lines.push(`- \`${item.file}\` (${item.classes.join(", ")}): \`${item.line}\``);
    }
  }
  lines.push("", "## Affected Recorded Decisions in docs/", "");
  if (manifest.docDecisions.length === 0) {
    lines.push("None.");
  } else {
    for (const hit of manifest.docDecisions) {
      lines.push(`- \`${hit.file}:${hit.line}\` [${hit.matched.join(", ")}]: ${hit.excerpt}`);
    }
    for (const [docFile, omitted] of Object.entries(manifest.docDecisionsTruncated ?? {})) {
      lines.push(`- ... and ${omitted} more matching line(s) in \`${docFile}\``);
    }
  }
  lines.push("", "## Chunks", "");
  for (const chunk of manifest.chunks) {
    lines.push(`- \`${chunk.id}\` (${chunk.subsystem}, ${chunk.lineCount} diff lines, ${chunk.files.length} files)`);
  }
  return `${lines.join("\n")}\n`;
}

export function writeStatusReceipt(statusPath, manifest) {
  const receipt = {
    version: 1,
    base: manifest.base,
    mergeBase: manifest.mergeBase,
    headSha: manifest.headSha,
    committedOnly: manifest.committedOnly,
    treeFingerprint: manifest.treeFingerprint,
    listedFiles: manifest.files.map((file) => file.file),
    chunkCount: manifest.summary.chunkCount,
    invalidUiTokensCount: manifest.invalidUiTokens.length,
    writtenAt: new Date().toISOString()
  };
  fs.mkdirSync(path.dirname(path.resolve(statusPath)), { recursive: true });
  fs.writeFileSync(statusPath, `${JSON.stringify(receipt, null, 2)}\n`, "utf8");
  return receipt;
}

export function checkStatusReceipt(statusPath, manifest, strict = false) {
  const errors = [];
  if (!fs.existsSync(statusPath)) {
    return { ok: false, errors: [`Review status file not found: ${statusPath}`] };
  }
  const receipt = JSON.parse(fs.readFileSync(statusPath, "utf8"));
  if (receipt.headSha !== manifest.headSha) {
    errors.push(`HEAD changed since review: reviewed ${receipt.headSha}, current ${manifest.headSha}`);
  }
  if (receipt.treeFingerprint !== manifest.treeFingerprint) {
    errors.push(`Diff content changed since review: reviewed ${String(receipt.treeFingerprint).slice(0, 16)}, current ${manifest.treeFingerprint.slice(0, 16)}`);
  }
  const listed = new Set(Array.isArray(receipt.listedFiles) ? receipt.listedFiles : []);
  const missing = manifest.files.map((file) => file.file).filter((file) => !listed.has(file));
  if (missing.length > 0) {
    errors.push(`Files added since review: ${missing.join(", ")}`);
  }
  if (strict && manifest.invalidUiTokens.length > 0) {
    errors.push(`Found ${manifest.invalidUiTokens.length} invalid or mismatched ui-* token(s)`);
  }
  return { ok: errors.length === 0, errors };
}

function parseCliArgs(argv) {
  const opts = { committedOnly: false, json: false, strict: false, maxChunkLines: DEFAULT_MAX_CHUNK_LINES, exclude: [] };
  const nextVal = (flag, index) => {
    if (index + 1 >= argv.length) throw new Error(`Missing value for ${flag}`);
    return argv[index + 1];
  };
  const optionalVal = (index) => (index + 1 < argv.length && !argv[index + 1].startsWith("-") ? argv[index + 1] : undefined);
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--base") { opts.base = nextVal(arg, i); i += 1; }
    else if (arg === "--out") { opts.out = nextVal(arg, i); i += 1; }
    else if (arg === "--write-status") { const val = optionalVal(i); opts.writeStatus = val ?? true; if (val) i += 1; }
    else if (arg === "--check-status") { const val = optionalVal(i); opts.checkStatus = val ?? true; if (val) i += 1; }
    else if (arg === "--exclude") { opts.exclude.push(nextVal(arg, i)); i += 1; }
    else if (arg === "--max-chunk-lines") { opts.maxChunkLines = Math.max(50, Number(nextVal(arg, i)) || DEFAULT_MAX_CHUNK_LINES); i += 1; }
    else if (arg === "--committed-only") opts.committedOnly = true;
    else if (arg === "--json") opts.json = true;
    else if (arg === "--strict") opts.strict = true;
    else if (arg === "--help" || arg === "-h") opts.help = true;
    else throw new Error(`Unknown option: ${arg}`);
  }
  return opts;
}

function runAsScript() {
  try {
    return fs.realpathSync(process.argv[1] ?? "") === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

function main() {
  const opts = parseCliArgs(process.argv.slice(2));
  if (opts.help) {
    console.log("Usage: node scripts/review-manifest.mjs [--base <ref>] [--committed-only] [--exclude <prefix>] [--max-chunk-lines 400] [--out <dir>] [--write-status [file]] [--check-status [file]] [--strict] [--json]");
    return;
  }
  const repoRoot = process.cwd();
  const statusPath = typeof opts.writeStatus === "string"
    ? opts.writeStatus
    : typeof opts.checkStatus === "string"
      ? opts.checkStatus
      : (opts.writeStatus || opts.checkStatus)
        ? defaultStatusPath(repoRoot)
        : undefined;
  const manifest = generateReviewManifest(repoRoot, { ...opts, statusPath });
  const markdown = formatManifestMarkdown(manifest);

  if (opts.out) {
    const outDir = path.resolve(opts.out);
    const chunksDir = path.join(outDir, "chunks");
    fs.mkdirSync(chunksDir, { recursive: true });
    fs.writeFileSync(path.join(outDir, "manifest.md"), markdown, "utf8");
    const { chunkDiffs, ...jsonManifest } = manifest;
    fs.writeFileSync(path.join(outDir, "manifest.json"), `${JSON.stringify(jsonManifest, null, 2)}\n`, "utf8");
    for (const [id, diff] of Object.entries(chunkDiffs)) {
      fs.writeFileSync(path.join(chunksDir, `${id}.diff`), diff, "utf8");
    }
  }
  if (opts.writeStatus && statusPath) {
    if (opts.strict && manifest.invalidUiTokens.length > 0) {
      for (const item of manifest.invalidUiTokens) console.error(`  - ${item.file}:${item.line} ${item.token}: ${item.reason}`);
      console.error(`review-manifest strict check failed: ${manifest.invalidUiTokens.length} invalid ui-* token(s); receipt not written.`);
      process.exit(1);
    }
    writeStatusReceipt(statusPath, manifest);
  }
  if (opts.checkStatus && statusPath) {
    const check = checkStatusReceipt(statusPath, manifest, opts.strict);
    if (!check.ok) {
      for (const err of check.errors) console.error(`review-manifest check failed: ${err}`);
      process.exit(1);
    }
    console.log(`review-manifest status verified for ${manifest.headSha.slice(0, 12)} (${manifest.summary.totalFiles} files).`);
    return;
  }
  if (opts.json) {
    const { chunkDiffs: _diffs, ...publicManifest } = manifest;
    console.log(JSON.stringify(publicManifest, null, 2));
  } else {
    process.stdout.write(markdown);
  }
  if (opts.strict && manifest.invalidUiTokens.length > 0) {
    console.error(`review-manifest strict check failed: ${manifest.invalidUiTokens.length} invalid ui-* token(s).`);
    process.exit(1);
  }
}

if (runAsScript()) {
  main();
}
