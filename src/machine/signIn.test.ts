import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import type { MachineMaintenanceProgressBody, MachineMaintenanceResultBody } from "../shared/machineMaintenance";
import { MachineOperationRunner } from "../main/services/machineOperations/runner";
import { machineMaintenanceHandler } from "./maintenance";

/**
 * A machine whose `codex` and `claude` are stand-ins that sign in the way the
 * real ones do: Codex prints a page and a device code and waits for the
 * approval; Claude prints its authorize page and reads the code from stdin.
 */
async function stand(t: test.TestContext, goneMs = 60_000) {
  const root = await mkdtemp(path.join(tmpdir(), "machine-sign-in-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const bin = path.join(root, "bin");
  await mkdir(bin, { recursive: true });
  const pid = (name: string) => path.join(root, `${name}.pid`);
  const approve = path.join(root, "approve");
  await writeFile(path.join(bin, "codex"), `#!/bin/bash
echo $$ > '${pid("codex")}'
[ "$1 $2" = "login --device-auth" ] || exit 2
echo "Open https://auth.openai.com/codex/device in your browser"
echo "Enter this one-time code: ABCD-EFGH"
while [ ! -f '${approve}' ]; do sleep 0.1; done
exit 0
`);
  await writeFile(path.join(bin, "claude"), `#!/bin/bash
echo $$ > '${pid("claude")}'
[ "$1 $2" = "auth login" ] || exit 2
echo "Visit https://claude.ai/oauth/authorize?code=true&state=st4te&client_id=x to sign in"
read -r code
[ "$code" = "abc#st4te" ] && exit 0
exit 1
`);
  // Saves the account it was approved for, and is a moment later over.
  await writeFile(path.join(bin, "grok"), `#!/bin/bash
echo $$ > '${pid("grok")}'
echo "Open https://accounts.x.ai/device?user_code=ABCD-EFGH and confirm this code: ABCD-EFGH"
sleep 60
`);
  await chmod(path.join(bin, "codex"), 0o755);
  await chmod(path.join(bin, "grok"), 0o755);
  await chmod(path.join(bin, "claude"), 0o755);
  const sent: Array<MachineMaintenanceProgressBody | MachineMaintenanceResultBody> = [];
  const journalPath = path.join(root, "data", "maintenance-journal.json");
  const changed: string[] = [];
  const runner = new MachineOperationRunner({
    journalPath,
    instanceId: () => "run-1",
    handle: machineMaintenanceHandler({ installRoot: path.join(root, "program"), userDataDir: path.join(root, "data"), profileHome: path.join(root, "profile"),
      accountChanged: (provider) => { changed.push(provider); } },
      () => ({}), { waitFor: async () => undefined } as never, { goneMs, watchMs: 100, pathFirst: bin }),
    send: async (body) => { sent.push(body); }
  });
  const ask = (requestId: string, provider: "codex-cli" | "claude-code" | "grok-cli") => runner.request({
    type: "machine.maintenance.request", requestId, expiresAt: new Date(Date.now() + 60_000).toISOString(),
    operation: { op: "sign-in", provider }
  });
  const steps = (requestId: string) => sent.filter((body): body is MachineMaintenanceProgressBody => body.type === "machine.maintenance.progress" && body.requestId === requestId);
  const result = (requestId: string) => sent.find((body): body is MachineMaintenanceResultBody => body.type === "machine.maintenance.result" && body.requestId === requestId);
  const until = async (what: string, ready: () => boolean, ms = 15_000) => {
    const deadline = Date.now() + ms;
    while (!ready()) {
      if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}: ${JSON.stringify(sent.slice(-3))}`);
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  };
  const alive = async (name: string) => {
    const value = Number((await readFile(pid(name), "utf8")).trim());
    try { process.kill(value, 0); return true; } catch { return false; }
  };
  return { runner, ask, steps, result, until, alive, approve, journalPath, changed };
}

test("Codex signs in on the machine: its page and code go to the computer, never to the journal", async (t) => {
  const s = await stand(t);
  s.ask("r-codex", "codex-cli");
  await s.until("the device code", () => s.steps("r-codex").some((step) => step.interaction?.code === "ABCD-EFGH"));
  const step = s.steps("r-codex").find((item) => item.interaction?.code)!;
  assert.equal(step.interaction?.url, "https://auth.openai.com/codex/device");
  await writeFile(s.approve, "");
  await s.until("the end", () => Boolean(s.result("r-codex")));
  assert.deepEqual(s.result("r-codex"), { type: "machine.maintenance.result", requestId: "r-codex", ok: true, end: "done", result: { signedIn: true } });
  assert.doesNotMatch(await readFile(s.journalPath, "utf8"), /ABCD-EFGH|auth\.openai\.com/);
});

test("Claude's code comes back as input; a code for another sign-in is refused and asked for again", async (t) => {
  const s = await stand(t);
  s.ask("r-claude", "claude-code");
  await s.until("the code prompt", () => s.steps("r-claude").some((step) => step.interaction?.prompt));
  assert.match(s.steps("r-claude").find((step) => step.interaction?.prompt)!.interaction!.url!, /^https:\/\/claude\.ai\/oauth\/authorize\?/);
  const asked = s.steps("r-claude").length;
  s.runner.input({ type: "machine.maintenance.input", requestId: "r-claude", input: { kind: "text", value: "abc#other" } });
  await s.until("the refusal", () => s.steps("r-claude").slice(asked).some((step) => /another sign-in/.test(step.message ?? "") && step.interaction?.prompt));
  s.runner.input({ type: "machine.maintenance.input", requestId: "r-claude", input: { kind: "text", value: "abc#st4te" } });
  await s.until("the end", () => Boolean(s.result("r-claude")));
  assert.equal(s.result("r-claude")?.ok, true, s.result("r-claude")?.error);
  assert.deepEqual(s.changed, ["claude-code"], "its members' processes are told");
  assert.doesNotMatch(await readFile(s.journalPath, "utf8"), /abc#|st4te/);
});

test("a cancelled Claude sign-in leaves its members on the account they have", async (t) => {
  const s = await stand(t);
  s.ask("r-kept", "claude-code");
  await s.until("the code prompt", () => s.steps("r-kept").some((step) => step.interaction?.prompt));
  s.runner.input({ type: "machine.maintenance.input", requestId: "r-kept", input: { kind: "cancel" } });
  await s.until("the end", () => Boolean(s.result("r-kept")));
  assert.deepEqual(s.changed, []);
});

test("a Grok sign-in stopped after its page was shown may have saved the account: its members' processes are told", async (t) => {
  const s = await stand(t);
  s.ask("r-grok", "grok-cli");
  await s.until("the device code", () => s.steps("r-grok").some((step) => step.interaction?.url));
  s.runner.input({ type: "machine.maintenance.input", requestId: "r-grok", input: { kind: "cancel" } });
  await s.until("the end", () => Boolean(s.result("r-grok")));
  assert.deepEqual(s.changed, ["grok-cli"]);
});

test("Cancel ends the sign-in and its process on the machine", async (t) => {
  const s = await stand(t);
  s.ask("r-cancel", "codex-cli");
  await s.until("the device code", () => s.steps("r-cancel").some((step) => step.interaction?.code));
  assert.equal(await s.alive("codex"), true);
  s.runner.input({ type: "machine.maintenance.input", requestId: "r-cancel", input: { kind: "cancel" } });
  await s.until("the end", () => Boolean(s.result("r-cancel")));
  assert.equal(s.result("r-cancel")?.end, "cancelled");
  assert.deepEqual(s.changed, ["codex-cli"], "Codex signed the account out as it started");
  const deadline = Date.now() + 8_000;
  while (await s.alive("codex") && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(await s.alive("codex"), false);
});

test("a sign-in goes on while its computer says it waits, and ends with its process once it stops saying so", async (t) => {
  const s = await stand(t, 1_500);
  const word = () => s.runner.input({ type: "machine.maintenance.input", requestId: "r-gone", input: { kind: "alive" } });
  // A word every 300 ms from the start: a slow login shell must not end it early.
  const saying = setInterval(word, 300);
  t.after(() => clearInterval(saying));
  s.ask("r-gone", "codex-cli");
  await s.until("the device code", () => s.steps("r-gone").some((step) => step.interaction?.code));
  // Longer than the machine waits without a word.
  await new Promise((resolve) => setTimeout(resolve, 2_400));
  clearInterval(saying);
  assert.equal(s.result("r-gone"), undefined);
  assert.equal(await s.alive("codex"), true);
  await s.until("the end", () => Boolean(s.result("r-gone")));
  assert.equal(s.result("r-gone")?.ok, false);
  assert.match(s.result("r-gone")?.error ?? "", /stopped waiting/);
  const deadline = Date.now() + 8_000;
  while (await s.alive("codex") && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(await s.alive("codex"), false);
});
