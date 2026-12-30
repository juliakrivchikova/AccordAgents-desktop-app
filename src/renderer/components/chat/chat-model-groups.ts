import { t } from "@/renderer/lib/i18n";
import { CHAT_REASONING_EFFORT_ORDER, chatReasoningEffortLabel, normalizeChatReasoningEffort } from "../../../shared/reasoningEffort";
import type { ChatProviderKind, ChatReasoningEffort, ProviderModel, ProviderModelCatalog, ProviderReasoningEffortOption } from "../../../shared/types";
import { chipModelLabel } from "./chat-member-model-name";
import { effortOptions, labelOf, shownEffort } from "./use-model-effort-choices";

/** A list this long is split, as Claude's desktop app splits its models (newest of each family first, rest under "More models"). */
const GROUP_FROM = 7;

export interface ParsedModelVariant { base: string; effort: ChatReasoningEffort | undefined; variantLabel: string; }
export interface ModelMenuSelection { modelId: string | undefined; effortId: ChatReasoningEffort | undefined; effortExplicit: boolean; }
export interface ModelChipParts { name: string; effort?: string; }
export interface BuiltModelMenu { latest: ModelMenuEntry[]; older: ModelMenuEntry[]; unlisted?: ModelMenuEntry; }

export interface ModelVariantOption {
  key: string;
  catalogModelId: string;
  label: string;
  description?: string;
  hint?: string;
  selected: boolean;
  value: string;
  selection: ModelMenuSelection;
}

export interface ModelMenuEntry {
  key: string;
  value: string;
  label: string;
  description?: string;
  effortHint?: string;
  selected: boolean;
  submenuLabel?: string;
  options: ModelVariantOption[];
  rowSelection: ModelMenuSelection;
  familyKey: string;
}

export interface BuildModelMenuInput {
  kind: ChatProviderKind;
  catalog: ProviderModelCatalog | undefined;
  model: string | undefined;
  defaultModel: ProviderModel | undefined;
  defaultLabel: string;
  models: readonly ProviderModel[];
  savedEffort: ChatReasoningEffort | undefined;
  /** The User's CLI start config effort (when running locally), shown on the default model's Default effort row. */
  configEffort: ChatReasoningEffort | undefined;
  hostId?: string;
}

interface FoldedCandidate { model: ProviderModel; parsed: ParsedModelVariant; isDefault: boolean; order: number; }

const variantBaseKey = (base: string): string => base.trim().toLowerCase().replace(/\s+/g, " ");
const variantBucketKey = (parsed: ParsedModelVariant): string => `${variantBaseKey(parsed.base)}:${parsed.effort ? "effort" : "variant"}`;
const familyKeyOf = (label: string): string => label.toLowerCase().replace(/\([^)]*\)/g, " ").replace(/\d+(?:[.-]\d+)*/g, " ").replace(/[^a-z]+/g, " ").trim();

const effortRank = (effort: ChatReasoningEffort): number => {
  const index = CHAT_REASONING_EFFORT_ORDER.indexOf(effort);
  return index >= 0 ? index : CHAT_REASONING_EFFORT_ORDER.length;
};

const resolvedTargetModelId = (isDefault: boolean, catalogModelId: string, savedModel: string | undefined): string | undefined =>
  !isDefault ? catalogModelId || undefined : catalogModelId && savedModel === catalogModelId ? catalogModelId : undefined;

/** Splits a trailing parenthesized suffix ("Gemini Neon (XHigh)" -> base "Gemini Neon", effort "xhigh", variantLabel "Extra High"). */
export function splitModelVariantLabel(label: string): ParsedModelVariant | undefined {
  const match = /^(.*?)\s*\(([^()]+)\)$/.exec(label.trim());
  const base = match?.[1]?.trim();
  const rawVariant = match?.[2]?.trim();
  if (!base || !rawVariant) return undefined;
  const effort = normalizeChatReasoningEffort(rawVariant);
  return { base, effort, variantLabel: effort ? t(chatReasoningEffortLabel(effort)) : rawVariant };
}

function splitByFamily<T>(items: readonly T[], keyOf: (item: T) => string): { latest: T[]; older: T[] } {
  if (items.length < GROUP_FROM) return { latest: [...items], older: [] };
  const seen = new Set<string>();
  const latest: T[] = [];
  const older: T[] = [];
  for (const item of items) {
    const family = keyOf(item);
    if (family && seen.has(family)) { older.push(item); continue; }
    if (family) seen.add(family);
    latest.push(item);
  }
  return { latest, older };
}

function separateEffortOptions(
  input: BuildModelMenuInput,
  model: ProviderModel | undefined,
  catalogModelId: string,
  isDefaultCatalogModel: boolean,
  isSelectedModel: boolean,
  efforts: readonly ProviderReasoningEffortOption[]
): { options: ModelVariantOption[]; defaultEffortHint: string | undefined; activeEffort: ChatReasoningEffort | undefined } {
  const targetModelId = resolvedTargetModelId(isDefaultCatalogModel, catalogModelId, input.model);
  const activeEffort = isSelectedModel ? shownEffort(input.savedEffort, efforts) : undefined;
  const defaultEffortId = isDefaultCatalogModel && !input.hostId
    ? shownEffort(input.configEffort ?? model?.defaultReasoningEffort, efforts)
    : shownEffort(model?.defaultReasoningEffort, efforts);
  const defaultEffortHint = defaultEffortId ? t(labelOf(efforts, defaultEffortId)) : undefined;
  const options: ModelVariantOption[] = [
    {
      key: `${catalogModelId}:default`, catalogModelId, label: t("Default"), hint: defaultEffortHint,
      selected: isSelectedModel && !activeEffort, value: "",
      selection: { modelId: targetModelId, effortId: undefined, effortExplicit: true }
    },
    ...efforts.map((option) => ({
      key: `${catalogModelId}:${option.id}`, catalogModelId, label: t(option.label), description: option.description ? t(option.description) : undefined,
      hint: !defaultEffortHint && option.recommended ? t("Default") : undefined,
      selected: isSelectedModel && activeEffort === option.id, value: option.id,
      selection: { modelId: targetModelId, effortId: option.id, effortExplicit: true }
    }))
  ];
  return { options, defaultEffortHint, activeEffort };
}

function buildFoldedEntry(candidates: readonly FoldedCandidate[], activeModel: string | undefined): ModelMenuEntry {
  const first = candidates[0]!;
  const allEfforts = candidates.every((c) => c.parsed.effort !== undefined);
  const sorted = allEfforts ? [...candidates].sort((a, b) => effortRank(a.parsed.effort!) - effortRank(b.parsed.effort!) || a.order - b.order) : [...candidates];
  const defaultCandidate = candidates.find((c) => c.isDefault) ?? first;
  const activeCandidate = candidates.find((c) => c.isDefault ? (!activeModel || activeModel === c.model.id) : activeModel === c.model.id);
  const clickCandidate = activeCandidate ?? defaultCandidate;
  return {
    key: `group:${variantBucketKey(first.parsed)}`,
    value: defaultCandidate.isDefault ? "" : defaultCandidate.model.id,
    label: first.parsed.base,
    effortHint: (activeCandidate ?? defaultCandidate).parsed.variantLabel,
    selected: Boolean(activeCandidate),
    submenuLabel: allEfforts ? t("Thinking effort") : t("Variant"),
    options: sorted.map((c) => ({
      key: c.model.id, catalogModelId: c.model.id, label: c.parsed.variantLabel, description: c.model.description ? t(c.model.description) : undefined,
      hint: c.isDefault ? t("Default") : undefined, selected: c === activeCandidate, value: c.isDefault ? "" : c.model.id,
      selection: { modelId: resolvedTargetModelId(c.isDefault, c.model.id, activeModel), effortId: undefined, effortExplicit: false }
    })),
    rowSelection: { modelId: resolvedTargetModelId(clickCandidate.isDefault, clickCandidate.model.id, activeModel), effortId: undefined, effortExplicit: false },
    familyKey: familyKeyOf(first.parsed.base)
  };
}

function buildSingleModelEntry(input: BuildModelMenuInput, model: ProviderModel | undefined, label: string, catalogModelId: string, isDefaultCatalogModel: boolean): ModelMenuEntry {
  const isSelected = isDefaultCatalogModel ? (!input.model || (Boolean(catalogModelId) && input.model === catalogModelId)) : input.model === catalogModelId;
  const efforts = effortOptions(input.kind, input.catalog, catalogModelId || undefined);
  const targetModelId = resolvedTargetModelId(isDefaultCatalogModel, catalogModelId, input.model);
  const compatibleEffort = shownEffort(input.savedEffort, efforts);
  if (efforts.length === 0) {
    const parsed = splitModelVariantLabel(label);
    const showSplit = parsed?.effort !== undefined;
    return {
      key: catalogModelId || "__default__", value: isDefaultCatalogModel ? "" : catalogModelId,
      label: showSplit ? parsed.base : label, description: model?.description ? t(model.description) : undefined,
      effortHint: showSplit ? parsed.variantLabel : isDefaultCatalogModel ? t("Default") : undefined,
      selected: isSelected, options: [],
      rowSelection: { modelId: targetModelId, effortId: undefined, effortExplicit: false },
      familyKey: familyKeyOf(showSplit ? parsed.base : label)
    };
  }
  const { options, defaultEffortHint, activeEffort } = separateEffortOptions(input, model, catalogModelId, isDefaultCatalogModel, isSelected, efforts);
  const effortHint = isSelected
    ? (activeEffort ? t(labelOf(efforts, activeEffort)) : defaultEffortHint ?? (isDefaultCatalogModel ? t("Default") : undefined))
    : (compatibleEffort ? t(labelOf(efforts, compatibleEffort)) : isDefaultCatalogModel ? t("Default") : defaultEffortHint);
  return {
    key: catalogModelId || "__default__", value: isDefaultCatalogModel ? "" : catalogModelId, label, description: model?.description ? t(model.description) : undefined,
    effortHint, selected: isSelected, submenuLabel: input.kind === "codex-cli" ? t("Reasoning effort") : t("Thinking effort"), options,
    rowSelection: { modelId: targetModelId, effortId: compatibleEffort, effortExplicit: !isSelected && Boolean(input.savedEffort && !compatibleEffort) },
    familyKey: familyKeyOf(label)
  };
}

/** Builds nested model + effort entries for all CLI providers: folds parenthesized variants into base models with sorted effort/variant submenus, attaches per-model effort submenus, and splits long lists into latest per family + More models. */
export function buildModelMenuEntries(input: BuildModelMenuInput): BuiltModelMenu {
  const allCatalog = input.defaultModel ? [input.defaultModel, ...input.models] : [...input.models];
  const entries: ModelMenuEntry[] = input.defaultModel ? [] : [buildSingleModelEntry(input, undefined, input.defaultLabel, "", true)];
  const buckets = new Map<string, FoldedCandidate[]>();
  const parsedById = new Map<string, string>();
  allCatalog.forEach((model, order) => {
    if (effortOptions(input.kind, input.catalog, model.id).length > 0) return;
    const parsed = splitModelVariantLabel(chipModelLabel(model));
    if (!parsed) return;
    const key = variantBucketKey(parsed);
    parsedById.set(model.id, key);
    const bucket = buckets.get(key) ?? [];
    bucket.push({ model, parsed, isDefault: model === input.defaultModel, order });
    buckets.set(key, bucket);
  });
  const emitted = new Set<string>();
  for (const model of allCatalog) {
    const key = parsedById.get(model.id);
    const bucket = key ? buckets.get(key) : undefined;
    if (key && bucket && bucket.length >= 2) {
      if (!emitted.has(key)) { emitted.add(key); entries.push(buildFoldedEntry(bucket, input.model)); }
      continue;
    }
    entries.push(buildSingleModelEntry(input, model, model === input.defaultModel ? input.defaultLabel : chipModelLabel(model), model.id, model === input.defaultModel));
  }
  const listedIds = new Set(allCatalog.map((item) => item.id));
  const unlisted = input.model && !listedIds.has(input.model) ? buildSingleModelEntry(input, undefined, input.model, input.model, false) : undefined;
  const { latest, older } = splitByFamily(entries, (entry) => entry.familyKey);
  return { latest, older, ...(unlisted ? { unlisted } : {}) };
}

/** Splits the active model chip into its primary model name and optional muted effort/variant label. */
export function modelChipParts(input: {
  visibleModels: readonly ProviderModel[];
  modelName: string;
  efforts: readonly ProviderReasoningEffortOption[];
  effort: ChatReasoningEffort | undefined;
  configEffort: ChatReasoningEffort | undefined;
}): ModelChipParts {
  if (input.efforts.length > 0) {
    const active = input.effort ?? input.configEffort;
    return { name: input.modelName, ...(active ? { effort: t(labelOf(input.efforts, active)) } : {}) };
  }
  const parsed = splitModelVariantLabel(input.modelName);
  if (!parsed) return { name: input.modelName };
  if (parsed.effort) return { name: parsed.base, effort: parsed.variantLabel };
  const targetBucket = variantBucketKey(parsed);
  const siblings = input.visibleModels.filter((item) => {
    const p = splitModelVariantLabel(chipModelLabel(item));
    return p && variantBucketKey(p) === targetBucket;
  });
  return siblings.length >= 2 ? { name: parsed.base, effort: parsed.variantLabel } : { name: input.modelName };
}

export const modelChipTitle = (chip: ModelChipParts): string =>
  chip.effort ? t("Model: {name} ({effort})", { name: chip.name, effort: chip.effort }) : t("Model: {name}", { name: chip.name });

/** Converts a menu selection into the minimal runtime patch ("" explicitly resets a model or effort to the CLI's own). */
export function modelSelectionPatch(
  current: { model: string | undefined; savedEffort: ChatReasoningEffort | undefined },
  selection: ModelMenuSelection
): { model?: string; reasoningEffort?: ChatReasoningEffort | "" } | undefined {
  const patch: { model?: string; reasoningEffort?: ChatReasoningEffort | "" } = {};
  if (selection.modelId !== current.model) patch.model = selection.modelId ?? "";
  if (selection.effortExplicit) {
    const nextEffort = selection.effortId ?? "";
    const changed = nextEffort === "" ? Boolean(current.savedEffort) : current.savedEffort !== nextEffort;
    if (changed) patch.reasoningEffort = nextEffort;
  }
  return Object.keys(patch).length > 0 ? patch : undefined;
}
