#!/usr/bin/env node
// The type checks and every lint guardrail: `npm run check`. Through a pull
// request into beta or main .github/workflows/pr-checks.yml runs it; work
// merged without one runs it locally before the merge. Every check runs even
// when an earlier one failed, so one run shows everything that is wrong; each
// entry is a single command, so no failure inside an entry hides the rest of it.
import { spawnSync } from "node:child_process";

const CHECKS = [
  { label: "main process types", script: "typecheck:main" },
  // One pass over the renderer project reports its type errors and its unused locals.
  { label: "renderer types and unused locals", script: "lint:renderer-unused:locals" },
  { label: "phone app types and unused locals", script: "typecheck:phone" },
  { label: "phone app test types", script: "typecheck:phone-tests" },
  { label: "phone app worker types", script: "typecheck:phone-worker" },
  { label: "renderer orphan files", script: "lint:renderer-orphans" },
  { label: "renderer style guardrails", script: "lint:renderer-styles" },
  { label: "file lengths", script: "lint:file-lengths" },
  { label: "renderer line counts", script: "lint:renderer-line-counts" },
  { label: "line ratchets", script: "lint:line-ratchets" }
];

const seconds = (startedAt) => ((Date.now() - startedAt) / 1000).toFixed(1);

const startedAt = Date.now();
const failed = [];
for (const check of CHECKS) {
  const checkStartedAt = Date.now();
  console.log(`\n> ${check.label}: npm run ${check.script}`);
  // npm is npm.cmd on Windows, which Node starts only through a shell.
  const result = spawnSync("npm", ["run", check.script], { stdio: "inherit", shell: process.platform === "win32" });
  if (result.error) console.error(result.error.message);
  const passed = result.status === 0;
  console.log(`${passed ? "passed" : "FAILED"}: ${check.label} (${seconds(checkStartedAt)}s)`);
  if (!passed) failed.push(check);
}

console.log(`\n${CHECKS.length - failed.length} of ${CHECKS.length} checks passed in ${seconds(startedAt)}s.`);
if (failed.length > 0) {
  console.error(`Failed:\n${failed.map((check) => `  ${check.label}: npm run ${check.script}`).join("\n")}`);
  // exitCode instead of exit(): output still on its way to a pipe is not cut off.
  process.exitCode = 1;
}
