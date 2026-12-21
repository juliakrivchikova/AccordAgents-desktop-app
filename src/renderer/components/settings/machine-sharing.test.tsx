import assert from "node:assert/strict";
import test from "node:test";

import type { AwsWorkerOperationSnapshot, AwsWorkerStartRequest, AwsWorkerStatus } from "../../../shared/types";
import { SHARE_EVERYTHING, SHARE_NOTHING, type MachineCopyRoom } from "../../../shared/machineSharing";
import { RUNNING, mount, unmount } from "./aws-settings-page-harness.test";

// What a machine gets from this computer: asked at its first connection, the
// same for a remote VM and the AWS instance, and changed later on its page.
const VM = { id: "m-vm", name: "Alex's Mac Studio", joinedByLink: "inv-1", deviceId: "d-vm", pairingKey: "k", createdAt: "2026-12-18T00:00:00.000Z" };

test("a VM that waits for the choice offers Finish setup, which asks what it gets first and sets up with the answer", async () => {
  const ui = await mount({ status: { configured: false } as AwsWorkerStatus, listOnly: true, sharing: { sharing: SHARE_NOTHING },
    machines: { machines: [VM], status: [{ machineId: "m-vm", name: VM.name, connected: true }] } });
  assert.equal(ui.find("machines-remote-vm-m-vm-need")?.textContent, "setup needed", "its checks pass, but it is not set up until chosen");
  await ui.click(ui.find("machines-remote-vm-m-vm-finish-setup"));
  assert.match(ui.find("machine-choice")?.textContent ?? "", /What “Alex's Mac Studio” gets from this computer/);
  assert.equal(ui.bridge.calls.setUpRemoteVm, undefined, "nothing runs before the choice");
  await ui.click(ui.find("machine-choice-cancel"));
  assert.equal(ui.find("machine-choice"), null);
  assert.equal(ui.bridge.calls.setUpRemoteVm, undefined, "Cancel puts the setup off");

  await ui.click(ui.find("machines-remote-vm-m-vm-finish-setup"));
  const dialog = ui.find("machine-choice")!;
  const chosen = () => [...dialog.querySelectorAll<HTMLElement>('[data-testid="machine-choice-project"]')].map((row) => row.dataset.path);
  assert.deepEqual(chosen(), ["/Users/me/IdeaProjects/landing"], "only the newest project is chosen to start with");
  await ui.click(dialog.querySelector('[data-testid="machine-sharing-skills-toggle"]'));
  await ui.click(dialog.querySelector('button[aria-label="Do not copy landing"]'));
  await ui.click(ui.find("machine-choice-add"));
  const offered = [...document.querySelectorAll<HTMLElement>('[data-testid="machine-choice-add-list"] [role=option]')];
  assert.deepEqual(offered.map((option) => option.textContent), ["landing~/IdeaProjects/landing", "notes~/notes"], "every project of this computer, the removed one again");
  await ui.click(offered[1]!);
  assert.deepEqual(chosen(), ["/Users/me/notes"]);
  await ui.click(ui.find("machine-choice-continue"));
  assert.deepEqual(ui.bridge.calls.setUpRemoteVm, [["m-vm", { sharing: { ...SHARE_EVERYTHING, skills: false }, projects: ["/Users/me/notes"] }]]);
  assert.equal(ui.find("machine-choice"), null);
  await unmount();
});

test("the choice says what the chosen projects need on the machine, and Continue waits until they fit", async () => {
  const sizes: Record<string, number> = { "/Users/me/IdeaProjects/landing": 30_000_000_000, "/Users/me/notes": 2_000_000_000 };
  const room = async (_machineId: string, projects: string[]): Promise<MachineCopyRoom> => {
    const picked = projects.map((path) => sizes[path] ?? 0);
    return { sizes: Object.fromEntries(projects.map((path) => [path, sizes[path] ?? 0])), neededBytes: picked.reduce((sum, size) => sum + size, 0) * 2, availableBytes: 20_000_000_000 };
  };
  const ui = await mount({ status: { configured: false } as AwsWorkerStatus, listOnly: true, sharing: { sharing: SHARE_NOTHING }, room,
    machines: { machines: [VM], status: [{ machineId: "m-vm", name: VM.name, connected: true }] } });
  await ui.click(ui.find("machines-remote-vm-m-vm-finish-setup"));
  assert.match(ui.find("machine-choice-projects")?.textContent ?? "", /landing.*30\.0 GB/);
  assert.match(ui.find("machine-choice-room")?.textContent ?? "", /Not enough room on the machine: these need about 60\.0 GB while copying and it has 20\.0 GB free/);
  assert.equal(ui.find<HTMLButtonElement>("machine-choice-continue")?.disabled, true);
  await ui.click(ui.find("machine-choice-add"));
  await ui.click(document.querySelector('[data-testid="machine-choice-add-list"] [role=option]'));
  await ui.click(document.querySelector('button[aria-label="Do not copy landing"]'));
  assert.deepEqual(ui.bridge.calls.measureMachineCopyRoom?.at(-1), ["m-vm", ["/Users/me/notes"]], "measured again for what is chosen now");
  assert.match(ui.find("machine-choice-room")?.textContent ?? "", /Needs about 4\.0 GB free on the machine while copying · 20\.0 GB free there\./);
  assert.equal(ui.find<HTMLButtonElement>("machine-choice-continue")?.disabled, false);
  await unmount();
});

test("the AWS instance's setup asks what it gets once it joined; put off, its row asks again, and the answer goes on in the same attempt", async () => {
  let asked = 0;
  const answer = (request: AwsWorkerStartRequest, extra: Partial<AwsWorkerOperationSnapshot>): AwsWorkerOperationSnapshot => ({
    operationId: request.operationId, clientToken: request.clientToken, intent: request.intent, phase: "ready", message: "Done", updatedAt: new Date(Date.now() + asked).toISOString(), ...extra
  });
  // Its machine keeps the name AWS setups always gave it; the dialog names it as the page does.
  const machine = { ...VM, id: "m-aws", name: "Cloud run", awsInstanceId: "i-0943" };
  const ui = await mount({ listOnly: true, sharing: { sharing: SHARE_NOTHING }, machines: { machines: [machine], status: [] }, start: async (request) => {
    if (request.machineChoice) return { operation: answer(request, {}), status: RUNNING };
    asked += 1;
    const asking = answer(request, { phase: "needs-decision", message: "Choose what the machine gets from this computer.", machineChoice: { machineId: "m-aws" },
      setupSteps: [{ id: "sharing", state: "current", detail: "Waiting for the choice of what the machine gets…" }] });
    return { operation: asking, status: { ...RUNNING, operation: asking } };
  } });
  await ui.click(ui.find("machines-aws-finish-setup"));
  assert.match(ui.find("machine-choice")?.textContent ?? "", /What “AWS instance” gets from this computer/);
  assert.equal(ui.find("aws-setup-progress"), null, "the choice is its own window");
  await ui.click(ui.find("machine-choice-cancel"));
  assert.equal(ui.find("machine-choice"), null);
  assert.equal(ui.bridge.calls.startAwsWorker?.length, 1, "closing it sends nothing");
  await ui.click(ui.find("machines-aws-finish-setup"));
  await ui.click(ui.find("machine-choice-continue"));
  const [first, , third] = (ui.bridge.calls.startAwsWorker ?? []).map(([request]) => request as AwsWorkerStartRequest);
  assert.equal(third?.operationId, first?.operationId, "the answer continues the attempt that asked");
  assert.deepEqual(third?.machineChoice, { sharing: SHARE_EVERYTHING, projects: ["/Users/me/IdeaProjects/landing"] });
  await unmount();
});

test("a machine's page changes what it gets at once, and a refused save puts the switch back", async () => {
  let refuse = false;
  const ui = await mount({ status: { configured: false } as AwsWorkerStatus, inSettings: true, sharing: { sharing: SHARE_EVERYTHING, chosenAt: "2026-12-19T00:00:00.000Z" },
    machines: { machines: [VM], status: [{ machineId: "m-vm", name: VM.name, connected: true }] },
    saveSharing: async (_id, sharing) => { if (refuse) throw new Error("Error invoking remote method 'machines:sharing-save': Error: Machine not found."); return { sharing, chosenAt: "2026-12-19T00:01:00.000Z" }; } });
  await ui.click(ui.find("machines-remote-vm-m-vm"));
  const toggle = (item: string) => ui.find<HTMLInputElement>(`machine-sharing-${item}-toggle`);
  assert.match(ui.find("machine-sharing-skills")?.textContent ?? "", /12 skills of Claude Code, Codex and Antigravity/);
  await ui.click(toggle("environment"));
  assert.deepEqual(ui.bridge.calls.saveMachineSharing, [["m-vm", { ...SHARE_EVERYTHING, environment: false }]]);
  assert.equal(toggle("environment")?.checked, false);
  refuse = true;
  await ui.click(toggle("rules"));
  assert.equal(toggle("rules")?.checked, true, "back as it was");
  assert.match(ui.find("machine-sharing")?.textContent ?? "", /Machine not found\./);
  assert.doesNotMatch(ui.find("machine-sharing")?.textContent ?? "", /invoking remote method/);
  await unmount();
});
