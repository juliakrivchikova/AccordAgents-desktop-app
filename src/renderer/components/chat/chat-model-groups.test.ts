import assert from "node:assert/strict";
import test from "node:test";
import type { ProviderModel, ProviderModelCatalog } from "../../../shared/types";
import { buildModelMenuEntries, modelChipParts, modelSelectionPatch, splitModelVariantLabel } from "./chat-model-groups";

const AGY_MODELS: ProviderModel[] = ([
  ["gemini-4-neon-high", "Gemini Neon (High)"], ["gemini-4-neon-xhigh", "Gemini Neon (XHigh)"], ["gemini-4-neon-medium", "Gemini Neon (Medium)"], ["gemini-4-neon-low", "Gemini Neon (Low)"],
  ["gemini-4-carbon-medium", "Gemini Carbon (Medium)"], ["gemini-4-carbon-high", "Gemini Carbon (High)"], ["gemini-4-carbon-low", "Gemini Carbon (Low)"],
  ["gemini-helium-high", "Gemini Helium (High)"], ["gemini-helium-xhigh", "Gemini Helium (XHigh)"], ["gemini-helium-medium", "Gemini Helium (Medium)"], ["gemini-helium-low", "Gemini Helium (Low)"],
  ["gemini-4-hydrogen-high", "Gemini Hydrogen (High)"], ["gemini-4-hydrogen-xhigh", "Gemini Hydrogen (XHigh)"], ["gemini-4-hydrogen-medium", "Gemini Hydrogen (Medium)"], ["gemini-4-hydrogen-low", "Gemini Hydrogen (Low)"],
  ["gemini-pro-orchestrator-neon", "Orchestrator (Neon)"], ["gemini-pro-orchestrator", "Orchestrator (Carbon)"],
  ["claude-opus-5-5-low", "Claude Opus 5.5 (Low)"], ["claude-opus-5-5-medium", "Claude Opus 5.5 (Medium)"], ["claude-opus-5-5-high", "Claude Opus 5.5 (High)"],
  ["claude-sonnet-5-5-low", "Claude Sonnet 5.5 (Low)"], ["claude-sonnet-5-5-medium", "Claude Sonnet 5.5 (Medium)"], ["claude-sonnet-5-5-high", "Claude Sonnet 5.5 (High)"]
] as const).map(([id, label], index) => ({ id, label, source: "cli" as const, ...(index === 0 ? { recommended: true } : {}) }));

const AGY_CATALOG: ProviderModelCatalog = { kind: "gemini-cli", authoritative: true, fetchedAt: "2026-12-18T00:00:00.000Z", models: AGY_MODELS };
const agyInput = (model: string | undefined) => ({
  kind: "gemini-cli" as const, catalog: AGY_CATALOG, model, defaultModel: AGY_MODELS[0], defaultLabel: AGY_MODELS[0]!.label,
  models: AGY_MODELS.slice(1), savedEffort: undefined, configEffort: undefined
});

test("Antigravity's 23 flat agy models collapse into 7 clean base models with sorted Thinking effort and Variant submenus", () => {
  const built = buildModelMenuEntries(agyInput("gemini-4-neon-xhigh"));
  assert.deepEqual(built.latest.map((e) => [e.label, e.effortHint, e.submenuLabel]), [
    ["Gemini Neon", "Extra High", "Thinking effort"], ["Gemini Carbon", "Medium", "Thinking effort"],
    ["Gemini Helium", "High", "Thinking effort"], ["Gemini Hydrogen", "High", "Thinking effort"],
    ["Orchestrator", "Neon", "Variant"], ["Claude Opus 5.5", "Low", "Thinking effort"], ["Claude Sonnet 5.5", "Low", "Thinking effort"]
  ]);
  assert.equal(built.older.length, 0);
  assert.equal(built.unlisted, undefined);
  const neon = built.latest[0]!;
  assert.equal(neon.selected, true);
  assert.deepEqual(neon.options.map((o) => [o.label, o.hint, o.selected, o.selection.modelId]), [
    ["Low", undefined, false, "gemini-4-neon-low"], ["Medium", undefined, false, "gemini-4-neon-medium"],
    ["High", "Default", false, undefined], ["Extra High", undefined, true, "gemini-4-neon-xhigh"]
  ]);
  assert.equal(neon.rowSelection.modelId, "gemini-4-neon-xhigh");
  assert.equal(built.latest[1]!.rowSelection.modelId, "gemini-4-carbon-medium");
  assert.deepEqual(built.latest[4]!.options.map((o) => o.label), ["Neon", "Carbon"]);
});

test("catalog without defaultModel keeps a Default (value='') row so users can see and reset to CLI default", () => {
  const models = AGY_MODELS.slice(0, 4).map((m) => ({ ...m, recommended: false }));
  const catalog: ProviderModelCatalog = { kind: "gemini-cli", authoritative: true, fetchedAt: "t", models };
  const atDefault = buildModelMenuEntries({
    kind: "gemini-cli", catalog, model: undefined, defaultModel: undefined, defaultLabel: "Antigravity setting",
    models, savedEffort: undefined, configEffort: undefined
  });
  assert.deepEqual([atDefault.latest[0]!.value, atDefault.latest[0]!.label, atDefault.latest[0]!.selected], ["", "Antigravity setting", true]);
  const picked = buildModelMenuEntries({
    kind: "gemini-cli", catalog, model: "gemini-4-neon-xhigh", defaultModel: undefined, defaultLabel: "Antigravity setting",
    models, savedEffort: undefined, configEffort: undefined
  });
  assert.equal(picked.latest[0]!.value, "");
  assert.equal(picked.latest[0]!.selected, false);
  assert.deepEqual(modelSelectionPatch({ model: "gemini-4-neon-xhigh", savedEffort: undefined }, picked.latest[0]!.rowSelection), { model: "" });
});

test("explicitly pinned defaultModel id stays idempotent on re-click and preserves model on effort-only change", () => {
  const agy = buildModelMenuEntries(agyInput("gemini-4-neon-high"));
  assert.equal(agy.unlisted, undefined);
  assert.equal(agy.latest[0]!.selected, true);
  assert.equal(modelSelectionPatch({ model: "gemini-4-neon-high", savedEffort: undefined }, agy.latest[0]!.rowSelection), undefined);
  assert.equal(modelSelectionPatch({ model: "gemini-4-neon-high", savedEffort: undefined }, agy.latest[0]!.options.find((o) => o.label === "High")!.selection), undefined);

  const efforts = [{ id: "low" as const, label: "Low" }, { id: "medium" as const, label: "Medium" }, { id: "high" as const, label: "High" }];
  const codexModels: ProviderModel[] = [
    { id: "gpt-5.5", label: "GPT-5.5", recommended: true, source: "cli", defaultReasoningEffort: "medium", supportedReasoningEfforts: efforts },
    { id: "gpt-5.5-mini", label: "GPT-5.5 mini", source: "cli", defaultReasoningEffort: "medium", supportedReasoningEfforts: efforts }
  ];
  const codexCatalog: ProviderModelCatalog = { kind: "codex-cli", authoritative: true, fetchedAt: "t", models: codexModels };
  const built = buildModelMenuEntries({
    kind: "codex-cli", catalog: codexCatalog, model: "gpt-5.5", defaultModel: codexModels[0], defaultLabel: "GPT-5.5",
    models: [codexModels[1]!], savedEffort: "high", configEffort: "low"
  });
  assert.equal(modelSelectionPatch({ model: "gpt-5.5", savedEffort: "high" }, built.latest[0]!.rowSelection), undefined);
  assert.equal(modelSelectionPatch({ model: "gpt-5.5", savedEffort: "high" }, built.latest[0]!.options.find((o) => o.value === "high")!.selection), undefined);
  assert.deepEqual(modelSelectionPatch({ model: "gpt-5.5", savedEffort: "high" }, built.latest[0]!.options.find((o) => o.value === "low")!.selection), { reasoningEffort: "low" });
  assert.equal(built.latest[0]!.options[0]!.hint, "Low", "Default option reflects CLI config effort even while another effort is saved");
  assert.equal(built.latest[1]!.effortHint, "High", "non-selected row shows compatible saved effort that clicking actually runs");
  const unpinnedTarget = buildModelMenuEntries({
    kind: "codex-cli", catalog: codexCatalog, model: "gpt-5.5-mini", defaultModel: codexModels[0], defaultLabel: "GPT-5.5",
    models: [codexModels[1]!], savedEffort: "high", configEffort: "low"
  });
  assert.equal(unpinnedTarget.latest[0]!.options[0]!.hint, "Low", "unpinned default row reflects CLI config effort even while another model/effort is saved");
});

test("single-variant, mixed effort+preview, and hidden-sibling parenthesized labels stay consistent", () => {
  const mixed: ProviderModel[] = [
    { id: "g-low", label: "Gemini 3.5 Pro (Low)", source: "cli" },
    { id: "g-high", label: "Gemini 3.5 Pro (High)", recommended: true, source: "cli" },
    { id: "g-preview", label: "Gemini 3.5 Pro (Preview)", source: "cli" },
    { id: "orch-n", label: "Orchestrator (Neon)", source: "cli" },
    { id: "orch-c", label: "Orchestrator (Carbon)", hidden: true, source: "cli" }
  ];
  const catalog: ProviderModelCatalog = { kind: "gemini-cli", authoritative: true, fetchedAt: "t", models: mixed };
  const visible = mixed.filter((m) => !m.hidden && m !== mixed[1]);
  const built = buildModelMenuEntries({
    kind: "gemini-cli", catalog, model: undefined, defaultModel: mixed[1], defaultLabel: mixed[1]!.label,
    models: visible, savedEffort: undefined, configEffort: undefined
  });
  const pro = built.latest.find((e) => e.label === "Gemini 3.5 Pro")!;
  assert.deepEqual([pro.submenuLabel, pro.options.map((o) => o.label)], ["Thinking effort", ["Low", "High"]]);
  const preview = built.latest.find((e) => e.label === "Gemini 3.5 Pro (Preview)")!;
  assert.equal(preview.options.length, 0);
  assert.deepEqual(modelChipParts({ visibleModels: [mixed[1]!, ...visible], modelName: "Orchestrator (Neon)", efforts: [], effort: undefined, configEffort: undefined }), { name: "Orchestrator (Neon)" });
  assert.deepEqual(modelChipParts({ visibleModels: AGY_MODELS, modelName: "Orchestrator (Neon)", efforts: [], effort: undefined, configEffort: undefined }), { name: "Orchestrator", effort: "Neon" });
  assert.deepEqual(modelChipParts({ visibleModels: AGY_MODELS, modelName: "Gemini Neon (XHigh)", efforts: [], effort: undefined, configEffort: undefined }), { name: "Gemini Neon", effort: "Extra High" });
  assert.equal(splitModelVariantLabel("Gemini 3.5 Pro"), undefined);
});

test("Claude Code splits long lists into latest + More models and modelSelectionPatch emits minimal patches", () => {
  const claude = ["Opus 5.5", "Fable 5.2", "Sonnet 5.5", "Haiku 5.5", "Fable 5.1", "Haiku 4.5", "Sonnet 5", "Opus 5", "Fable 5", "Opus 4.8", "Opus 4.7", "Opus 4.6", "Sonnet 4.6"]
    .map((label, i) => ({ id: label.toLowerCase().replace(/ /g, "-"), label, source: "cli" as const, recommended: i === 0 }));
  const catalog: ProviderModelCatalog = { kind: "claude-code", authoritative: true, fetchedAt: "t", models: claude };
  const built = buildModelMenuEntries({ kind: "claude-code", catalog, model: "opus-4.8", defaultModel: claude[0], defaultLabel: claude[0]!.label, models: claude.slice(1), savedEffort: "high", configEffort: undefined });
  assert.deepEqual(built.latest.map((e) => e.label), ["Opus 5.5", "Fable 5.2", "Sonnet 5.5", "Haiku 5.5"]);
  assert.equal(built.older.length, 9);
  const opus48 = built.older.find((e) => e.value === "opus-4.8")!;
  assert.deepEqual([opus48.selected, opus48.effortHint, opus48.submenuLabel, opus48.options[0]!.label], [true, "High", "Thinking effort", "Default"]);
  assert.deepEqual(modelChipParts({ visibleModels: claude, modelName: "Opus 5.5 (1M context)", efforts: [{ id: "high", label: "High" }], effort: "high", configEffort: undefined }), { name: "Opus 5.5 (1M context)", effort: "High" });
  assert.equal(modelSelectionPatch({ model: "gpt-5.5-mini", savedEffort: "low" }, { modelId: "gpt-5.5-mini", effortId: "low", effortExplicit: true }), undefined);
  assert.deepEqual(modelSelectionPatch({ model: "gpt-5.5-mini", savedEffort: "xhigh" }, { modelId: "gpt-5.5-mini", effortId: undefined, effortExplicit: true }), { reasoningEffort: "" });
  assert.deepEqual(modelSelectionPatch({ model: "gpt-5.5-mini", savedEffort: "low" }, { modelId: undefined, effortId: "high", effortExplicit: true }), { model: "", reasoningEffort: "high" });
});
