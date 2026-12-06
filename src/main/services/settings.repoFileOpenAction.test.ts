import assert from "node:assert/strict";
import test from "node:test";
import {
  CHAT_PARTICIPANT_REQUEST_MAX_DEPTH_DEFAULT,
  CHAT_PARTICIPANT_REQUEST_PROMPT_MAX_CHARS_DEFAULT,
  normalizeChatParticipantRequestMaxDepth,
  normalizeChatParticipantRequestPromptMaxChars
} from "../../shared/chatParticipantRequests";
import {
  DEFAULT_CHAT_PROMPT_CONTEXT,
  normalizeChatPromptContextSettings
} from "../../shared/chatPromptContext";
import {
  CLI_AGENT_RUN_TIMEOUT_DEFAULT_MS,
  normalizeCliAgentRunTimeoutMs
} from "../../shared/cliAgentRunSettings";
import type { AppSettings } from "../../shared/types";
import { SettingsService } from "./settings";
import { settingsDependencies, settingsParts, settingsWithoutFile } from "./settings/test/settingsParts";
import { normalizeBetaUpdates, normalizeRepoFileOpenAction } from "./settings/preferences/storedPreferences";

function settingsServiceWithStoredSettings(initial: Partial<AppSettings> = {}) {
  const service = settingsWithoutFile();
  let stored = {
    settingsVersion: 1,
    roundLimitDefault: 1,
    betaUpdates: false,
    cliAgentRunTimeoutMs: CLI_AGENT_RUN_TIMEOUT_DEFAULT_MS,
    chatParticipantRequestMaxDepth: CHAT_PARTICIPANT_REQUEST_MAX_DEPTH_DEFAULT,
    chatParticipantRequestPromptMaxChars: CHAT_PARTICIPANT_REQUEST_PROMPT_MAX_CHARS_DEFAULT,
    chatPromptContext: DEFAULT_CHAT_PROMPT_CONTEXT,
    providers: [],
    chatRoleConfigs: [],
    chatBehaviorRules: [],
    chatSavedPrompts: [],
    chatParticipantConfigs: [],
    chatParticipantSeedState: {},
    ...initial
  };

  settingsParts(service).settingsStore.readStored = async () => stored;
  settingsParts(service).settingsStore.writeStored = async (next: typeof stored) => {
    stored = next;
  };
  settingsParts(service).publicSettings.getPublicSettings = async () => ({
    roundLimitDefault: stored.roundLimitDefault,
    betaUpdates: normalizeBetaUpdates(stored.betaUpdates),
    crashReports: true,
    crashReportsNotice: false,
    claudeSilentTurnReminderEveryMinute: true,
    cliAgentRunTimeoutMs: normalizeCliAgentRunTimeoutMs(stored.cliAgentRunTimeoutMs),
    chatParticipantRequestMaxDepth: normalizeChatParticipantRequestMaxDepth(stored.chatParticipantRequestMaxDepth),
    chatParticipantRequestPromptMaxChars: normalizeChatParticipantRequestPromptMaxChars(stored.chatParticipantRequestPromptMaxChars),
    chatAutoWatchWakeLimit: 20,
    chatPromptContext: normalizeChatPromptContextSettings(stored.chatPromptContext),
    cloudRuns: { mode: "local" } as any,
    mobileControl: {} as any,
    providers: stored.providers,
    cliProviderHosts: [],
    chatRoleConfigs: stored.chatRoleConfigs,
    chatBehaviorRules: stored.chatBehaviorRules,
    chatSavedPrompts: stored.chatSavedPrompts,
    chatParticipantConfigs: stored.chatParticipantConfigs,
    chatCustomAvatars: [],
    chatParticipantSeedState: stored.chatParticipantSeedState,
    repoFileOpenAction: normalizeRepoFileOpenAction(stored.repoFileOpenAction)
  });

  return { service, stored: () => stored };
}

test("setRepoFileOpenAction accepts detected editors and preserves legacy intellij-idea", async () => {
  const { service, stored } = settingsServiceWithStoredSettings();

  for (const action of ["intellij-idea", "cursor", "webstorm", "zed", "xcode", "panel", "open", "reveal"] as const) {
    const settings = await service.setRepoFileOpenAction(action);
    assert.equal(stored().repoFileOpenAction, action);
    assert.equal(settings.repoFileOpenAction, action);
  }
});

test("setRepoFileOpenAction clears invalid file open actions", async () => {
  const { service, stored } = settingsServiceWithStoredSettings();

  const settings = await service.setRepoFileOpenAction("idea" as any);

  assert.equal(stored().repoFileOpenAction, undefined);
  assert.equal(settings.repoFileOpenAction, undefined);
});

async function settingsOnDisk(contents: Record<string, unknown>) {
  const { mkdtemp, readFile, writeFile } = await import("node:fs/promises");
  const os = await import("node:os");
  const path = await import("node:path");
  const dir = await mkdtemp(path.join(os.tmpdir(), "aa-file-open-settings-"));
  const file = path.join(dir, "settings.json");
  await writeFile(file, JSON.stringify({ settingsVersion: 1, roundLimitDefault: 1, providers: [], ...contents }));
  const make = () => {
    const service = new SettingsService();
    settingsDependencies(service).settingsPath = file;
    return service;
  };
  return { make, read: async () => JSON.parse(await readFile(file, "utf8")) };
}

test("fresh install defaults to side panel and keeps Ask every time across restarts", async () => {
  const disk = await settingsOnDisk({});
  const first = await disk.make().getPublicSettings();
  assert.equal(first.repoFileOpenAction, "panel");

  await disk.make().setRepoFileOpenAction(null);
  assert.equal((await disk.read()).repoFileOpenPanelMigrated, true);
  const afterAsk = await disk.make().getPublicSettings();
  assert.equal(afterAsk.repoFileOpenAction, undefined);
});

test("legacy settings with saved editor and obsolete repoFileExternalOpenAction load cleanly", async () => {
  const disk = await settingsOnDisk({
    repoFileOpenAction: "intellij-idea",
    repoFileExternalOpenAction: "open"
  });

  const loaded = await disk.make().getPublicSettings();
  assert.equal(loaded.repoFileOpenAction, "intellij-idea");
  assert.equal("repoFileExternalOpenAction" in loaded, false);
});
