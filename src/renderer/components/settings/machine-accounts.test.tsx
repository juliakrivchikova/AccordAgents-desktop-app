import assert from "node:assert/strict";
import test from "node:test";

import { act } from "react";
import type { AwsWorkerStatus, CloudCliKind, CloudRunWorkerDoctorReport, MachineAccountSignIn } from "../../../shared/types";
import { RUNNING, mount, unmount } from "./aws-settings-page-harness.test";

const WORK = "work@example.com";
const HOME = "home@example.com";
const PAGE = { authRequestId: "auth-1", authUrl: "https://auth.example/device", authCode: "K7QF-2M9D" };
const VM = { id: "m-vm", name: "Studio VM", joinedByLink: "inv-1", deviceId: "d-vm", pairingKey: "k", createdAt: "2026-12-18T00:00:00.000Z" };

function report(accounts: Partial<Record<"claude" | "codex" | "grok", string | false>>): CloudRunWorkerDoctorReport {
  return { ok: true, message: "", checks: Object.entries(accounts).flatMap(([id, account]) => [
    { id: id as "claude", label: "", status: "pass" as const },
    { id: `${id}-auth` as "claude-auth", label: "", status: account ? "pass" as const : "warn" as const, ...(account ? { account } : {}) }
  ]) };
}

/** The VM's page, with its agents on the work account. */
async function vmPage(options: Parameters<typeof mount>[0] = {}, connected = true) {
  const ui = await mount({ status: { configured: false } as AwsWorkerStatus, listOnly: true,
    machines: { machines: [VM], status: [{ machineId: "m-vm", name: VM.name, connected }] },
    vmChecks: async () => report({ claude: WORK, codex: WORK, grok: WORK }), ...options });
  await ui.click(ui.find("machines-remote-vm-m-vm"));
  let last: MachineAccountSignIn | undefined;
  /** The next state of the sign-in the page asked for last. */
  const say = async (change: Partial<MachineAccountSignIn>): Promise<void> => {
    const asked = ui.bridge.calls.signInMachineAccount ?? [];
    const id = `sign-in-${asked.length}`;
    last = { ...(last?.id === id ? last : { ...(asked.at(-1)![0] as MachineAccountSignIn), id, phase: "running", message: "" }), ...change };
    await act(async () => { for (const listener of [...ui.bridge.accounts]) listener(last!); });
    await ui.settle();
  };
  const row = (provider: CloudCliKind): string => ui.find(`machine-account-${provider}`)?.textContent ?? "";
  const press = (provider: CloudCliKind) => ui.click(ui.find(`machine-account-${provider}-action`));
  return { ui, say, row, press };
}

test("Claude Code: the code goes to the sign-in that asked, and the row and window say the new account", async () => {
  const { ui, say, row, press } = await vmPage();
  assert.match(row("claude-code"), /Signed in as work@example\.com/);
  await press("claude-code");
  assert.deepEqual(ui.bridge.calls.signInMachineAccount, [[{ machineId: "m-vm", provider: "claude-code", from: { signedIn: true, email: WORK } }]]);
  assert.equal(ui.find<HTMLButtonElement>("machine-sign-in-open")?.disabled, true, "no page yet");
  await say({ ...PAGE, authCode: undefined });
  await ui.type(ui.find("machine-sign-in-dialog")!.querySelector<HTMLInputElement>("input"), "abc#state");
  await ui.click(ui.find("machine-sign-in-finish"));
  assert.deepEqual(ui.bridge.calls.submitCloudRunAuthCode, [[{ requestId: "auth-1", code: "abc#state" }]]);
  await say({ phase: "ended", outcome: "completed", report: report({ claude: HOME, codex: WORK, grok: WORK }) });
  assert.equal(ui.find("machine-sign-in-dialog"), null);
  assert.match(ui.find("machine-account-result")?.textContent ?? "", /Claude Code account switched.*home@example\.com/);
  assert.match(row("claude-code"), /Signed in as home@example\.com/);
  await ui.click(ui.find("machine-account-done"));
  assert.equal(ui.find("machine-account-result"), null);
  await unmount();
});

test("Codex asks first, is signed out once its page is there, and stays so when the sign-in is cancelled; Try again compares with the first account", async () => {
  const { ui, say, row, press } = await vmPage();
  await press("codex-cli");
  assert.equal(ui.bridge.calls.signInMachineAccount, undefined, "nothing is signed out before it is confirmed");
  await ui.click(ui.find("machine-account-confirm-confirm"));
  assert.match(row("codex-cli"), /Signed in as/);
  await say(PAGE);
  assert.match(row("codex-cli"), /Not signed in/);
  assert.equal(ui.find("machine-sign-in-code")?.textContent, "K7QF-2M9D");
  await act(async () => { document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
  assert.equal(ui.bridge.calls.cancelCloudRunAuth, undefined, "only Cancel ends a sign-in");
  await ui.click(ui.find("machine-sign-in-cancel"));
  assert.deepEqual(ui.bridge.calls.cancelCloudRunAuth, [["auth-1"]]);
  await say({ phase: "ended", outcome: "skipped", report: report({ claude: WORK, codex: false, grok: WORK }) });
  assert.match(ui.find("machine-account-result")?.textContent ?? "", /Codex is signed out on the VM.*cancelled/);
  await ui.click(ui.find("machine-account-retry"));
  assert.deepEqual((ui.bridge.calls.signInMachineAccount?.[1]?.[0] as MachineAccountSignIn).from, { signedIn: true, email: WORK });
  await say({ phase: "ended", outcome: "completed", report: report({ claude: WORK, codex: WORK, grok: WORK }) });
  assert.match(ui.find("machine-account-result")?.textContent ?? "", /The account is the same/);
  await unmount();
});

test("the window can be closed while the account is read, and the row still takes what the machine says", async () => {
  const { ui, say, row, press } = await vmPage();
  await press("grok-cli");
  await say(PAGE);
  await say({ phase: "checking", message: "Checking the account…" });
  assert.equal(Boolean(ui.find("machine-sign-in-cancel")), false, "nothing is left to cancel");
  await ui.click(ui.find("machine-sign-in-close"));
  assert.equal(Boolean(ui.find("machine-sign-in-dialog")), false);
  await say({ phase: "ended", outcome: "completed", report: report({ claude: WORK, codex: WORK, grok: HOME }) });
  assert.equal(Boolean(ui.find("machine-account-result")), false);
  assert.match(row("grok-cli"), /Signed in as home@example\.com/);
  await unmount();
});

test("an instance that could not be checked says why in Accounts", async () => {
  const machines = { machines: [{ ...VM, id: "m-aws", joinedByLink: undefined, awsInstanceId: RUNNING.handle?.instanceId }], status: [] };
  const ui = await mount({ machines, checks: { ok: false, message: "The instance's machine is not connected.", checks: [] } });
  await ui.settle();
  assert.match(ui.find("machine-accounts")?.textContent ?? "", /The instance's machine is not connected\./);
  assert.doesNotMatch(ui.find("aws-setup")?.textContent ?? "", /ready/);
  await unmount();
});

test("a cancelled Grok sign-in closes its window and leaves the row as it was", async () => {
  const { ui, say, row, press } = await vmPage();
  await press("grok-cli");
  await say(PAGE);
  assert.match(row("grok-cli"), /Signed in as work@example\.com/, "it stays signed in meanwhile");
  await ui.click(ui.find("machine-sign-in-cancel"));
  await say({ phase: "ended", outcome: "skipped" });
  assert.equal(ui.find("machine-sign-in-dialog"), null);
  assert.equal(ui.find("machine-account-result"), null);
  assert.match(row("grok-cli"), /Signed in as work@example\.com/);
  await unmount();
});

test("a page opened while a sign-in runs shows it; a VM that is not connected offers none", async () => {
  const running: MachineAccountSignIn = { id: "before", machineId: "m-vm", provider: "grok-cli", from: { signedIn: true, email: WORK }, phase: "running", message: "", ...PAGE };
  const opened = await vmPage({ accountSignIns: [running] });
  assert.equal(opened.ui.find("machine-sign-in-code")?.textContent, "K7QF-2M9D");
  await unmount();
  const offline = await vmPage({}, false);
  assert.equal(offline.ui.find("machine-accounts"), null);
  await unmount();
});

test("the AWS page takes the account of a sign-in that ended while it was closed", async () => {
  const machines = { machines: [{ ...VM, id: "m-aws", joinedByLink: undefined, awsInstanceId: RUNNING.handle?.instanceId }], status: [] };
  const ended: MachineAccountSignIn = { id: "before", machineId: "m-aws", provider: "claude-code", from: { signedIn: true, email: WORK }, phase: "ended", message: "",
    outcome: "completed", endedAt: Date.now() + 60_000, report: report({ claude: HOME }) };
  const ui = await mount({ machines, checks: report({ claude: WORK }), accountSignIns: [ended] });
  await ui.settle();
  assert.match(ui.find("machine-account-claude-code")?.textContent ?? "", /home@example\.com/);
  assert.equal(ui.find("machine-account-result"), null, "its window is not shown again");
  await unmount();
});
