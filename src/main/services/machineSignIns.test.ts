import assert from "node:assert/strict";
import test from "node:test";
import type { MachineMaintenanceOperation } from "../../shared/machineMaintenance";
import type { CloudRunWorkerSetupProgress } from "../../shared/types";
import type { MachineOperationCall } from "./machineLink/machineOperations";
import { MachineSignIns } from "./machineSignIns";

/** A link whose machine runs the sign-in the test drives. */
function stand() {
  const inputs: Array<{ requestId: string; value: string }> = [];
  const opened: string[] = [];
  const frames: CloudRunWorkerSetupProgress[] = [];
  let call: MachineOperationCall | undefined;
  let operation: MachineMaintenanceOperation | undefined;
  let end: { resolve: (value: unknown) => void; reject: (error: Error) => void } | undefined;
  const link = {
    operateMachine: (_machineId: string, asked: MachineMaintenanceOperation, given?: MachineOperationCall) => new Promise<unknown>((resolve, reject) => {
      operation = asked;
      call = given;
      given?.onRequest?.("req-1");
      end = { resolve, reject };
      given?.signal?.addEventListener("abort", () => reject(new Error("Stopped.")), { once: true });
    }),
    machineOperationInput: async (_machineId: string, requestId: string, value: string) => { inputs.push({ requestId, value }); }
  };
  const signIns = new MachineSignIns(() => link, (url) => opened.push(url));
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
  return { signIns, inputs, opened, frames, call: () => call, operation: () => operation, end: () => end!, settle };
}

test("a Claude sign-in on a machine: its page shown and opened once, its code checked here and sent to that sign-in only", async () => {
  const s = stand();
  const running = s.signIns.run("m-1", "claude-code", (frame) => { s.frames.push(frame); });
  await s.settle();
  assert.deepEqual(s.operation(), { op: "sign-in", provider: "claude-code" });
  assert.ok(s.call()?.aliveEveryMs, "the computer says it still waits");
  assert.ok((s.call()?.silenceMs ?? 0) > 5 * 60_000, "this computer waits out the CLI's own five minutes");
  const id = s.frames[0]!.authRequestId!;
  assert.equal(s.signIns.isActive(id), true);
  const page = "https://claude.ai/oauth/authorize?code=true&state=st4te";
  s.call()!.onProgress!({ phase: "Sign in to Claude Code", message: "Paste the code.", interaction: { url: page, prompt: "Code from Claude" } });
  s.call()!.onProgress!({ phase: "Sign in to Claude Code", message: "Paste the code.", interaction: { url: page, prompt: "Code from Claude" } });
  await s.settle();
  assert.equal(s.frames.filter((frame) => frame.authUrl === page).length, 1);
  assert.deepEqual(s.opened, [page]);
  await assert.rejects(s.signIns.submit(id, "abc#other"), /another sign-in/);
  assert.deepEqual(s.inputs, []);
  await s.signIns.submit(id, " abc#st4te ");
  await s.signIns.submit(id, "abc#st4te");
  assert.deepEqual(s.inputs, [{ requestId: "req-1", value: "abc#st4te" }]);
  s.end().resolve({ signedIn: true });
  assert.deepEqual(await running, { outcome: "completed", message: "Claude Code sign-in completed." });
  assert.equal(s.frames.at(-1)?.signInOutcome, "completed");
  assert.equal(s.signIns.isActive(id), false);
});

test("Skip on a machine's sign-in stops it there and ends as skipped; a page that is not https is neither shown nor opened", async () => {
  const s = stand();
  const running = s.signIns.run("m-1", "codex-cli", (frame) => { s.frames.push(frame); });
  await s.settle();
  s.call()!.onProgress!({ phase: "Sign in to Codex", message: "Enter the code.", interaction: { url: "http://phish.example/device", code: "ABCD-EFGH" } });
  await s.settle();
  assert.equal(s.frames.some((frame) => frame.authUrl), false);
  assert.deepEqual(s.opened, []);
  s.signIns.cancel(s.frames[0]!.authRequestId!);
  assert.deepEqual(await running, { outcome: "skipped", message: "Codex sign-in skipped." });
  assert.equal(s.call()?.signal?.aborted, true);
});

test("a machine's sign-in that ran out of time is expired, any other end failed with its reason", async () => {
  const s = stand();
  const expired = s.signIns.run("m-1", "codex-cli", () => undefined);
  await s.settle();
  s.end().reject(new Error("Codex sign-in was not approved within 5 minutes."));
  assert.equal((await expired).outcome, "expired");
  const failed = s.signIns.run("m-1", "codex-cli", () => undefined);
  await s.settle();
  s.end().reject(new Error("Codex is not installed."));
  assert.deepEqual(await failed, { outcome: "failed", message: "Codex is not installed." });
});

test("a second sign-in of the same CLI on the machine is the one that runs: the same page and code, and the same end", async () => {
  const s = stand();
  const first = s.signIns.run("m-1", "codex-cli", (frame) => { s.frames.push(frame); });
  await s.settle();
  const asked = s.call();
  asked!.onProgress!({ phase: "Sign in to Codex", message: "Enter the code.", interaction: { url: "https://auth.openai.com/codex/device", code: "ABCD-EFGH" } });
  await s.settle();
  const turn: CloudRunWorkerSetupProgress[] = [];
  const second = s.signIns.run("m-1", "codex-cli", (frame) => { turn.push(frame); });
  await s.settle();
  assert.equal(s.call(), asked, "the machine is not asked again");
  assert.deepEqual(turn.map((frame) => [frame.authCode, frame.authRequestId]), [["ABCD-EFGH", s.frames[0]!.authRequestId]]);
  assert.equal(s.opened.length, 1);
  s.end().resolve({ signedIn: true });
  assert.deepEqual(await Promise.all([first, second]), Array(2).fill({ outcome: "completed", message: "Codex sign-in completed." }));
  assert.equal(turn.at(-1)?.signInOutcome, "completed");
});
