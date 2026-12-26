import assert from "node:assert/strict";
import test from "node:test";
import { machineAccountEnding, machineAccounts, reportAfterSignIn } from "./machineAccounts";
import type { CloudCliKind, CloudRunWorkerCheck, CloudRunWorkerDoctorReport, MachineAccountSignIn } from "./types";

const WORK = "work@example.com";
const HOME = "home@example.com";
const CHECK: Record<CloudCliKind, "claude" | "codex" | "grok"> = { "claude-code": "claude", "codex-cli": "codex", "grok-cli": "grok" };

/** A machine with this CLI on it: signed in to an account, to one it does not name (true), or not at all. */
function report(provider: CloudCliKind, account: string | boolean, detail?: string): CloudRunWorkerDoctorReport {
  const auth: CloudRunWorkerCheck = { id: `${CHECK[provider]}-auth`, label: "", status: account ? "pass" : "warn",
    ...(typeof account === "string" ? { account } : {}), ...(detail ? { detail } : {}) };
  return { ok: true, message: "", checks: [{ id: CHECK[provider], label: "", status: "pass" }, auth] };
}

function ended(provider: CloudCliKind, change: Partial<MachineAccountSignIn>): MachineAccountSignIn {
  return { id: "s", machineId: "m", provider, from: { signedIn: true, email: WORK }, phase: "ended", message: "Not approved.", outcome: "completed", ...change };
}

test("the accounts of the CLIs installed there; one signed in by a key has no account to switch", () => {
  assert.deepEqual(machineAccounts(report("claude-code", WORK)), [{ provider: "claude-code", signedIn: true, email: WORK }]);
  assert.deepEqual(machineAccounts(report("codex-cli", false, "Codex is not signed in on the worker.")), [{ provider: "codex-cli", signedIn: false }]);
  assert.deepEqual(machineAccounts(report("grok-cli", true, "Signed in with a key.")), [{ provider: "grok-cli", signedIn: true, byKey: "Signed in with a key." }]);
  assert.deepEqual(machineAccounts({ ok: false, message: "", checks: [{ id: "codex", label: "", status: "warn" }, { id: "codex-auth", label: "", status: "warn" }] }), []);
});

test("a finished sign-in says whether the account is another one", () => {
  const ending = (after: string | boolean, from: MachineAccountSignIn["from"] = { signedIn: true, email: WORK }) =>
    machineAccountEnding(ended("claude-code", { from, report: report("claude-code", after) }));
  assert.deepEqual(ending(HOME), { kind: "switched", email: HOME });
  assert.deepEqual(ending("Work@Example.com"), { kind: "same", email: "Work@Example.com" });
  assert.deepEqual(ending(true), { kind: "finished" });
  assert.deepEqual(ending(HOME, { signedIn: true }), { kind: "finished", email: HOME }, "the one before is not known: not called switched");
  assert.deepEqual(ending(HOME, { signedIn: false }), { kind: "silent" }, "its first account: the row says it");
  assert.equal(ending(false).kind, "signed-out");
  assert.deepEqual(machineAccountEnding(ended("claude-code", { checkError: "Offline." })), { kind: "finished" });
});

test("one that did not finish: Claude Code and Grok keep the account, Codex is signed out", () => {
  const expired = (provider: CloudCliKind, after: string | false) => machineAccountEnding(ended(provider, { outcome: "expired", report: report(provider, after) }));
  assert.deepEqual(expired("grok-cli", WORK), { kind: "kept", email: WORK, reason: "Not approved." });
  assert.deepEqual(expired("codex-cli", false), { kind: "signed-out", reason: "Not approved." });
  const cancelled = (provider: CloudCliKind, change: Partial<MachineAccountSignIn> = {}) => machineAccountEnding(ended(provider, { outcome: "skipped", message: "x", ...change }));
  assert.deepEqual(cancelled("claude-code"), { kind: "silent" });
  assert.deepEqual(cancelled("claude-code", { report: report("claude-code", WORK) }), { kind: "silent" });
  assert.deepEqual(cancelled("claude-code", { report: report("claude-code", HOME) }), { kind: "switched", email: HOME }, "it had finished just before");
  assert.deepEqual(cancelled("codex-cli", { report: report("codex-cli", false) }), { kind: "signed-out", reason: "The sign-in was cancelled." });
  assert.deepEqual(cancelled("codex-cli", { report: report("codex-cli", WORK) }), { kind: "silent" }, "cancelled before the CLI started");
  assert.deepEqual(cancelled("codex-cli", { from: { signedIn: false }, report: report("codex-cli", false) }), { kind: "silent" });
  assert.deepEqual(cancelled("codex-cli", { checkError: "Offline." }), { kind: "unknown", reason: "The sign-in was cancelled. Offline." });
});

test("checks that failed after a sign-in leave the ones before, with what its end says by itself", () => {
  const before = report("codex-cli", WORK);
  const signedIn = (signIn: MachineAccountSignIn) => { const next = reportAfterSignIn(before, signIn); return next && machineAccounts(next)[0]; };
  assert.deepEqual(signedIn(ended("codex-cli", { outcome: "expired", authUrl: "https://x.example", checkError: "Offline." })), { provider: "codex-cli", signedIn: false });
  assert.deepEqual(signedIn(ended("codex-cli", { checkError: "Offline." })), { provider: "codex-cli", signedIn: true });
  assert.equal(signedIn(ended("claude-code", { outcome: "skipped" })), undefined);
});
