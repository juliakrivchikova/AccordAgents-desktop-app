import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import type { CloudRunWorkerCheckId, CloudRunWorkerDoctorReport } from "../shared/types";
import { withSignedInAccounts } from "./signedInAccounts";

/** Answers one JSON line with another, as the CLIs' own servers do. */
const server = (answer: string): string => `#!${process.execPath}
require("node:readline").createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, method } = JSON.parse(line);
  if (id === undefined) return;
  const result = method === "initialize" ? {} : (${answer})(method);
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\\n");
});
`;

async function stand(t: test.TestContext, clis: Record<string, string>) {
  const root = await mkdtemp(path.join(tmpdir(), "machine-accounts-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const bin = path.join(root, "bin");
  await mkdir(bin, { recursive: true });
  for (const [name, script] of Object.entries(clis)) {
    await writeFile(path.join(bin, name), script);
    await chmod(path.join(bin, name), 0o755);
  }
  return { home: path.join(root, "profile"), pathFirst: bin };
}

const report = (status: Partial<Record<CloudRunWorkerCheckId, "pass" | "warn">>): CloudRunWorkerDoctorReport => ({ ok: true, message: "",
  checks: Object.entries(status).map(([id, value]) => ({ id: id as CloudRunWorkerCheckId, label: id, status: value })) });
const accounts = (checked: CloudRunWorkerDoctorReport) => Object.fromEntries(checked.checks.flatMap((check) => check.account ? [[check.id, check.account]] : []));

test("each signed-in CLI says its account in the members' profile; one that cannot say stays without it", async (t) => {
  const profile = await stand(t, {
    claude: `#!/bin/bash\n[ "$1 $2" = "auth status" ] && printf '{"loggedIn": true, "email": "%s@example.com"}' "$(basename "$HOME")"\n`,
    codex: server(`(method) => method === "account/read" ? { account: { type: "chatgpt", email: "codex@example.com" }, requiresOpenaiAuth: true } : {}`),
    grok: server(`(method) => method === "_x.ai/auth/info" ? { methodId: null, email: null } : {}`)
  });
  const checked = await withSignedInAccounts(report({ "claude-auth": "pass", "codex-auth": "pass", "grok-auth": "pass", node: "pass" }),
    ["claude-code", "codex-cli", "grok-cli", "gemini-cli"], profile);
  assert.deepEqual(accounts(checked), { "claude-auth": "profile@example.com", "codex-auth": "codex@example.com" });
  assert.equal(checked.checks.length, 4);
});

test("only the CLIs the checks are for, and only signed in, are asked", async (t) => {
  const profile = await stand(t, { claude: `#!/bin/bash\nprintf '{"email": "a@example.com"}'\n`, codex: server(`() => ({ account: { email: "b@example.com" } })`) });
  assert.deepEqual(accounts(await withSignedInAccounts(report({ "claude-auth": "pass", "codex-auth": "pass" }), ["codex-cli"], profile)), { "codex-auth": "b@example.com" });
  assert.deepEqual(accounts(await withSignedInAccounts(report({ "claude-auth": "warn" }), ["claude-code"], profile)), {});
});
