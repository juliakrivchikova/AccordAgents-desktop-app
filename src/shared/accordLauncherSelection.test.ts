import assert from "node:assert/strict";
import test from "node:test";

import {
  accordAgentOrder,
  accordLauncherSelection,
  newAccordLauncherChoices,
  normalizeAccordProviderChoices,
  withAccordAgentRuntime,
  withAccordAgentToggled,
  withAccordFacilitator,
  withAccordMemberToggled
} from "./accordLauncherSelection";
import { subagentMemberRuntime } from "./subagentProviders";
import type { ChatProviderKind } from "./types";

// The Accord window (the User, 2026-12-03): her choices are kept over the
// chat's updates; the main session's own CLI is listed last, unchecked, and
// checked by a model or effort chosen for it.

const members = [{ id: "main" }, { id: "drew" }, { id: "gera" }];
const agents: Array<{ kind: ChatProviderKind }> = [{ kind: "claude-code" }, { kind: "codex-cli" }, { kind: "gemini-cli" }];

test("by default every member and every new agent is in, but the main session's own CLI, listed last", () => {
  const selection = accordLauncherSelection(newAccordLauncherChoices("main"), members, agents, "claude-code");
  assert.deepEqual(selection, { facilitatorId: "main", targetIds: ["drew", "gera"], agentKinds: ["codex-cli", "gemini-cli"], agentChoices: [] });
  assert.deepEqual(accordAgentOrder(agents, "claude-code").map((agent) => agent.kind), ["codex-cli", "gemini-cli", "claude-code"]);
  assert.deepEqual(accordAgentOrder(agents, undefined).map((agent) => agent.kind), ["claude-code", "codex-cli", "gemini-cli"]);
});

test("what she chose holds whatever the chat sends: a new array of the same members, a member or a CLI that joins", () => {
  let choices = newAccordLauncherChoices("main");
  choices = { ...choices, subject: "Как хранить вложения на сервере" };
  choices = withAccordMemberToggled(choices, "drew");
  choices = withAccordAgentToggled(choices, "codex-cli", "claude-code");
  const again = accordLauncherSelection(choices, members.map((member) => ({ ...member })), agents.map((agent) => ({ ...agent })), "claude-code");
  assert.deepEqual(again.targetIds, ["gera"]);
  assert.deepEqual(again.agentKinds, ["gemini-cli"]);
  assert.equal(choices.subject, "Как хранить вложения на сервере");
  // A member that joins meanwhile comes in at its default; hers stay.
  const joined = accordLauncherSelection(choices, [...members, { id: "nora" }], [...agents, { kind: "grok-cli" }], "claude-code");
  assert.deepEqual(joined.targetIds, ["gera", "nora"]);
  assert.deepEqual(joined.agentKinds, ["gemini-cli", "grok-cli"]);
});

test("a model or effort chosen for the main session's CLI checks it and goes with the start, both values as shown", () => {
  const choices = withAccordAgentRuntime(newAccordLauncherChoices("main"), "claude-code", { model: "claude-fable-5-2", reasoningEffort: "xhigh" });
  const selection = accordLauncherSelection(choices, members, agents, "claude-code");
  assert.deepEqual(selection.agentKinds, ["codex-cli", "gemini-cli", "claude-code"]);
  assert.deepEqual(selection.agentChoices, [{ kind: "claude-code", model: "claude-fable-5-2", reasoningEffort: "xhigh" }]);
  // Unchecked afterwards: its choice stays with it, but does not go.
  const unchecked = withAccordAgentToggled(choices, "claude-code", "claude-code");
  assert.deepEqual(accordLauncherSelection(unchecked, members, agents, "claude-code").agentChoices, []);
  assert.deepEqual(unchecked.agents["claude-code"]?.runtime, { model: "claude-fable-5-2", reasoningEffort: "xhigh" });
});

test("another lead: it leaves the members, the one before joins them unchecked, the only one checked gives way to all", () => {
  const moved = withAccordFacilitator(newAccordLauncherChoices("main"), "drew", members);
  assert.deepEqual(accordLauncherSelection(moved, members, [], undefined).targetIds, ["gera"]);
  // drew was the only member checked: all the others are, the lead before included.
  const only = withAccordMemberToggled(newAccordLauncherChoices("main"), "gera");
  const reconciled = withAccordFacilitator(only, "drew", members);
  assert.deepEqual(accordLauncherSelection(reconciled, members, [], undefined).targetIds, ["main", "gera"]);
  // A lead no longer in the chat gives way to the fallback.
  assert.equal(accordLauncherSelection(newAccordLauncherChoices("gone"), members, [], undefined, "main").facilitatorId, "main");
});

test("a start request's models are taken only as chosen: for a CLI it adds, an effort that CLI has", () => {
  assert.deepEqual([...normalizeAccordProviderChoices(undefined, ["codex-cli"])], []);
  assert.deepEqual([...normalizeAccordProviderChoices([{ kind: "codex-cli", model: " gpt-5.6-luna ", reasoningEffort: "low" }, { kind: "gemini-cli", model: "", reasoningEffort: "" }], ["codex-cli", "gemini-cli"])], [
    ["codex-cli", { model: "gpt-5.6-luna", reasoningEffort: "low" }],
    ["gemini-cli", { model: "", reasoningEffort: "" }]
  ]);
  assert.throws(() => normalizeAccordProviderChoices([{ kind: "grok-cli", model: "", reasoningEffort: "" }], ["codex-cli"]), /does not add/);
  assert.throws(() => normalizeAccordProviderChoices([{ kind: "codex-cli", model: "a", reasoningEffort: "" }, { kind: "codex-cli", model: "b", reasoningEffort: "" }], ["codex-cli"]), /does not add/);
  assert.throws(() => normalizeAccordProviderChoices([{ kind: "gemini-cli", model: "", reasoningEffort: "high" }], ["gemini-cli"]), /effort/);
  assert.throws(() => normalizeAccordProviderChoices([{ kind: "codex-cli", model: 5, reasoningEffort: "" }], ["codex-cli"]), /model/);
  assert.throws(() => normalizeAccordProviderChoices({}, ["codex-cli"]), /not understood/);
});

test("a new member's model and effort as delegation gives them, and as chosen", () => {
  const main = { kind: "claude-code" as const, model: "claude-opus-5-5", reasoningEffort: "xhigh" as const, hostId: "zai" };
  // The main session's own CLI with nothing set: its model, effort and provider.
  assert.deepEqual(subagentMemberRuntime({ kind: "claude-code" }, main), { model: "claude-opus-5-5", reasoningEffort: "xhigh", hostId: "zai" });
  // An effort set for the CLI without a model: the CLI's own model, that effort.
  assert.deepEqual(subagentMemberRuntime({ kind: "claude-code", reasoningEffort: "low" }, main), { reasoningEffort: "low", hostId: "zai" });
  // A model of its own: on the CLI's own backend, the main session's effort not with it.
  assert.deepEqual(subagentMemberRuntime({ kind: "claude-code", model: "claude-sonnet-5-5" }, main), { model: "claude-sonnet-5-5" });
  // Another CLI: the list's values only.
  assert.deepEqual(subagentMemberRuntime({ kind: "codex-cli", model: "gpt-5.6-luna", reasoningEffort: "low" }, main), { model: "gpt-5.6-luna", reasoningEffort: "low" });
  assert.deepEqual(subagentMemberRuntime({ kind: "codex-cli" }, main), {});
  // A model asked for (a task's): the main session's effort only with its own model.
  assert.deepEqual(subagentMemberRuntime({ kind: "claude-code" }, main, { model: "claude-haiku-5-5" }), { model: "claude-haiku-5-5", hostId: "zai" });
  // Chosen in the Accord window: both as chosen, "" the CLI's own default.
  assert.deepEqual(subagentMemberRuntime({ kind: "claude-code" }, main, { model: "claude-fable-5-2", reasoningEffort: "xhigh" }), { model: "claude-fable-5-2", reasoningEffort: "xhigh", hostId: "zai" });
  assert.deepEqual(subagentMemberRuntime({ kind: "claude-code" }, main, { model: "", reasoningEffort: "" }), { hostId: "zai" });
  assert.deepEqual(subagentMemberRuntime({ kind: "codex-cli", model: "gpt-5.6-luna" }, undefined), { model: "gpt-5.6-luna" });
});
