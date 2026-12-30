import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { SettingsService } from "./settings";
import { createSettingsModules } from "./settings/modules";
import { settingsDependencies, settingsParts, settingsWithoutFile } from "./settings/test/settingsParts";
import { normalizeAwsWorkerOperation } from "./settings/aws/storedAws";

test("the chosen language survives a restart and a later settings write", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "accord-language-"));
  try {
    const open = () => createSettingsModules({ options: { profileHome: dir }, settingsPath: path.join(dir, "settings.json") });
    await open().appPreferences.setLanguage("zh-TW");
    const restarted = open();
    assert.equal(await restarted.appPreferences.getLanguage(), "zh-TW");
    await restarted.appPreferences.setBetaUpdates(true);
    assert.equal((await open().publicSettings.getPublicSettings()).language, "zh-TW");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("concurrent AWS progress and settings updates persist one merged state", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "accord-settings-atomic-"));
  try {
    const service = settingsWithoutFile();
    settingsDependencies(service).settingsPath = path.join(dir, "settings.json");
    settingsParts(service).settingsStore.storedWriteQueue = Promise.resolve();
    settingsParts(service).settingsStore.storedState = {
      settingsVersion: 1,
      roundLimitDefault: 1,
      providers: [],
      cloudRunsMode: "aws",
      cloudRuns: {
        enabled: true,
        mode: "aws",
        worker: {},
        hasAwsCredentials: false,
        awsInstanceType: "t3.small",
        awsRootVolumeSizeGb: 8,
        maxRuntimeMs: 86_400_000,
        pollIntervalMs: 2_500
      }
    };
    await Promise.all([
      service.saveAwsWorkerOperation({
        operationId: "op-atomic",
        clientToken: "token-atomic",
        phase: "setting-up",
        message: "Installing",
        updatedAt: "2026-07-10T00:00:00.000Z"
      }),
      service.saveCloudRunsSettings({ awsRootVolumeSizeGb: 32 })
    ]);
    const stored = JSON.parse(await readFile(settingsDependencies(service).settingsPath, "utf8"));
    assert.equal(stored.awsWorkerOperation.operationId, "op-atomic");
    assert.equal(stored.cloudRuns.awsRootVolumeSizeGb, 32);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("stored setup steps that are not steps are dropped, so the AWS page can read the rest", () => {
  const service = settingsWithoutFile();
  const operation = normalizeAwsWorkerOperation({
    operationId: "op", phase: "error", message: "m", updatedAt: "t",
    setupSteps: [{ id: "instance", state: "done" }, { id: "bogus", state: "done" }, null, { id: "tools", state: "weird" }, { id: "program", state: "failed", detail: 3 },
      { id: "sharing", state: "done", detail: "CLAUDE.md, skills" }, { id: "projects", state: "current" }]
  });
  // The first machine's choice stays in the steps after a reopen (mockup H2).
  assert.deepEqual(operation!.setupSteps, [{ id: "instance", state: "done" }, { id: "sharing", state: "done", detail: "CLAUDE.md, skills" }, { id: "projects", state: "current" }]);
  assert.equal(normalizeAwsWorkerOperation({ operationId: "op", phase: "error", message: "m", updatedAt: "t", setupSteps: "x" })!.setupSteps, undefined);
});
