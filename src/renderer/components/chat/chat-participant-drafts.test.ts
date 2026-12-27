import assert from "node:assert/strict";
import test from "node:test";

import type { AgentHealth, AppSettings, ChatRoleConfig, CliProviderHost } from "../../../shared/types";
import { defaultChatAgentPermissions } from "../../../shared/agentPermissions";
import { participantOptionInvalidReason, validateChatCliAgents } from "./chat-cli-readiness";
import {
  addableSavedParticipantConfigs,
  chatCliProviderLabel,
  chatConfigProviderLabel,
  chatModelDefaultLabel,
  chatProviderOptionId,
  chatProviderOptionPatch,
  chatProviderOptions,
  normalizeChatParticipantDraftForSettings,
  updateChatParticipantDraft,
  validateChatStartupDrafts,
  type ChatParticipantDraft
} from "./chat-participant-drafts";

const ROLE: ChatRoleConfig = {
  id: "engineer",
  label: "Software Engineer",
  instructions: "Build.",
  version: 1,
  updatedAt: "2026-09-17T00:00:00.000Z"
};

const ZAI: CliProviderHost = {
  id: "host-zai",
  label: "Z.ai GLM",
  cli: "claude-code",
  vendor: "zai",
  baseUrl: "https://api.z.ai/api/anthropic",
  hasApiKey: true,
  updatedAt: "2026-09-17T00:00:00.000Z"
};

const ZAI_CODEX: CliProviderHost = { ...ZAI, id: "host-zai-codex", label: "Z.ai GLM · Codex", cli: "codex-cli", baseUrl: "https://api.z.ai/api/v1" };

const SETTINGS = {
  providers: [
    { kind: "codex-cli", label: "Codex CLI", enabled: true, model: "gpt-5.5" },
    { kind: "claude-code", label: "Claude Code", enabled: true, model: "opus" }
  ],
  chatRoleConfigs: [ROLE],
  chatBehaviorRules: [],
  cliProviderHosts: [ZAI, ZAI_CODEX]
} as unknown as AppSettings;

function draft(patch: Partial<ChatParticipantDraft> = {}): ChatParticipantDraft {
  return {
    handle: "drew-claude-engineer",
    roleConfigId: ROLE.id,
    behaviorRuleIds: [],
    kind: "claude-code",
    model: "opus",
    agentMode: "default",
    permissions: defaultChatAgentPermissions(),
    remoteExecution: "local",
    skipToolchainPreflight: false,
    autoWatch: false,
    ...patch
  };
}

test("a new chat without its main session's role says so in words that name no main session", () => {
  const reason = validateChatStartupDrafts([], [ROLE], []);
  assert.equal(reason, "The role new chats start with is missing from Settings. Restart the app and try again.");
  assert.doesNotMatch(reason ?? "", /main session/i);
});

test("the provider picker lists built-in CLIs first, then every added provider whose CLI is offered", () => {
  const options = chatProviderOptions(["codex-cli", "claude-code", "gemini-cli"], [ZAI, ZAI_CODEX]);
  assert.deepEqual(options.map((option) => option.id), ["codex-cli", "claude-code", "gemini-cli", "host:host-zai", "host:host-zai-codex"]);
  assert.equal(options.find((option) => option.id === "host:host-zai")?.label, "Z.ai GLM");
  assert.deepEqual(chatProviderOptions(["codex-cli"], [ZAI, ZAI_CODEX]).map((option) => option.id), ["codex-cli", "host:host-zai-codex"]);
  assert.equal(chatProviderOptionId("claude-code", ZAI.id), "host:host-zai");
  assert.equal(chatProviderOptionId("claude-code", undefined), "claude-code");
});

test("picking a provider option resolves to kind + binding; unknown bindings fall back to the current kind", () => {
  const plain = draft();
  assert.deepEqual(chatProviderOptionPatch("host:host-zai", plain, [ZAI]), { kind: "claude-code", hostId: ZAI.id });
  assert.deepEqual(chatProviderOptionPatch("host:host-zai-codex", plain, [ZAI, ZAI_CODEX]), { kind: "codex-cli", hostId: ZAI_CODEX.id });
  assert.deepEqual(chatProviderOptionPatch("claude-code", plain, [ZAI]), { kind: "claude-code", hostId: undefined });
  assert.deepEqual(chatProviderOptionPatch("codex-cli", plain, [ZAI]), { kind: "codex-cli", hostId: undefined });
  assert.deepEqual(chatProviderOptionPatch("host:gone", plain, [ZAI]), { kind: "claude-code", hostId: undefined });
  assert.deepEqual(chatProviderOptionPatch("bogus", plain, [ZAI]), { kind: "claude-code", hostId: undefined });
});

test("binding to and unbinding from an added provider moves model and generated handle to the right side", () => {
  const plain = draft();
  const glm = updateChatParticipantDraft(plain, SETTINGS, chatProviderOptionPatch("host:host-zai", plain, [ZAI]));
  assert.equal(glm.hostId, ZAI.id);
  assert.equal(glm.model, "glm-5.3");
  assert.match(glm.handle, /^[a-z]+-glm-engineer$/);

  const back = updateChatParticipantDraft(glm, SETTINGS, chatProviderOptionPatch("claude-code", glm, [ZAI]));
  assert.equal(back.hostId, undefined);
  assert.equal(back.model, "opus");
  assert.match(back.handle, /^[a-z]+-claude-engineer$/);

  // A custom handle and an explicit model in the same patch both survive.
  const custom = updateChatParticipantDraft(draft({ handle: "my-bot" }), SETTINGS, { ...chatProviderOptionPatch("host:host-zai", plain, [ZAI]), model: "glm-5.2" });
  assert.equal(custom.handle, "my-bot");
  assert.equal(custom.model, "glm-5.2");

  // Switching the CLI drops a binding that does not run through it.
  const codex = updateChatParticipantDraft(glm, SETTINGS, { kind: "codex-cli" });
  assert.equal(codex.hostId, undefined);
  assert.equal(codex.model, "gpt-5.5");

  // A binding to a provider that no longer exists survives unrelated edits (the
  // editor shows it as removed and asks for a new provider) and clears as soon
  // as the user picks a provider or CLI.
  const stale = updateChatParticipantDraft(draft({ hostId: "gone" }), SETTINGS, { model: "opus" });
  assert.equal(stale.hostId, "gone");
  assert.equal(updateChatParticipantDraft(draft({ hostId: "gone" }), SETTINGS, { kind: "codex-cli" }).hostId, undefined);
  assert.equal(updateChatParticipantDraft(draft({ hostId: "gone" }), SETTINGS, chatProviderOptionPatch("claude-code", plain, [ZAI])).hostId, undefined);
});

test("a member moved to an added provider runs on this computer, wherever it was set to run", () => {
  const places: Array<Partial<ChatParticipantDraft>> = [{ homeMachineId: "m-1" }, { remoteExecution: "remote", cloudRun: { instanceId: "i-1" } }];
  for (const place of places) {
    const placed = draft(place);
    const glm = updateChatParticipantDraft(placed, SETTINGS, chatProviderOptionPatch("host:host-zai", placed, [ZAI]));
    assert.deepEqual([glm.hostId, glm.homeMachineId, glm.cloudRun, glm.remoteExecution], [ZAI.id, undefined, undefined, "local"]);
    const codex = updateChatParticipantDraft(placed, SETTINGS, { kind: "codex-cli" });
    assert.deepEqual([codex.homeMachineId, codex.cloudRun], [placed.homeMachineId, placed.cloudRun], "another CLI stays where it was");
  }
});

test("removed-provider bindings read as such in preset views", () => {
  assert.equal(chatConfigProviderLabel(draft({ hostId: ZAI.id }), [ZAI]), "Z.ai GLM");
  assert.equal(chatConfigProviderLabel(draft({ hostId: "gone" }), [ZAI]), "Removed provider");
  assert.equal(chatConfigProviderLabel(draft(), [ZAI]), "Claude Code");
});

test("labels follow the provider", () => {
  assert.equal(chatCliProviderLabel("claude-code", "Z.ai GLM"), "Z.ai GLM");
  assert.equal(chatCliProviderLabel("claude-code"), "Claude Code");
  assert.equal(chatCliProviderLabel("claude-code", "  "), "Claude Code");
  assert.equal(chatModelDefaultLabel("claude-code", ZAI), "GLM-5.3 (default)");
  assert.equal(chatModelDefaultLabel("claude-code"), "Claude Code setting");
  // First-party vendors keep the CLI's own default; a host for another CLI is ignored.
  assert.equal(chatModelDefaultLabel("claude-code", { ...ZAI, vendor: "anthropic" }), "Claude Code setting");
  assert.equal(chatModelDefaultLabel("codex-cli", ZAI), "Codex CLI setting");
});

test("a blank bound draft normalized for settings gets the vendor default model and a vendor handle", () => {
  const normalized = normalizeChatParticipantDraftForSettings(draft({ handle: "", model: undefined, hostId: ZAI.id }), SETTINGS);
  assert.equal(normalized.model, "glm-5.3");
  assert.match(normalized.handle, /-glm-/);
  assert.equal(normalized.hostId, ZAI.id);
});

test("readiness: a bound member passes when its CLI is installed but not signed in; a keyless or missing provider does not", () => {
  const agents: AgentHealth[] = [
    { kind: "claude-code", label: "Claude Code", installed: true, detection: "detected", runnable: "ready", authentication: "required" }
  ];
  const providers = [{ kind: "claude-code" as const, enabled: true }];
  assert.equal(validateChatCliAgents([draft({ hostId: ZAI.id })], agents, providers, [ZAI]), undefined);
  assert.match(validateChatCliAgents([draft()], agents, providers, [ZAI]) ?? "", /sign/i);
  assert.match(validateChatCliAgents([draft({ hostId: ZAI.id })], agents, providers, [{ ...ZAI, hasApiKey: false }]) ?? "", /Z\.ai GLM has no API key/);
  assert.match(validateChatCliAgents([draft({ hostId: "gone" })], agents, providers, [ZAI]) ?? "", /no longer exists/);
});

test("a member whose CLI here is not signed in can be added to run on a machine or in the cloud, and not to run here", () => {
  const agents: AgentHealth[] = [
    { kind: "claude-code", label: "Claude Code", installed: true, detection: "detected", runnable: "ready", authentication: "required" }
  ];
  const member = { id: "member-1", handle: "claude", roleConfigId: ROLE.id, kind: "claude-code", model: "opus", remoteExecution: "local" };
  const cloudMember = { ...member, id: "member-2", handle: "cloud-claude", cloudRun: { target: "aws" } };
  const settings = { ...SETTINGS, chatParticipantConfigs: [member, cloudMember] } as unknown as AppSettings;
  const [local, cloud] = addableSavedParticipantConfigs(settings, agents, new Set());
  assert.ok(local.localCliReason && cloud.localCliReason);
  assert.equal(participantOptionInvalidReason(local), local.localCliReason);
  assert.equal(local.invalidReason, local.localCliReason, "the picker and the @mention list agree");
  assert.equal(participantOptionInvalidReason(local, { cloudRun: { target: "aws" } }), undefined, "picked to run in the cloud");
  assert.equal(participantOptionInvalidReason(local, { homeMachineId: "machine-1", cloudRun: undefined }), undefined, "picked to run on a machine");
  assert.equal(participantOptionInvalidReason(cloud), undefined, "saved to run in the cloud");
  assert.equal(participantOptionInvalidReason(cloud, { cloudRun: undefined, homeMachineId: undefined, remoteExecution: "local" }), cloud.localCliReason,
    "a cloud member picked to run here needs this computer's CLI");
  const noRole = addableSavedParticipantConfigs({ ...settings, chatRoleConfigs: [] } as unknown as AppSettings, agents, new Set())[0];
  assert.ok(participantOptionInvalidReason(noRole, { cloudRun: { target: "aws" } }), "a broken member stays blocked wherever it runs");
  // Moved off this computer, a member on a keyless or deleted provider would run as the built-in CLI.
  for (const hostId of ["host-keyless", "host-deleted"]) {
    const bound = { ...member, id: hostId, handle: hostId, hostId };
    const hosts = [{ ...ZAI, id: "host-keyless", hasApiKey: false }];
    const [option] = addableSavedParticipantConfigs({ ...settings, chatParticipantConfigs: [bound], cliProviderHosts: hosts } as unknown as AppSettings, agents, new Set());
    assert.ok(participantOptionInvalidReason(option, { cloudRun: { target: "aws" } }), hostId);
  }
});
