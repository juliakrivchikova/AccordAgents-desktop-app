import assert from "node:assert/strict";
import test from "node:test";
import type { CloudRunWorkerDoctorReport, CloudRunWorkerSetupProgress, MachineAccountSignIn } from "../../shared/types";
import { MachineAccountSignIns } from "./machineAccountSignIns";
import type { MachineSignInOutcome } from "./machineSignIns";

const REPORT: CloudRunWorkerDoctorReport = { ok: true, message: "", checks: [] };

function stand(checks: () => Promise<CloudRunWorkerDoctorReport> = async () => REPORT) {
  const frames: MachineAccountSignIn[] = [];
  const changed: string[] = [];
  let step!: (progress: CloudRunWorkerSetupProgress) => void | Promise<unknown>;
  let end!: (ended: { outcome: MachineSignInOutcome; message: string }) => void;
  const signIns = new MachineAccountSignIns({
    signIns: { run: (_machineId, _provider, publish) => { step = publish; return new Promise((resolve) => { end = resolve; }); } },
    checks,
    publish: (signIn) => { frames.push(signIn); },
    onChanged: (machineId) => { changed.push(machineId); },
    now: () => 7
  });
  const settle = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));
  return { signIns, frames, changed, step: (progress: CloudRunWorkerSetupProgress) => step(progress),
    end: async (outcome: MachineSignInOutcome, message = "") => { end({ outcome, message }); await settle(); } };
}
const CLAUDE = { machineId: "m-1", provider: "claude-code", from: { signedIn: true, email: "work@example.com" } } as const;

test("one sign-in runs per machine; it ends with the machine's checks and is kept for a page opened again", async () => {
  const s = stand();
  const first = s.signIns.start(CLAUDE);
  assert.equal(s.signIns.start({ ...CLAUDE, provider: "grok-cli" }).id, first.id, "asked again, the one that runs is shown");
  await s.step({ stage: "claude-auth", message: "Paste the code.", authUrl: "https://claude.ai/oauth/authorize", authRequestId: "r-1" });
  await s.step({ stage: "claude-auth", message: "Checking the Claude Code sign-in…", authRequestId: "r-1" });
  assert.equal(s.frames.at(-1)?.authUrl, "https://claude.ai/oauth/authorize", "a step without the page keeps it on screen");
  await s.end("completed");
  assert.deepEqual(s.frames.slice(-2).map((frame) => frame.phase), ["checking", "ended"]);
  const [last] = s.signIns.list();
  assert.deepEqual([last?.outcome, last?.report, last?.endedAt, s.changed], ["completed", REPORT, 7, ["m-1"]]);
  assert.notEqual(s.signIns.start(CLAUDE).id, first.id, "the one that ended does not stand in the way");
});

test("Cancel ends it at once for a CLI that keeps its account and after the checks for Codex; checks that come late do not replace a new one", async () => {
  let answer!: (report: CloudRunWorkerDoctorReport) => void;
  const checks = (): Promise<CloudRunWorkerDoctorReport> => new Promise((resolve) => { answer = resolve; });
  const codex = stand(checks);
  codex.signIns.start({ ...CLAUDE, provider: "codex-cli" });
  await codex.end("skipped");
  assert.equal(codex.frames.at(-1)?.phase, "checking");
  const claude = stand(checks);
  claude.signIns.start(CLAUDE);
  await claude.end("skipped");
  assert.deepEqual([claude.frames.at(-1)?.phase, claude.frames.at(-1)?.report], ["ended", undefined]);
  const next = claude.signIns.start(CLAUDE);
  answer(REPORT);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(claude.signIns.list(), [next]);
});

test("a failure says its reason without a setup's advice, and checks that fail say theirs", async () => {
  const s = stand(async () => { throw new Error("Studio VM is not connected right now."); });
  s.signIns.start(CLAUDE);
  await s.end("failed", "Claude sign-in did not complete. Start setup again and use the new sign-in page.");
  const last = s.frames.at(-1);
  assert.deepEqual([last?.message, last?.checkError, last?.report], ["The sign-in did not complete.", "Studio VM is not connected right now.", undefined]);
  s.signIns.start({ ...CLAUDE, provider: "grok-cli" });
  await s.end("expired", "Grok sign-in was not approved within 5 minutes.");
  assert.equal(s.frames.at(-1)?.message, "The sign-in was not approved within 5 minutes.");
});
