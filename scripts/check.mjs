#!/usr/bin/env node
// The checks every pull request must pass: `npm run check`, locally and in
// .github/workflows/pr-checks.yml. Every check runs even when an earlier one
// failed, so one run shows everything that is wrong.
import { spawnSync } from "node:child_process";

const CHECKS = [
  "typecheck",
  "lint:renderer-styles",
  "lint:file-lengths",
  "lint:renderer-line-counts",
  "lint:line-ratchets",
  "lint:renderer-unused"
];

const seconds = (startedAt) => ((Date.now() - startedAt) / 1000).toFixed(1);

const startedAt = Date.now();
const failed = [];
for (const name of CHECKS) {
  const checkStartedAt = Date.now();
  console.log(`\n> npm run ${name}`);
  // npm is npm.cmd on Windows, which Node starts only through a shell.
  const result = spawnSync("npm", ["run", name], { stdio: "inherit", shell: process.platform === "win32" });
  if (result.error) console.error(result.error.message);
  const passed = result.status === 0;
  console.log(`${passed ? "passed" : "FAILED"}: ${name} (${seconds(checkStartedAt)}s)`);
  if (!passed) failed.push(name);
}

console.log(`\n${CHECKS.length - failed.length} of ${CHECKS.length} checks passed in ${seconds(startedAt)}s.`);
if (failed.length > 0) {
  console.error(`Failed:\n${failed.map((name) => `  npm run ${name}`).join("\n")}`);
  process.exit(1);
}
