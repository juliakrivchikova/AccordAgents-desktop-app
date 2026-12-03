import type { AccordAgentRuntime } from "../../../shared/accordLauncherSelection";
import { ChatEffortMenu, ChatModelMenu } from "./chat-model-access-picker";
import { ComposerMenu } from "./composer-menu";
import { useMachineList } from "./use-cli-start-defaults";
import { labelOf, useModelEffortChoices, type ModelEffortValue } from "./use-model-effort-choices";

/**
 * A new agent's model and effort in the Accord window (the User,
 * 2026-12-03): the composer's own quiet controls, its CLI's catalog where
 * the agent will run, the model and effort it will run on until one is
 * chosen. A CLI with no efforts of its own (Antigravity: the effort is in
 * the model's name) has the model only. A choice gives both as shown.
 */
export function ChatAccordAgentPickers(props: {
  value: ModelEffortValue;
  disabled?: boolean;
  testId: string;
  onChange: (runtime: AccordAgentRuntime) => void;
}): JSX.Element {
  const { value } = props;
  const choices = useModelEffortChoices(value, useMachineList());
  const { model, efforts, effort, configEffort } = choices;
  return (
    <span className="chat-accord-agent-pickers" data-testid={props.testId}>
      <ComposerMenu
        testId={`${props.testId}-model`}
        title={`Model: ${choices.modelName}`}
        width={300}
        align="end"
        disabled={props.disabled}
        label={<span className="chat-composer-control-text is-model">{choices.modelName}</span>}
      >
        {(close) => (
          <ChatModelMenu
            value={value}
            model={model}
            defaultModel={choices.defaultModel}
            defaultLabel={choices.defaultLabel}
            models={choices.models}
            loading={choices.loading}
            onSelect={(modelId) => {
              close();
              props.onChange({ model: modelId ?? "", reasoningEffort: choices.effortFor(modelId) ?? "" });
            }}
          />
        )}
      </ComposerMenu>
      {efforts.length > 0 && (
        <ComposerMenu
          testId={`${props.testId}-effort`}
          title={`Effort: ${choices.effortLabel}`}
          width={240}
          align="end"
          disabled={props.disabled}
          label={<span className={effort || configEffort ? "chat-composer-control-text" : "chat-composer-control-text is-muted"}>{choices.effortLabel}</span>}
        >
          {(close) => (
            <ChatEffortMenu
              efforts={efforts}
              effort={effort}
              defaultDetail={configEffort ? labelOf(efforts, configEffort) : undefined}
              onSelect={(id) => {
                close();
                props.onChange({ model: model ?? "", reasoningEffort: id ?? "" });
              }}
            />
          )}
        </ComposerMenu>
      )}
    </span>
  );
}
