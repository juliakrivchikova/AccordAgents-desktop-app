#!/usr/bin/env node
// Per-subsystem production line ceilings and test-to-prod ratio ratchet.
// Ratchets move downward as subsystems are simplified; run with --report to print current counts.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const EXTENSIONS = new Set([".ts", ".tsx", ".js", ".mjs", ".cjs", ".css", ".rs"]);
const IGNORED_DIRS = new Set(["node_modules", "dist", "out", "signed", ".git"]);
const isTestFile = (file) =>
  /\.test\.(ts|tsx|js|mjs|cjs)$/.test(file) ||
  /\.test-helpers\.(ts|tsx|js|mjs)$/.test(file) ||
  /(?:^|[\\/])test[\\/]/.test(file);

function collect(dir, files = []) {
  if (!fs.existsSync(dir)) return files;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (IGNORED_DIRS.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) collect(full, files);
    else if (EXTENSIONS.has(path.extname(entry.name)) && !/\.generated\.[a-z]+$/.test(entry.name)) files.push(full);
  }
  return files;
}

function countLines(file) {
  const content = fs.readFileSync(file, "utf8");
  return content.length === 0 ? 0 : content.replace(/\n$/, "").split("\n").length;
}

export function measureLineRatchets(repoRoot) {
  const configPath = path.join(repoRoot, "scripts", "line-ratchets.json");
  const config = JSON.parse(fs.readFileSync(configPath, "utf8"));

  let totalProd = 0;
  let totalTest = 0;
  for (const file of collect(path.join(repoRoot, "src"))) {
    const lines = countLines(file);
    if (isTestFile(file)) totalTest += lines;
    else totalProd += lines;
  }
  for (const file of collect(path.join(repoRoot, "scripts"))) {
    if (isTestFile(file)) totalTest += countLines(file);
  }

  const ratio = totalProd > 0 ? totalTest / totalProd : 0;
  const failures = [];
  const report = [];

  for (const [subsystem, ceiling] of Object.entries(config.subsystems)) {
    let prod = 0;
    for (const file of collect(path.join(repoRoot, subsystem))) {
      if (!isTestFile(file)) prod += countLines(file);
    }
    report.push({ subsystem, prod, ceiling });
    if (prod > ceiling) {
      failures.push(`${subsystem}: ${prod} prod lines exceeds ratchet ceiling ${ceiling} (+${prod - ceiling})`);
    }
  }

  if (ratio > config.maxTestToProdRatio) {
    failures.push(
      `test-to-prod ratio ${(ratio * 100).toFixed(1)}% (${totalTest}/${totalProd}) exceeds ratchet ceiling ${(config.maxTestToProdRatio * 100).toFixed(1)}%`
    );
  }

  return { totalProd, totalTest, ratio, maxTestToProdRatio: config.maxTestToProdRatio, report, failures };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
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
    process.exit(1);
  }
  console.log(`Line ratchets passed (${result.totalProd} prod lines, test ratio ${(result.ratio * 100).toFixed(1)}%).`);
}
