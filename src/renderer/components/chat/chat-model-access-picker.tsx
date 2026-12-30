import { useRef, useState } from "react";
import { CloudIcon, LaptopIcon, HardDrivesIcon } from "@phosphor-icons/react";

import { t, useLocale } from "@/renderer/lib/i18n";
import type { MainSessionProviderOption } from "../../../shared/mainSessionProviders";
import type { CloudRunSelection } from "../../../shared/cloudRunPreparation";
import type { MachineRecord } from "../../../shared/machineLink";
import type { AgentContextUsage, ChatParticipant } from "../../../shared/types";
import { machineModesUnavailableReason, codexPlanModeOn, liveModeChangeReaches, selectedChatAccessOption } from "../../../shared/chatAccessModes";
import { ChatProviderMark } from "./chat-member-mark";
import { modelChipParts, modelChipTitle, modelSelectionPatch } from "./chat-model-groups";
import { ChatModelDropdown } from "./chat-model-menu";
import { ComposerMenu, ComposerMenuSection } from "./composer-menu";
import { ChatAccessControl, ChatCodexPlanToggle, ComposerControlIcon, iconTriggerProps, modeChangesWhileTurnRuns } from "./chat-access-controls";
import { machineIdOf, machineOf, useMachineList } from "./use-cli-start-defaults";
import { useModelEffortChoices } from "./use-model-effort-choices";
export { defaultModelOf, effortOptions, explicitModels, shownEffort } from "./use-model-effort-choices";
import { COMPOSER_DENSITY, useComposerDensity } from "./use-composer-density";
import { MemberPlanUsageRing } from "./plan-usage/plan-usage-ring";
import { ParticipantRunLocation } from "./participant-run-location";
import type { ProviderSwitchMenu } from "./chat-provider-switch-menu";
import { ProviderSwitchDialog, type ProviderSwitchChoice } from "./chat-provider-switch-dialog";
import { cliProviderMetadata } from "../../../shared/cliReadiness";

/** What the composer's controls show and change of a member: its provider
 *  (fixed once it exists), model, effort, permission mode and where it runs. */
export type ChatModelAccessValue = Pick<ChatParticipant,
  "kind" | "hostId" | "hostLabel" | "hostVendor" | "model" | "reasoningEffort" | "agentMode" | "permissions" | "homeMachineId" | "cloudRun" | "handle"> &
  Partial<Pick<ChatParticipant, "id" | "delegatedByParticipantId">>;

export type ChatModelAccessPatch = Partial<Pick<ChatParticipant,
  "model" | "reasoningEffort" | "agentMode" | "permissions" | "homeMachineId" | "cloudRun" | "remoteExecution">>;

export interface ChatModelAccessAction {
  label: string;
  /** One muted line under it. */
  detail?: string;
  onSelect: () => void;
  tone?: "danger";
  disabled?: boolean;
}

export interface ChatMemberComposerControlsProps {
  value: ChatModelAccessValue;
  contextUsage?: AgentContextUsage;
  /** The member's CLI session, none before its first turn. */
  sessionId?: string;
  providers?: readonly MainSessionProviderOption[];
  onProviderChange?: (option: MainSessionProviderOption) => void;
  /** An existing member: its session can move to another provider (docs/design/provider-switch). */
  providerSwitch?: ProviderSwitchMenu;
  /** Saves one choice; what it returns (a save's promise, false when it
   *  failed) is what "Runs on" waits for before it prepares a machine. */
  onChange: (patch: ChatModelAccessPatch) => unknown;
  /** Its own turn runs: its settings wait, as a CLI's apply to its next turn. */
  disabled?: boolean;
  /** Where it runs: offered once a machine exists (or it runs on one). */
  runsOn?: { locked?: boolean; moves?: boolean };
  /** The chat's main session, for a member it made: what that member's
   *  mode is held to (shown disabled with the reason, never granted). */
  mainSession?: ChatParticipant;
  /** No plan usage ring (a card that adds a member shows only its choices). */
  withoutPlanUsage?: boolean;
  testId?: string;
}

/**
 * A member's settings as quiet controls under its composer: one unified
 * model+effort menu (with the provider section on New chat), the permission
 * mode in its CLI's own terms, Codex's Plan mode beside it, and where it runs
 * once a machine exists. Nothing is saved until a choice is made; only the
 * chosen setting is sent ("" resets a model or effort to the CLI's own).
 */
export const ChatMemberComposerControls = (props: ChatMemberComposerControlsProps): JSX.Element => {
  useLocale();
  const { value, onChange } = props;
  const prefix = props.testId ?? "chat-model";
  const machineList = useMachineList();
  const machines = machineList.machines;
  const { catalog, loading, model, defaultModel, models, visibleModels, defaultLabel, modelName, efforts, savedEffort, effort, configEffort, defaultConfigEffort } =
    useModelEffortChoices(value, machineList);
  const showRunsOn = Boolean(props.runsOn) && (machines.length > 0 || Boolean(value.homeMachineId || value.cloudRun));
  // Full Access and Plan mode on a machine whose program is from before them
  // (for Cloud run, the machine on the AWS instance it names).
  const modesMachineId = machineIdOf(value, machineList);
  const modesReason = machineModesUnavailableReason({ kind: value.kind, homeMachineId: modesMachineId }, machineOf(machineList, modesMachineId));
  // The mode while its turn runs: where its CLI takes one then (Shift+Tab in
  // Claude Code), on this computer or a machine whose program sets it in the
  // live process; anywhere else it waits for the turn to end.
  const modeWhileTurnRuns = modeChangesWhileTurnRuns(value.kind) && liveModeChangeReaches(value, machineOf(machineList, modesMachineId));
  const chip = modelChipParts({ visibleModels, modelName, efforts, effort, configEffort });
  const chipTitle = modelChipTitle(chip);
  const access = selectedChatAccessOption(value.kind, value.agentMode, value.permissions);
  const runsOn = runsOnLabel(value, machines);
  const [switchChoice, setSwitchChoice] = useState<ProviderSwitchChoice>();
  // In a narrow composer the controls step down one by one (where it runs,
  // Plan mode, the mode, the muted effort label in the model chip), then the
  // model loses its glyph and last its name shortens: never a one-letter stub.
  const rowRef = useRef<HTMLDivElement>(null);
  const density = useComposerDensity(rowRef, [chip.name, chip.effort ?? "", access?.id ?? "custom", value.kind, showRunsOn ? runsOn : "",
    codexPlanModeOn(value.kind, value.agentMode, value.permissions) ? "plan" : ""].join("\u0000"));
  const hideChipEffort = density >= COMPOSER_DENSITY.effortIcon;
  const runsOnIcon = density >= COMPOSER_DENSITY.runsOnIcon;

  return (
    <div ref={rowRef} className="chat-composer-controls" data-testid={prefix} data-density={density} data-disabled={props.disabled || undefined}>
      {!props.withoutPlanUsage && <MemberPlanUsageRing participant={value} machines={machineList} defaultModel={defaultModel?.id} contextUsage={props.contextUsage} sessionId={props.sessionId} />}
      <ChatModelDropdown
        value={value}
        providers={props.providers}
        onProviderChange={props.onProviderChange}
        providerSwitch={props.providerSwitch}
        onSwitchChoice={setSwitchChoice}
        catalog={catalog}
        model={model}
        defaultModel={defaultModel}
        defaultLabel={defaultLabel}
        models={models}
        savedEffort={savedEffort}
        configEffort={defaultConfigEffort}
        loading={loading}
        disabled={props.disabled}
        testId={`${prefix}-model`}
        title={chipTitle}
        align="end"
        label={(
          <span className="chat-model-chip-label">
            {density < COMPOSER_DENSITY.modelWithoutGlyph && <ChatProviderMark member={value} className="is-mini" />}
            <span className={density >= COMPOSER_DENSITY.modelShortened ? "chat-composer-control-text is-model is-shortened" : "chat-composer-control-text is-model"}>{chip.name}</span>
            {!hideChipEffort && chip.effort && <span className="chat-model-chip-effort">{chip.effort}</span>}
          </span>
        )}
        onSelect={(selection) => {
          const patch = modelSelectionPatch({ model, savedEffort }, selection);
          if (patch) onChange(patch as ChatModelAccessPatch);
        }}
      />
      <ChatAccessControl value={value} mainSession={props.mainSession} disabled={props.disabled && !modeWhileTurnRuns} modesReason={modesReason} onChange={onChange} testId={prefix}
        iconOnly={density >= COMPOSER_DENSITY.modeIcon} />
      {value.kind === "codex-cli" && (
        <ChatCodexPlanToggle value={value} disabled={props.disabled} modesReason={modesReason} onChange={onChange} testId={prefix} iconOnly={density >= COMPOSER_DENSITY.planIcon} />
      )}
      {showRunsOn && (
        <ComposerMenu
          testId={`${prefix}-runs-on`}
          title={t("Runs on: {runsOn}", { runsOn })}
          width={300}
          align="end"
          {...iconTriggerProps(runsOnIcon)}
          label={runsOnIcon
            ? <ComposerControlIcon icon={value.cloudRun ? CloudIcon : value.homeMachineId ? HardDrivesIcon : LaptopIcon} label={runsOn} />
            : <span className="chat-composer-control-text">{runsOn}</span>}
        >
          {() => (
            <ComposerMenuSection label={t("Runs on")}>
              <div className="composer-menu-field">
                <ParticipantRunLocation kind={value.kind} hostId={value.hostId} homeMachineId={value.homeMachineId} cloudRun={value.cloudRun} hideLabel
                  disabled={props.disabled} locked={props.runsOn?.locked} moves={props.runsOn?.moves} anonymous
                  onChange={(patch: { homeMachineId?: string; cloudRun?: CloudRunSelection; remoteExecution: "local" }) => onChange(patch)} />
              </div>
            </ComposerMenuSection>
          )}
        </ComposerMenu>
      )}
      {props.providerSwitch && (
        <ProviderSwitchDialog choice={switchChoice} fromLabel={switchChoice ? value.hostLabel ?? cliProviderMetadata(value.kind).label : ""} fromModel={modelName}
          memberTitle={props.providerSwitch.memberTitle} onCancel={() => setSwitchChoice(undefined)}
          onConfirm={(choice, mode) => {
            setSwitchChoice(undefined);
            props.providerSwitch?.onSwitch(choice.target, choice.generation, { mode, fingerprint: choice.inserts.fingerprint });
          }} />
      )}
    </div>
  );
};

function runsOnLabel(value: ChatModelAccessValue, machines: readonly MachineRecord[]): string {
  if (value.cloudRun) return t("Cloud run");
  if (value.homeMachineId) return machines.find((machine) => machine.id === value.homeMachineId)?.name ?? t("Machine");
  return t("Local");
}
