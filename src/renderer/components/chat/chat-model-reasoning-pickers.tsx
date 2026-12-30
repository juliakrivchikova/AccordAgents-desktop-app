import { useEffect, useMemo, useState } from "react";

import { Input } from "@/components/ui/input";
import { t, useLocale } from "@/renderer/lib/i18n";
import {
  AppSelect
} from "../primitives";
import type {
  ChatProviderKind,
  ChatReasoningEffort,
  ProviderModel,
  ProviderModelCatalog,
  ProviderReasoningEffortOption
} from "../../../shared/types";
import { normalizeChatReasoningEffort, reasoningEffortOptionsForProvider } from "../../../shared/reasoningEffort";
import { cliProviderHostDefaultModel } from "../../../shared/cliProviderHosts";
import { chatInheritedCliSettingLabel, chatModelDefaultLabel } from "./chat-participant-drafts";
import { effortText } from "./use-model-effort-choices";
import { modelCatalogStatus, useProviderModelCatalog, type ProviderModelCatalogHost } from "./use-provider-model-catalog";
import { savedModelId } from "../../../shared/geminiModels";

const MODEL_DEFAULT_VALUE = "__accordagents_default_model__";
const MODEL_MANUAL_VALUE = "__accordagents_manual_model__";
const REASONING_DEFAULT_VALUE = "__accordagents_default_reasoning__";

export function ChatModelPicker(props: {
  kind: ChatProviderKind;
  host?: ProviderModelCatalogHost;
  model?: string;
  onChange: (model?: string) => void;
}): JSX.Element {
  useLocale();
  const [manualMode, setManualMode] = useState(false);
  const model = savedModelId(props.kind, props.model);
  const host = props.host && props.host.cli === props.kind ? props.host : undefined;
  const hostVendor = host?.vendor;
  const { catalog, loading, error } = useProviderModelCatalog(props.kind, host);

  useEffect(() => {
    setManualMode(false);
  }, [hostVendor, props.kind]);

  const models = useMemo(() => catalog?.models ?? [], [catalog]);
  const selectedDiscoveredModel = model ? models.some((item) => item.id === model) : false;
  const manualSelected = manualMode || Boolean(model && !selectedDiscoveredModel);
  const selectValue = manualSelected
    ? MODEL_MANUAL_VALUE
    : model
    ? selectedDiscoveredModel
      ? model
      : MODEL_MANUAL_VALUE
    : MODEL_DEFAULT_VALUE;
  const status = modelCatalogStatus(catalog, loading, error);
  const cliSettingLabel = chatModelDefaultLabel(props.kind, host);

  return (
    <div className="chat-model-picker">
      <AppSelect
        value={selectValue}
        placeholder={cliSettingLabel}
        ariaLabel={t("Member model")}
        options={[
          { value: MODEL_DEFAULT_VALUE, label: cliSettingLabel },
          ...models.map((item) => ({
            value: item.id,
            label: formatModelOption(item, catalog?.authoritative === true)
          })),
          { value: MODEL_MANUAL_VALUE, label: model && !selectedDiscoveredModel ? t("Manual: {model}", { model }) : t("Manual override") }
        ]}
        onValueChange={(value) => {
          if (value === MODEL_DEFAULT_VALUE) {
            setManualMode(false);
            props.onChange(undefined);
            return;
          }
          if (value === MODEL_MANUAL_VALUE) {
            setManualMode(true);
            props.onChange(model ?? "");
            return;
          }
          setManualMode(false);
          props.onChange(value);
        }}
      />
      {manualSelected && (
        <Input
          className="chat-model-picker-manual"
          value={model ?? ""}
          onChange={(event) => props.onChange(event.target.value)}
          placeholder={cliProviderHostDefaultModel(host) ? `${cliProviderHostDefaultModel(host)}...` : props.kind === "claude-code" ? "opus, sonnet, haiku..." : props.kind === "gemini-cli" ? "Gemini 3.5 Flash (Medium)..." : props.kind === "grok-cli" ? "grok-4.7..." : "gpt-5.5..."}
        />
      )}
      {status && <small className="chat-model-picker-status">{t(status)}</small>}
    </div>
  );
}

export function ChatReasoningEffortPicker(props: {
  kind: ChatProviderKind;
  host?: ProviderModelCatalogHost;
  model?: string;
  reasoningEffort?: ChatReasoningEffort;
  onChange: (reasoningEffort?: ChatReasoningEffort) => void;
}): JSX.Element {
  useLocale();
  const selectedModel = savedModelId(props.kind, props.model);
  const reasoningEffort = normalizeChatReasoningEffort(props.reasoningEffort, props.kind);
  const { catalog, loading, error } = useProviderModelCatalog(props.kind, props.host);

  const options = useMemo(() => {
    const modelOptions = selectedModel
      ? catalog?.models.find((item) => item.id === selectedModel)?.supportedReasoningEfforts
      : undefined;
    return modelOptions && modelOptions.length > 0 ? modelOptions : reasoningEffortOptionsForProvider(props.kind);
  }, [catalog, props.kind, selectedModel]);

  useEffect(() => {
    if (reasoningEffort && !options.some((option) => option.id === reasoningEffort)) {
      props.onChange(undefined);
    }
  }, [options, props, reasoningEffort]);

  const status = reasoningPickerStatus(loading, error, selectedModel, catalog);
  const cliSettingLabel = chatInheritedCliSettingLabel(props.kind);

  return (
    <div className="chat-reasoning-picker">
      <AppSelect
        value={reasoningEffort ?? REASONING_DEFAULT_VALUE}
        placeholder={cliSettingLabel}
        ariaLabel={t("Member reasoning effort")}
        options={[
          { value: REASONING_DEFAULT_VALUE, label: cliSettingLabel },
          ...options.map((item) => ({
            value: item.id,
            label: formatReasoningOption(item)
          }))
        ]}
        onValueChange={(value) => {
          if (value === REASONING_DEFAULT_VALUE) {
            props.onChange(undefined);
            return;
          }
          props.onChange(normalizeChatReasoningEffort(value, props.kind));
        }}
      />
      {status && <small className="chat-model-picker-status">{status}</small>}
    </div>
  );
}

// Source tags describe how a detected catalog was assembled; an authoritative
// (fixed) catalog has nothing to explain, so only "recommended" survives there.
function formatModelOption(model: ProviderModel, authoritative = false): string {
  const tags = [
    model.recommended ? t("recommended") : "",
    !authoritative && model.source === "configured" ? t("configured") : "",
    !authoritative && model.source === "builtin" ? t("fallback") : ""
  ].filter(Boolean);
  return `${model.label}${tags.length ? ` - ${tags.join(", ")}` : ""}`;
}

function formatReasoningOption(option: ProviderReasoningEffortOption): string {
  const label = effortText(option.label);
  return option.recommended ? t("{label} - recommended", { label }) : label;
}

function reasoningPickerStatus(
  loading: boolean,
  error: string | undefined,
  selectedModel: string | undefined,
  catalog: ProviderModelCatalog | undefined
): string | undefined {
  if (loading && selectedModel) {
    return t("Detecting model efforts...");
  }
  if (error && selectedModel) {
    return t("Using provider effort options.");
  }
  if (selectedModel && catalog?.error) {
    return t("Using provider effort options.");
  }
  return undefined;
}
