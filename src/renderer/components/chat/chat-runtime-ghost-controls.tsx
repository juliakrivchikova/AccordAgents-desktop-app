import { useState } from "react";

import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { t, useLocale } from "@/renderer/lib/i18n";
import { modelDetectionFailureText, useProviderModelCatalog, type ProviderModelCatalogHost } from "./use-provider-model-catalog";
import { savedModelId } from "../../../shared/geminiModels";
import type { ChatProviderKind } from "../../../shared/types";
import { AppSelect } from "../primitives";

const MODEL_DEFAULT_VALUE = "__default_model__";
const MODEL_MANUAL_VALUE = "__manual_model__";

export function PopoverSwitch(props: {
  checked: boolean;
  disabled: boolean;
  paused?: boolean;
  ariaLabel: string;
  tooltip: string;
  onChange: (checked: boolean) => void;
}): JSX.Element {
  useLocale();
  const button = (
    <button
      type="button"
      className={`chat-rt-switch${props.checked ? " is-on" : ""}${props.paused ? " is-paused" : ""}`}
      role="switch"
      aria-checked={props.checked}
      aria-label={t(props.ariaLabel)}
      disabled={props.disabled}
      onClick={() => props.onChange(!props.checked)}
    >
      <span className="chat-rt-switch-knob" />
    </button>
  );
  return (
    <Tooltip>
      <TooltipTrigger asChild>{button}</TooltipTrigger>
      <TooltipContent side="top">{t(props.tooltip)}</TooltipContent>
    </Tooltip>
  );
}

export function GhostSelect(props: {
  value: string;
  options: Array<{ value: string; label: string }>;
  ariaLabel: string;
  onChange: (value: string) => void;
  disabled?: boolean;
  muted?: boolean;
  displayLabel?: string;
  prefix?: string;
  tooltip?: string;
}): JSX.Element {
  useLocale();
  const selected = props.options.find((option) => option.value === props.value);
  const localizedLabel = t(props.ariaLabel);
  // The kit select in its inline (ghost) form: the same list as every other
  // choice of a value, not the system menu.
  const control = (
    <span className="inline-flex min-w-0 max-w-full">
      <AppSelect
        variant="ghost"
        className={props.muted ? "text-ui-text-3" : undefined}
        value={props.value}
        options={props.options}
        placeholder={localizedLabel}
        ariaLabel={localizedLabel}
        disabled={props.disabled}
        prefix={props.prefix}
        valueLabel={props.displayLabel ?? (selected ? undefined : props.options[0]?.label)}
        onValueChange={props.onChange}
      />
    </span>
  );
  // Always wrapped: a tooltip that appears later (a failed model lookup) must
  // not remount the select the user may have open.
  return (
    <Tooltip>
      <TooltipTrigger asChild>{control}</TooltipTrigger>
      {props.tooltip && <TooltipContent side="top">{t(props.tooltip)}</TooltipContent>}
    </Tooltip>
  );
}

export function GhostModelSelect(props: {
  kind: ChatProviderKind;
  host?: ProviderModelCatalogHost;
  model?: string;
  defaultLabel: string;
  disabled: boolean;
  onChange: (model: string) => void;
}): JSX.Element {
  useLocale();
  const [manual, setManual] = useState(false);
  const model = savedModelId(props.kind, props.model);
  const { catalog } = useProviderModelCatalog(props.kind, props.host);
  const defaultLabel = t(props.defaultLabel);

  const models = catalog?.models ?? [];
  const known = model ? models.find((item) => item.id === model) : undefined;
  const manualActive = manual || Boolean(model && !known);
  const value = manualActive ? MODEL_MANUAL_VALUE : model ?? MODEL_DEFAULT_VALUE;
  const displayLabel = !model
    ? defaultLabel
    : known
    ? known.label
    : model;
  const options = [
    { value: MODEL_DEFAULT_VALUE, label: defaultLabel },
    ...models.map((item) => ({ value: item.id, label: item.label })),
    { value: MODEL_MANUAL_VALUE, label: manualActive && model ? t("Manual: {model}", { model }) : t("Manual…") }
  ];
  const failure = modelDetectionFailureText(catalog);

  return (
    <>
      <GhostSelect
        ariaLabel={t("Model")}
        value={value}
        displayLabel={displayLabel}
        muted={!model}
        disabled={props.disabled}
        options={options}
        tooltip={failure ? t(failure) : undefined}
        onChange={(next) => {
          if (next === MODEL_DEFAULT_VALUE) {
            setManual(false);
            props.onChange("");
            return;
          }
          if (next === MODEL_MANUAL_VALUE) {
            setManual(true);
            return;
          }
          setManual(false);
          props.onChange(next);
        }}
      />
      {manualActive && (
        <input
          className="chat-rt-manual"
          defaultValue={model ?? ""}
          disabled={props.disabled}
          placeholder={defaultLabel}
          onBlur={(event) => {
            const next = event.currentTarget.value.trim();
            if (next !== (model ?? "")) {
              props.onChange(next);
            }
          }}
        />
      )}
    </>
  );
}
