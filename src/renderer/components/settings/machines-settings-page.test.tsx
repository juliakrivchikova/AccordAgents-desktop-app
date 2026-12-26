import assert from "node:assert/strict";
import test from "node:test";

import { act } from "react";
import type { AwsWorkerOperationSnapshot, AwsWorkerStartRequest, AwsWorkerStatus, HostedMachinesView, RemoteVmSetupSnapshot } from "../../../shared/types";
import { CHECKS, DISK, HOSTED_NONE, LENA_VM, RUNNING, THIS_MAC, mount, unmount } from "./aws-settings-page-harness.test";

test("Machines: This machine, then Remote with the AWS instance, whose row opens its page", async () => {
  const ui = await mount({ listOnly: true });
  assert.equal(ui.find("this-machine-model")?.textContent, "MacBook Pro");
  assert.deepEqual([...(ui.find("this-machine-specs")?.children ?? [])].map((item) => item.textContent), ["Apple M4 Pro", "48 GB RAM", "14 cores", "995 GB disk"]);
  assert.equal(ui.find("machines-tab-remote")?.getAttribute("aria-pressed"), "true", "Remote is shown first");
  assert.match(ui.find("machines-aws-state")?.textContent ?? "", /Running/);
  assert.equal(ui.find("machine-instance-settings"), null);
  await ui.click(ui.find("machines-aws"));
  assert.ok(ui.find("machine-instance-settings"), "the instance's page is today's AWS page");
  assert.equal(ui.find("machines-page"), null);
  await unmount();
});

test("Hosted shows only on a computer that can run virtual machines", async () => {
  const mac = await mount({ listOnly: true });
  await mac.click(mac.find("machines-tab-hosted"));
  assert.ok(mac.find("machines-hosted-empty"));
  assert.ok(mac.find("machines-create"), "Hosted offers Create machine");
  assert.equal(mac.find("machines-add"), null);
  await unmount();
  const other = await mount({ listOnly: true, thisMachine: { ...THIS_MAC, canHostMachines: false } });
  assert.equal(other.find("machines-tab-hosted"), null);
  assert.ok(other.find("machines-add"));
  await unmount();
});

test("Create machine on an unprepared Mac prepares it first, then takes the link and the name typed in, never a person's name", async () => {
  const ui = await mount({ listOnly: true });
  await ui.click(ui.find("machines-tab-hosted"));
  await ui.click(ui.find("machines-create"));
  assert.equal(ui.bridge.calls.prepareHostedMac?.length, 1);
  assert.ok(ui.find("hosted-prepare"));
  assert.equal(ui.find("hosted-create"), null, "not before this Mac is prepared");
  await act(async () => { for (const listener of ui.bridge.hostedPrepare) listener({ operationId: "prepare-1", phase: "done", message: "Prepared.", steps: [] }); });
  await ui.settle();
  assert.ok(ui.find("hosted-create"), "the preparation done, Create a machine opens");
  assert.equal(ui.find<HTMLButtonElement>("hosted-create-submit")?.disabled, true, "not without a link");
  await ui.type(ui.find<HTMLInputElement>("hosted-create-link"), " https://lena.example/join#secret ");
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 450)); });
  await ui.settle();
  assert.match(ui.find("hosted-create-link-ok")?.textContent ?? "", /^Link checked · the link works for 23 more hours/);
  assert.equal(ui.find<HTMLInputElement>("hosted-create-name")?.value, "", "the name is typed in, not taken from the server's owner (the User, 2026-12-20)");
  assert.equal(ui.find<HTMLButtonElement>("hosted-create-submit")?.disabled, true, "not without a name");
  await ui.type(ui.find<HTMLInputElement>("hosted-create-name"), "Studio VM");
  await ui.click(ui.find("hosted-create-submit"));
  assert.deepEqual(ui.bridge.calls.createHostedMachine?.[0]?.[0], { link: "https://lena.example/join#secret", name: "Studio VM", memoryGiB: 8, cpus: 4, diskGiB: 100 });
  assert.equal(ui.find("hosted-create"), null);
  assert.match(ui.find("hosted-creating")?.textContent ?? "", /Creating “Studio VM”/);
  assert.doesNotMatch(document.body.textContent ?? "", /Lena/);
  await unmount();
});

test("A machine on this Mac: shared memory in This machine, a page that sizes it (the disk only grows) and deletes it", async () => {
  let view: HostedMachinesView = { ...HOSTED_NONE, host: { prepared: true, missing: [], installed: true }, vms: [{ ...LENA_VM }] };
  const ui = await mount({ listOnly: true, hosted: () => view });
  assert.equal(ui.find("this-machine-memory")?.querySelector(".gen-row-desc")?.textContent, "16 GB given · 24 GB free · 8 GB kept for macOS");
  await ui.click(ui.find("machines-tab-hosted"));
  await ui.click(ui.find(`machines-hosted-${LENA_VM.id}`));
  assert.equal(ui.find("hosted-vm-state")?.textContent, "Running");
  assert.match(ui.find("hosted-vm-owner")?.textContent ?? "", /^The server from its link/);
  await ui.click(ui.find("hosted-vm-size"));
  assert.equal(ui.find<HTMLButtonElement>("hosted-resize-submit")?.disabled, true, "nothing changed yet");
  await act(async () => { ui.find("hosted-size-diskGiB")?.focus(); ui.find("hosted-size-diskGiB")?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); });
  await ui.settle();
  const disks = [...document.querySelectorAll<HTMLElement>("[role=option]")].map((item) => item.textContent?.trim());
  assert.equal(disks[0], "100 GB", "the disk only grows");
  await act(async () => { document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
  await ui.settle();
  await ui.choose(ui.find("hosted-size-memoryGiB"), "8 GB");
  await ui.click(ui.find("hosted-resize-submit"));
  assert.deepEqual(ui.bridge.calls.resizeHostedMachine?.[0]?.[0], { vmId: LENA_VM.id, memoryGiB: 8, cpus: 4, diskGiB: 100 });
  assert.equal(ui.find("hosted-resize"), null);
  await ui.click(ui.find("hosted-vm-delete"));
  view = { ...view, vms: [] };
  await ui.click(ui.find("hosted-vm-delete-dialog-confirm"));
  assert.deepEqual(ui.bridge.calls.deleteHostedMachine?.[0], [LENA_VM.id]);
  assert.ok(ui.find("machines-hosted-empty"), "back to the list, without it");
  await unmount();
});

test("Add machine does not offer a second AWS instance", async () => {
  const ui = await mount({ listOnly: true });
  await ui.click(ui.find("machines-add"));
  assert.equal(ui.find<HTMLButtonElement>("machines-add-aws")?.disabled, true);
  await unmount();
  const none = await mount({ status: { configured: false } as AwsWorkerStatus });
  await none.click(none.find("machines-add"));
  assert.equal(none.find<HTMLButtonElement>("machines-add-aws")?.disabled, false);
  await none.click(none.find("machines-add-aws"));
  assert.equal(none.find("machines-add-dialog"), null, "the choice gives way to Connect AWS");
  assert.ok(none.find("aws-connect-dialog"));
  await unmount();
  const unknown = await mount({ getStatus: () => new Promise<AwsWorkerStatus>(() => undefined) });
  await unknown.click(unknown.find("machines-add"));
  assert.equal(unknown.find<HTMLButtonElement>("machines-add-aws")?.disabled, true, "not before the app knows whether there is one");
  await unmount();
});

test("a first setup still running is not offered again: its window would stay stuck over it", async () => {
  const ui = await mount({ status: { configured: false } as AwsWorkerStatus, start: () => new Promise(() => undefined) });
  await ui.openConnect();
  await ui.click(ui.find("aws-worker-connect-start"));
  const operationId = (ui.bridge.calls.startAwsWorker?.[0]?.[0] as AwsWorkerStartRequest).operationId;
  const running: AwsWorkerOperationSnapshot = { operationId, intent: "setup", phase: "setting-up", message: "Installing…",
    updatedAt: new Date().toISOString(), setupSteps: [{ id: "instance", state: "current", detail: "Installing…" }] };
  await act(async () => { for (const listener of ui.bridge.operations) listener(running); });
  await ui.settle();
  await ui.click(ui.find("aws-setup-progress-hide"));
  await ui.click(ui.find("machines-add"));
  assert.equal(ui.find<HTMLButtonElement>("machines-add-aws")?.disabled, true);
  assert.match(ui.find("machines-add-dialog")?.textContent ?? "", /being set up/);
  await unmount();
});

test("the instance's mark is measured when Machines opens, before its page is", async () => {
  const ui = await mount({ listOnly: true, disk: { ...DISK, availableBytes: 30_000_000_000 },
    checks: { ...CHECKS, checks: CHECKS.checks.map((check) => check.id === "gh" ? { ...check, status: "fail" as const } : check) } });
  assert.equal(ui.bridge.calls.diagnoseCloudRunWorker?.length, 1, "the setup checks run from the list");
  assert.ok(ui.find("machines-aws-attention"), "something missing marks the instance");
  assert.equal(ui.find("machine-instance-settings"), null);
  await ui.click(ui.find("machines-aws"));
  assert.match(ui.find("aws-setup-meta")?.textContent ?? "", /1 of \d+ need attention/);
  assert.equal(ui.bridge.calls.diagnoseCloudRunWorker?.length, 1, "the page shows the same checks");
  await unmount();
});

test("an instance that disappears while its page is open leaves for the list, which says so", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const ui = await mount();
  assert.ok(ui.find("machine-instance-settings"));
  ui.setStatus({ configured: false, notices: ["The cloud machine no longer exists in AWS, so it was removed."] } as AwsWorkerStatus);
  await ui.tick(t, 30_000);
  assert.equal(ui.find("machine-instance-settings"), null);
  assert.match(ui.find("aws-instance-gone-notice")?.textContent ?? "", /no longer exists in AWS/);
  ui.setStatus(RUNNING);
  await unmount();
});

test("in Settings the instance's page is titled by it, with a way back to Machines", async () => {
  const ui = await mount({ inSettings: true });
  assert.equal(document.querySelector(".settings-view-head h1")?.textContent, "AWS instance");
  await ui.click(ui.find("machines-page-back"));
  assert.equal(document.querySelector(".settings-view-head h1")?.textContent, "Machines");
  assert.ok(ui.find("machines-page"));
  assert.equal(ui.find("machines-page-back"), null);
  await unmount();
});

test("Remote VM → Get link makes a new link each time it opens; the VM made with it shows in Remote", async () => {
  const joined = { id: "m-vm", name: "Alex's Mac Studio", joinedByLink: "inv-1", deviceId: "d-vm", pairingKey: "k", createdAt: "2026-12-18T00:00:00.000Z" };
  let asked = 0;
  const ui = await mount({ status: { configured: false } as AwsWorkerStatus, listOnly: true,
    machines: { machines: [joined], status: [{ machineId: "m-vm", name: joined.name, connected: true }] },
    // The second link is still being made when the dialog opens again.
    invite: () => ++asked === 1 ? Promise.resolve({ link: "https://hub.example/join#secret", expiresAt: "2026-12-19T00:00:00.000Z" }) : new Promise(() => undefined) });
  assert.equal(ui.find("machines-remote-empty"), null, "a remote VM is a machine");
  assert.equal(ui.find("machines-remote-vm-m-vm-state")?.textContent, "Connected");
  await ui.click(ui.find("machines-add"));
  await ui.click(ui.find("machines-add-remote-vm"));
  assert.equal(ui.find("machines-add-dialog"), null);
  assert.equal(ui.find<HTMLInputElement>("machines-remote-vm-link-value")?.value, "https://hub.example/join#secret");
  await ui.click(ui.find("machines-remote-vm-link-done"));
  await ui.click(ui.find("machines-add"));
  await ui.click(ui.find("machines-add-remote-vm"));
  assert.equal(ui.bridge.calls.createMachineInvite?.length, 2, "a link works once, so every opening makes a new one");
  assert.equal(ui.find<HTMLInputElement>("machines-remote-vm-link-value")?.value, "", "the used link is not offered again");
  assert.equal(ui.find<HTMLButtonElement>("machines-remote-vm-link-copy")?.disabled, true);
  await unmount();
});

test("a link the server cannot make says why, with nothing to copy", async () => {
  const ui = await mount({ listOnly: true, invite: async () => { throw new Error("Error invoking remote method 'machines:create-invite': Error: Set up the server first."); } });
  await ui.click(ui.find("machines-add"));
  await ui.click(ui.find("machines-add-remote-vm"));
  const text = ui.find("machines-remote-vm-link")?.textContent ?? "";
  assert.match(text, /Set up the server first\./);
  assert.doesNotMatch(text, /invoking remote method/);
  assert.equal(ui.find<HTMLButtonElement>("machines-remote-vm-link-copy")?.disabled, true);
  await unmount();
});

test("a remote VM's page shows its program and connection, and removes it from my machines", async () => {
  const joined = { id: "m-vm", name: "Alex's Mac Studio", joinedByLink: "inv-1", deviceId: "d-vm", pairingKey: "k", createdAt: "2026-12-18T00:00:00.000Z",
    lastSeenAt: "2026-12-18T00:01:00.000Z" };
  const ui = await mount({ inSettings: true, status: { configured: false } as AwsWorkerStatus,
    machines: { machines: [joined], status: [{ machineId: "m-vm", name: joined.name, connected: false }] } });
  await ui.click(ui.find("machines-remote-vm-m-vm"));
  assert.equal(document.querySelector(".settings-view-head h1")?.textContent, "Alex's Mac Studio");
  assert.equal(ui.find("remote-vm-state")?.textContent, "Offline");
  assert.equal(ui.find("machine-instance-settings"), null, "not the AWS page");
  await ui.click(ui.find("remote-vm-remove"));
  await ui.click(ui.find("remote-vm-remove-dialog-confirm"));
  assert.deepEqual(ui.bridge.calls.removeMachine, [[{ id: "m-vm" }]]);
  assert.ok(ui.find("machines-page"), "back to the list");
  await unmount();
});

test("a remote VM that needs sign-ins says so; Finish setup shows its steps and the sign-in that waits, which Skip ends", async () => {
  const joined = { id: "m-vm", name: "Alex's Mac Studio", joinedByLink: "inv-1", deviceId: "d-vm", pairingKey: "k", createdAt: "2026-12-18T00:00:00.000Z" };
  const running: RemoteVmSetupSnapshot = { operationId: "op-1", machineId: "m-vm", phase: "running", message: "Checking the VM…", steps: [
    { id: "connection", state: "done", detail: "Linux · arm64" }, { id: "program", state: "done", detail: "Version 1.11.24, installed when the VM was created." },
    { id: "sign-in-codex", state: "current", detail: "Starting the Codex sign-in…" }
  ] };
  const ui = await mount({ status: { configured: false } as AwsWorkerStatus, listOnly: true,
    machines: { machines: [joined], status: [{ machineId: "m-vm", name: joined.name, connected: true }] },
    vmChecks: async () => ({ ok: true, message: "Ready.", checks: [{ id: "codex", label: "Codex CLI", status: "pass" }, { id: "codex-auth", label: "Codex signed in", status: "warn" }] }),
    vmSetup: async () => running });
  assert.deepEqual(ui.bridge.calls.checkRemoteVm, [["m-vm"]], "a connected VM is checked when Machines opens");
  assert.equal(ui.find("machines-remote-vm-m-vm-need")?.textContent, "sign-ins needed");
  await ui.click(ui.find("machines-remote-vm-m-vm-finish-setup"));
  assert.deepEqual(ui.bridge.calls.setUpRemoteVm, [["m-vm"]]);
  assert.equal(ui.find("remote-vm-setup-step-sign-in-codex")?.getAttribute("data-state"), "current");
  const ask = async (authRequestId: string): Promise<void> => {
    await act(async () => { for (const listener of ui.bridge.vmSetup) listener({ ...running, authProvider: "codex-cli", authRequestId, authUrl: "https://auth.openai.com/codex/device", authCode: "ABCD-EFGH" }); });
  };
  await ask("auth-1");
  assert.equal(ui.find("remote-vm-setup-sign-in-code")?.textContent, "ABCD-EFGH");
  await ui.click(ui.find("remote-vm-setup-hide"));
  assert.equal(ui.find("remote-vm-setup"), null, "Hide leaves the setup running");
  await ask("auth-2");
  assert.ok(ui.find("remote-vm-setup"), "a new sign-in that waits on the User brings the window back");
  await ui.click(ui.find("remote-vm-setup-sign-in-skip"));
  assert.deepEqual(ui.bridge.calls.cancelCloudRunAuth, [["auth-2"]]);
  await act(async () => {
    for (const listener of ui.bridge.vmSetup) listener({ ...running, phase: "done", message: "Ready.", steps: running.steps.map((step) => ({ ...step, state: "done" as const })),
      report: { ok: true, message: "Ready.", checks: [{ id: "codex-auth", label: "Codex signed in", status: "pass" }] } });
  });
  assert.equal(ui.find("machines-remote-vm-m-vm-need"), null, "the setup's own checks clear the need");
  assert.equal(ui.find("machines-remote-vm-m-vm-finish-setup"), null);
  assert.equal(ui.find("remote-vm-setup"), null, "a window the User hid comes back only while a sign-in waits, as the AWS setup's");
  await ui.click(ui.find("machines-remote-vm-m-vm"));
  assert.ok(ui.find("remote-vm-page"), "the row still opens the VM's page");
  await unmount();
});

test("a connected VM is checked once, however often its list comes again in another order", async () => {
  const vm = (id: string) => ({ id, name: id, joinedByLink: "inv-1", deviceId: `d-${id}`, pairingKey: "k", createdAt: "2026-12-18T00:00:00.000Z" });
  const status = [{ machineId: "m-a", name: "m-a", connected: true }, { machineId: "m-b", name: "m-b", connected: true }];
  let answer!: () => void;
  const answered = new Promise<void>((resolve) => { answer = resolve; });
  const ui = await mount({ status: { configured: false } as AwsWorkerStatus, listOnly: true, machines: { machines: [vm("m-a"), vm("m-b")], status },
    vmChecks: async () => { await answered; return { ok: true, message: "Ready.", checks: [] }; } });
  for (const machines of [[vm("m-b"), vm("m-a")], [vm("m-a"), vm("m-b")], [vm("m-b"), vm("m-a")]]) {
    await act(async () => { for (const listener of ui.bridge.machineLists) listener({ machines, status }); });
    await ui.settle();
  }
  await act(async () => { answer(); });
  await ui.settle();
  assert.deepEqual(ui.bridge.calls.checkRemoteVm, [["m-a"], ["m-b"]]);
  await unmount();
});
