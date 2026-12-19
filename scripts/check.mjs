#!/usr/bin/env node
// The type checks and every lint guardrail: `npm run check`. Through a pull
// request .github/workflows/pr-checks.yml runs it; work merged without one runs
// it locally before the merge. Every check runs even when an earlier one
// failed, so one run shows everything that is wrong; each entry is a single
// command, so no failure inside an entry hides the rest of it.
import { spawnSync } from "node:child_process";

const CHECKS = [
  // The main process types.
  "typecheck:main",
  // The renderer types and its unused locals, in one pass over the project.
  "lint:renderer-unused:locals",
  "lint:renderer-orphans",
  "lint:renderer-styles",
  "lint:file-lengths",
  "lint:renderer-line-counts",
  "lint:line-ratchets"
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
