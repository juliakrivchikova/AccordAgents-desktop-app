#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const EXTENSIONS = new Set([".ts", ".tsx", ".js", ".mjs", ".cjs", ".css", ".rs"]);
/** What every line check says on failure (docs/code-structure.md). */
export const REFACTOR_NOT_RAISE = "Refactor to fit: extract shared code, remove duplication, cut by subject. Never raise the limit (docs/code-structure.md).";
const IGNORED_DIRS = new Set(["node_modules", "dist", "out", "signed", "target", ".git"]);

export function isTestFile(relativePath) {
  return (
    /\.test\.(ts|tsx|js|mjs|cjs)$/.test(relativePath) ||
    /\.test-helpers\.(ts|tsx|js|mjs)$/.test(relativePath) ||
    /(?:^|[\\/])test[\\/]/.test(relativePath)
  );
}

function collect(repoRoot, relativeDir, files = []) {
  const absoluteDir = path.join(repoRoot, relativeDir);
  if (!fs.existsSync(absoluteDir)) return files;
  for (const entry of fs.readdirSync(absoluteDir, { withFileTypes: true })) {
    if (IGNORED_DIRS.has(entry.name)) continue;
    const relativePath = path.posix.join(relativeDir.replaceAll("\\", "/"), entry.name);
    if (entry.isDirectory()) collect(repoRoot, relativePath, files);
    else if (EXTENSIONS.has(path.extname(entry.name)) && !/\.generated\.[a-z]+$/.test(entry.name)) files.push(relativePath);
  }
  return files;
}

function countLines(absolutePath) {
  const content = fs.readFileSync(absolutePath, "utf8");
  return content.length === 0 ? 0 : content.replace(/\n$/, "").split("\n").length;
}

export function measureLineRatchets(repoRoot) {
  const config = JSON.parse(fs.readFileSync(path.join(repoRoot, "scripts", "line-ratchets.json"), "utf8"));
  const lineCount = (relativePath) => countLines(path.join(repoRoot, relativePath));

  let totalProd = 0;
  let totalTest = 0;
  for (const file of collect(repoRoot, "src")) {
    if (isTestFile(file)) totalTest += lineCount(file);
    else totalProd += lineCount(file);
  }
  for (const file of collect(repoRoot, "scripts")) {
    if (isTestFile(file)) totalTest += lineCount(file);
  }

  const ratio = totalProd > 0 ? totalTest / totalProd : 0;
  const failures = [];
  const report = [];

  if (totalProd === 0) failures.push("measured 0 production lines under src: nothing to ratchet, the repository root or file classification is wrong");

  for (const [subsystem, ceiling] of Object.entries(config.subsystems)) {
    let prod = 0;
    for (const file of collect(repoRoot, subsystem)) {
      if (!isTestFile(file)) prod += lineCount(file);
    }
    report.push({ subsystem, prod, ceiling });
    if (prod === 0) failures.push(`${subsystem}: measured 0 production lines (missing directory or misclassified files)`);
    else if (prod > ceiling) failures.push(`${subsystem}: ${prod} prod lines exceeds ratchet ceiling ${ceiling} (+${prod - ceiling})`);
  }

  if (totalProd > 0 && ratio > config.maxTestToProdRatio) {
    failures.push(
      `test-to-prod ratio ${(ratio * 100).toFixed(1)}% (${totalTest}/${totalProd}) exceeds ratchet ceiling ${(config.maxTestToProdRatio * 100).toFixed(1)}%`
    );
  }

  return { totalProd, totalTest, ratio, maxTestToProdRatio: config.maxTestToProdRatio, report, failures };
}

// Compared by real path: /tmp on macOS is a link to /private/tmp.
function runAsScript() {
  try {
    return fs.realpathSync(process.argv[1] ?? "") === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (runAsScript()) {
  const result = measureLineRatchets(process.cwd());
  if (process.argv.includes("--report")) {
    console.log(`Total src prod: ${result.totalProd}, tests: ${result.totalTest} (${(result.ratio * 100).toFixed(1)}% / cap ${(result.maxTestToProdRatio * 100).toFixed(1)}%)`);
    for (const row of result.report) {
      console.log(`  ${row.subsystem.padEnd(36)} ${String(row.prod).padStart(6)} / ${row.ceiling}`);
    }
  }
  if (result.failures.length > 0) {
    console.error("Line ratchet check failed:");
    for (const line of result.failures) console.error(`  - ${line}`);
    console.error(REFACTOR_NOT_RAISE);
    process.exit(1);
  }
  console.log(`Line ratchets passed (${result.totalProd} prod lines, test ratio ${(result.ratio * 100).toFixed(1)}%).`);
}
