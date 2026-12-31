import { useMemo } from "react";

import { normalizeChatReasoningEffort, REASONING_EFFORT_NAMES, reasoningEffortOptionsForProvider } from "../../../shared/reasoningEffort";
import { savedModelId } from "../../../shared/geminiModels";
import type { MachineListResult } from "../../../shared/machineLink";
import type { ChatParticipant, ChatReasoningEffort, ProviderModel, ProviderModelCatalog, ProviderReasoningEffortOption } from "../../../shared/types";
import { memberDefaultModelName, memberModelName, useMemberModelCatalog } from "./chat-member-model-name";
import type { CliStartDefaults } from "../../../shared/cliStartDefaults";
import { useCliStartDefaults } from "./use-cli-start-defaults";
import { tOwn } from "../../lib/i18n";

export type ModelEffortValue = Pick<ChatParticipant, "kind" | "hostId" | "hostLabel" | "hostVendor" | "model" | "reasoningEffort" | "homeMachineId" | "cloudRun">;

export interface ModelEffortChoices {
  catalog: ProviderModelCatalog | undefined;
  loading: boolean;
  start: CliStartDefaults | undefined;
  /** The chosen model, none for the CLI's own. */
  model: string | undefined;
  defaultModel: ProviderModel | undefined;
  defaultLabel: string;
  models: ProviderModel[];
  /** All visible catalog models in display order (defaultModel first when present). */
  visibleModels: ProviderModel[];
  modelName: string;
  efforts: ProviderReasoningEffortOption[];
  savedEffort: ChatReasoningEffort | undefined;
  /** The chosen effort, when the model has it. */
  effort: ChatReasoningEffort | undefined;
  /** None chosen: the effort the User's config sets, for the model it starts on. */
  configEffort: ChatReasoningEffort | undefined;
  /** The effort the User's CLI config sets for its default model, even when another model or effort is currently active. */
  defaultConfigEffort: ChatReasoningEffort | undefined;
  /** The chosen effort if that model has it too, else none. */
  effortFor: (modelId: string | undefined) => ChatReasoningEffort | undefined;
}

/** A member's model and effort as the composer's controls show them (and the
 *  Accord window's new agents): its CLI's catalog where it runs, the model
 *  its own config starts on, the efforts of the chosen model. */
export function useModelEffortChoices(value: ModelEffortValue, machineList: MachineListResult): ModelEffortChoices {
  const { catalog, loading } = useMemberModelCatalog(value);
  // What the User's own config starts its CLI in where it runs (a machine
  // reads its own): the model a member without one of its own runs, and
  // the effort its config sets.
  const start = useCliStartDefaults({ kind: value.kind, homeMachineId: value.homeMachineId, cloudRun: value.cloudRun }, machineList);
  const startModel = value.hostId ? undefined : start?.model;
  const model = savedModelId(value.kind, value.model);
  const defaultModel = useMemo(() => defaultModelOf(catalog, startModel), [catalog, startModel]);
  const models = useMemo(() => explicitModels(catalog, defaultModel), [catalog, defaultModel]);
  const efforts = useMemo(() => effortOptions(value.kind, catalog, model ?? defaultModel?.id), [catalog, defaultModel, model, value.kind]);
  // An effort the chosen model does not have reads as the CLI's own here;
  // nothing is saved until the User picks one.
  const savedEffort = normalizeChatReasoningEffort(value.reasoningEffort, value.kind);
  const effort = shownEffort(savedEffort, efforts);
  const defaultConfigEffort = !value.hostId ? start?.reasoningEffort : undefined;
  const configEffort = !effort && !model ? shownEffort(defaultConfigEffort, efforts) : undefined;
  const visibleModels = defaultModel ? [defaultModel, ...models] : models;
  return {
    catalog,
    loading,
    start,
    model,
    defaultModel,
    defaultLabel: memberDefaultModelName(value, catalog, start),
    models,
    visibleModels,
    modelName: memberModelName({ ...value, model }, catalog, start),
    efforts,
    savedEffort,
    effort,
    configEffort,
    defaultConfigEffort,
    effortFor: (modelId) => shownEffort(savedEffort, effortOptions(value.kind, catalog, modelId ?? defaultModel?.id))
  };
}

/** An effort's name as shown: the app's own in the chosen language, a name
 *  only its CLI's catalog has as the catalog writes it. */
export const effortText = (label: string): string => tOwn(label, ...REASONING_EFFORT_NAMES);

export function labelOf(efforts: readonly ProviderReasoningEffortOption[], id: string): string {
  return effortText(efforts.find((option) => option.id === id)?.label ?? id);
}

/** The effort the picker marks: the saved one when the model has it, else
 *  none (the CLI's own). */
export function shownEffort<T extends string>(effort: T | undefined, efforts: ReadonlyArray<{ id: string }>): T | undefined {
  return effort && efforts.some((option) => option.id === effort) ? effort : undefined;
}

/** The model the CLI runs when none is chosen (the default row names it):
 *  the one the User's config starts it on where it runs, when this list has
 *  it, else the one the list marks (her config's on this computer). */
export function defaultModelOf(catalog: ProviderModelCatalog | undefined, startModel: string | undefined): ProviderModel | undefined {
  const usable = (model: ProviderModel): boolean => model.source !== "configured" && !model.hidden;
  return (startModel ? catalog?.models.find((model) => model.id === startModel && usable(model)) : undefined) ??
    catalog?.models.find((model) => model.recommended && usable(model));
}

/** The models offered besides the default row: the CLI's list without the
 *  one it runs by default (the default row names it) and hidden ones. */
export function explicitModels(catalog: ProviderModelCatalog | undefined, defaultModel: ProviderModel | undefined): ProviderModel[] {
  return (catalog?.models ?? []).filter((model) => !model.hidden && model !== defaultModel);
}

/** The efforts of the chosen model (of the one it runs by default while none
 *  is chosen): none when its CLI's list says it has none, the CLI's own list
 *  when that list does not say. */
export function effortOptions(kind: ChatParticipant["kind"], catalog: ProviderModelCatalog | undefined, model: string | undefined): ProviderReasoningEffortOption[] {
  const listed = catalog?.models.find((item) => model ? item.id === model : item.recommended && item.source !== "configured");
  return listed?.supportedReasoningEfforts ?? reasoningEffortOptionsForProvider(kind);
}
