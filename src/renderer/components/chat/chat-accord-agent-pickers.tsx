import type { AccordAgentRuntime } from "../../../shared/types";
import { modelChipParts, modelChipTitle } from "./chat-model-groups";
import { ChatModelDropdown } from "./chat-model-menu";
import { useMachineList } from "./use-cli-start-defaults";
import { useModelEffortChoices, type ModelEffortValue } from "./use-model-effort-choices";

export interface ChatAccordAgentPickersProps {
  value: ModelEffortValue;
  disabled?: boolean;
  testId: string;
  onChange: (runtime: AccordAgentRuntime) => void;
}

/**
 * A new agent's model and effort in the Accord window: the same unified
 * nested model+effort popover used under the composer, backed by its CLI's
 * catalog where the agent will run. A choice emits both model and effort.
 */
export const ChatAccordAgentPickers = (props: ChatAccordAgentPickersProps): JSX.Element => {
  const { value } = props;
  const choices = useModelEffortChoices(value, useMachineList());
  const chip = modelChipParts({
    visibleModels: choices.visibleModels,
    modelName: choices.modelName,
    efforts: choices.efforts,
    effort: choices.effort,
    configEffort: choices.configEffort
  });
  const title = modelChipTitle(chip);

  return (
    <span className="chat-accord-agent-pickers" data-testid={props.testId}>
      <ChatModelDropdown
        value={value}
        catalog={choices.catalog}
        model={choices.model}
        defaultModel={choices.defaultModel}
        defaultLabel={choices.defaultLabel}
        models={choices.models}
        savedEffort={choices.savedEffort}
        configEffort={choices.defaultConfigEffort}
        loading={choices.loading}
        triggerDisabled={props.disabled}
        testId={`${props.testId}-model`}
        title={title}
        align="end"
        label={(
          <span className="chat-model-chip-label">
            <span className="chat-composer-control-text is-model">{chip.name}</span>
            {chip.effort && <span className="chat-model-chip-effort">{chip.effort}</span>}
          </span>
        )}
        onSelect={(selection) => {
          const nextEffort = selection.effortExplicit
            ? selection.effortId
            : choices.effortFor(selection.modelId);
          props.onChange({
            model: selection.modelId ?? "",
            reasoningEffort: nextEffort ?? ""
          });
        }}
      />
    </span>
  );
};
