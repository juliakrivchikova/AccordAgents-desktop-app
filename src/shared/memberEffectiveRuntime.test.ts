import assert from "node:assert/strict";
import test from "node:test";
import { MEMBER_DEFAULT_EFFORT_LABEL, memberEffectiveModel, memberEffectiveReasoningEffort, memberRuntimeLine } from "./memberEffectiveRuntime";
import type { NewChatProviderOffer } from "./newChat";
import type { ChatParticipant } from "./types";

type Member = Pick<ChatParticipant, "kind" | "model" | "reasoningEffort" | "agentMode" | "permissions" | "hostId" | "hostVendor" | "homeMachineId">;

const codexPlan: Member = { kind: "codex-cli", model: "gpt-6.2-astra", reasoningEffort: "high", agentMode: "default", permissions: { cliApprovals: true, codexPlanMode: true } as never };
const grokOld: Member = { kind: "grok-cli", model: "grok-4.5", reasoningEffort: "xhigh", agentMode: "default", permissions: { cliApprovals: true } as never };
const glm: Member = { kind: "claude-code", agentMode: "default", permissions: { cliApprovals: true } as never, hostId: "zai-host", hostVendor: "zai" };

test("what a member runs at is its launch's: Codex's Plan takes Codex's own effort, Grok skips an effort its model lacks, Z.ai runs its default model", () => {
  assert.equal(memberEffectiveReasoningEffort(codexPlan), undefined);
  assert.equal(memberEffectiveReasoningEffort({ ...codexPlan, permissions: { cliApprovals: true } as never }), "high", "out of Plan its own");
  assert.equal(memberEffectiveReasoningEffort(grokOld, ["high", "medium", "low"]), undefined);
  assert.equal(memberEffectiveReasoningEffort(grokOld, ["xhigh", "high"]), "xhigh");
  assert.equal(memberEffectiveReasoningEffort(grokOld), "xhigh", "its model's list unknown: sent as saved");
  assert.equal(memberEffectiveModel(glm), "glm-5.3");
  assert.equal(memberEffectiveModel({ ...glm, model: "glm-5.2" }), "glm-5.2");
  assert.equal(memberEffectiveModel({}), undefined, "a built-in CLI's own default");
});

test("the phone's line names the model and effort a member runs at by the computer's offer, else by their ids", () => {
  const providers: NewChatProviderOffer[] = [
    { kind: "codex-cli", label: "Codex", defaultModelLabel: "GPT-6.2 Astra", defaultModel: "gpt-6.2-astra", models: [], efforts: [{ id: "high", label: "High" }] },
    { kind: "grok-cli", label: "Grok", defaultModelLabel: "Grok 4.7", defaultModel: "grok-4.7",
      models: [{ id: "grok-4.5", label: "Grok 4.5", efforts: [{ id: "high", label: "High" }, { id: "low", label: "Low" }] }],
      efforts: [{ id: "xhigh", label: "Extra High" }, { id: "high", label: "High" }] },
    { kind: "claude-code", label: "Claude Code", defaultModelLabel: "Opus 5.5", defaultModel: "opus", models: [{ id: "haiku", label: "Haiku 5.5", efforts: [] }],
      efforts: [{ id: "max", label: "Max" }], start: { reasoningEffort: "max" } }
  ];
  const plan = memberRuntimeLine(codexPlan, providers);
  assert.deepEqual([plan.model, plan.effort, plan.mode?.endsWith("(Plan)")], ["GPT-6.2 Astra", MEMBER_DEFAULT_EFFORT_LABEL, true]);
  assert.deepEqual(memberRuntimeLine(grokOld, providers).effort, MEMBER_DEFAULT_EFFORT_LABEL, "Grok 4.5 has no Extra High");
  assert.equal(memberRuntimeLine(grokOld, providers).model, "Grok 4.5");
  assert.equal(memberRuntimeLine({ ...grokOld, model: undefined }, providers).effort, "Extra High", "its default model has it");
  assert.equal(memberRuntimeLine({ kind: "claude-code" }, providers).effort, "Max", "her config's, for the CLI's own model");
  assert.equal(memberRuntimeLine({ kind: "claude-code", model: "haiku" }, providers).effort, undefined, "a model the list says has no effort");
  assert.equal(memberRuntimeLine(glm, undefined).model, "GLM-5.3", "no offer: the vendor's own name for its default");
  assert.deepEqual(memberRuntimeLine({ kind: "codex-cli", model: "gpt-x", reasoningEffort: "low" }, undefined), { model: "gpt-x", effort: "Low", mode: memberRuntimeLine({ kind: "codex-cli" }, undefined).mode });
});

test("a member on a machine is named by that machine's CLI defaults, never the computer's", () => {
  const providers: NewChatProviderOffer[] = [
    { kind: "codex-cli", label: "Codex", defaultModelLabel: "GPT-6 Luna", defaultModel: "gpt-6-luna", start: { reasoningEffort: "high" },
      models: [{ id: "gpt-5.6-luna", label: "GPT-5.6 Luna" }], efforts: [{ id: "high", label: "High" }, { id: "low", label: "Low" }] }
  ];
  const remote = { kind: "codex-cli" as const, homeMachineId: "m1" };
  assert.deepEqual([memberRuntimeLine({ kind: "codex-cli" }, providers).model, memberRuntimeLine({ kind: "codex-cli" }, providers).effort], ["GPT-6 Luna", "High"], "on the computer: its own");
  const machine = memberRuntimeLine(remote, providers, { model: "gpt-5.6-luna", reasoningEffort: "low" });
  assert.deepEqual([machine.model, machine.effort], ["GPT-5.6 Luna", "Low"], "the machine's default, by the computer's name for it");
  assert.equal(memberRuntimeLine(remote, providers, { model: "gpt-x", modelLabel: "GPT X" }).model, "GPT X", "the machine's own name");
  assert.equal(memberRuntimeLine({ ...remote, model: "gpt-6-luna" }, providers, { model: "gpt-5.6-luna" }).model, "GPT-6 Luna", "it pins the computer's default: by its name");
  assert.deepEqual([memberRuntimeLine(remote, providers).model, memberRuntimeLine(remote, providers).effort], [undefined, MEMBER_DEFAULT_EFFORT_LABEL], "a machine not heard from yet: never the computer's");
});
