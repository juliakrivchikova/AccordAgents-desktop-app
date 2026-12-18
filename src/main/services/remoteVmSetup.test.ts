import assert from "node:assert/strict";
import test from "node:test";
import type { MachineMaintenanceOperation } from "../../shared/machineMaintenance";
import type { CloudCliKind, CloudRunWorkerCheck, CloudRunWorkerCheckId, CloudRunWorkerDoctorReport, CloudRunWorkerSetupProgress, RemoteVmSetupSnapshot } from "../../shared/types";
import { RemoteVmSetup } from "./remoteVmSetup";

const check = (id: CloudRunWorkerCheckId, status: CloudRunWorkerCheck["status"]): CloudRunWorkerCheck => ({ id, label: id, status });
const report = (checks: CloudRunWorkerCheck[]): CloudRunWorkerDoctorReport =>
  ({ ok: !checks.some((item) => item.status === "fail"), message: checks.some((item) => item.status === "fail") ? "Not ready." : "Ready.", checks });

/** A remote VM whose machine answers each operation as the test says. */
function stand(answers: { checks: CloudRunWorkerDoctorReport[]; tools?: CloudRunWorkerDoctorReport; signIn?: Partial<Record<CloudCliKind, "completed" | "skipped">>; connected?: boolean }) {
  const asked: string[] = [];
  const frames: RemoteVmSetupSnapshot[] = [];
  const checks = [...answers.checks];
  const setup = new RemoteVmSetup({
    link: () => ({
      isMachineConnected: () => answers.connected ?? true,
      operateMachine: async (_machineId: string, operation: MachineMaintenanceOperation) => {
        asked.push(operation.op);
        if (operation.op === "checks") return checks.length > 1 ? checks.shift() : checks[0];
        if (operation.op === "tools.setup") return answers.tools;
        throw new Error(`unexpected ${operation.op}`);
      }
    }),
    signIns: {
      run: async (_machineId: string, provider: CloudCliKind, publish: (progress: CloudRunWorkerSetupProgress) => void | Promise<unknown>) => {
        asked.push(`sign-in:${provider}`);
        await publish({ stage: "codex-auth", message: "Enter the code.", authProvider: provider, authRequestId: `auth-${provider}`, authUrl: "https://example.com/device", authCode: "ABCD" });
        const outcome = answers.signIn?.[provider] ?? "completed";
        return { outcome, message: outcome === "completed" ? "Signed in." : `${provider} sign-in skipped.` };
      }
    },
    machine: async (machineId) => ({ id: machineId, name: "VM", deviceId: "d", pairingKey: "p", createdAt: "", lastHello: { deviceId: "d", machineName: "VM", appVersion: "1.11.24", platform: "linux-arm64", providers: [] } }),
    scope: async () => ({ providers: ["codex-cli", "claude-code"] }),
    publish: (snapshot) => { frames.push(snapshot); }
  });
  const ended = async (): Promise<RemoteVmSetupSnapshot> => {
    for (let index = 0; index < 100 && frames.at(-1)?.phase === "running"; index++) await new Promise((resolve) => setTimeout(resolve, 0));
    return frames.at(-1)!;
  };
  return { setup, asked, frames, ended };
}

test("Finish setup signs in only the agents not signed in on the VM, each skippable, and ends with checks for its row", async () => {
  const before = report([check("codex", "pass"), check("codex-auth", "warn"), check("claude", "pass"), check("claude-auth", "warn")]);
  const after = report([check("codex", "pass"), check("codex-auth", "warn"), check("claude", "pass"), check("claude-auth", "pass")]);
  const s = stand({ checks: [before, after], signIn: { "codex-cli": "skipped" } });
  const first = s.setup.start("vm-1");
  assert.equal(s.setup.start("vm-1").operationId, first.operationId, "a second Finish setup shows the one that runs");
  const end = await s.ended();
  assert.deepEqual(s.asked, ["checks", "sign-in:codex-cli", "sign-in:claude-code", "checks"]);
  assert.equal(end.phase, "done");
  assert.deepEqual(end.steps.map((step) => [step.id, step.state]), [
    ["connection", "done"], ["program", "done"], ["sign-in-codex", "skipped"], ["sign-in-claude", "done"]
  ]);
  assert.match(end.message, /Codex is not signed in/);
  assert.equal(end.report, after);
  assert.equal(end.authUrl, undefined, "no sign-in waits once it ended");
  assert.ok(s.frames.some((frame) => frame.authCode === "ABCD" && frame.steps.find((step) => step.id === "sign-in-codex")?.state === "current"));
});

test("missing tools are installed first; when they cannot be, nobody is asked to sign in", async () => {
  const before = report([check("codex", "fail"), check("codex-auth", "warn")]);
  const s = stand({ checks: [before], tools: report([check("codex", "fail")]) });
  s.setup.start("vm-1");
  const end = await s.ended();
  assert.deepEqual(s.asked, ["checks", "tools.setup"]);
  assert.equal(end.phase, "error");
  assert.equal(end.steps.find((step) => step.id === "tools")?.state, "failed");
  assert.equal(end.steps.find((step) => step.id === "sign-in-codex")?.state, "pending");
});

test("a VM not connected now says so on its connection step and asks the machine nothing", async () => {
  const s = stand({ checks: [report([])], connected: false });
  s.setup.start("vm-1");
  const end = await s.ended();
  assert.deepEqual(s.asked, []);
  assert.equal(end.phase, "error");
  assert.equal(end.steps[0]?.state, "failed");
  assert.match(end.message, /not connected/);
});
